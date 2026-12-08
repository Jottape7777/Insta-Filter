const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const app = express();
const PORT = 3000;
const AUTH_FILE = path.join(__dirname, 'auth.json');

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function sendHtmlFile(res, filename) {
  const publicPath = path.join(__dirname, 'public', filename);
  const rootPath = path.join(__dirname, filename);

  if (fs.existsSync(publicPath)) return res.sendFile(publicPath);
  if (fs.existsSync(rootPath)) return res.sendFile(rootPath);
  return res.status(404).send(`Arquivo ${filename} não encontrado.`);
}

app.get(['/', '/index.html'], (req, res) => sendHtmlFile(res, 'index.html'));
app.get('/manual.html', (req, res) => sendHtmlFile(res, 'manual.html'));

let isScraping = false;

function randomDelay(minMs = 1500, maxMs = 2800) {
  const ms = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getLoggedInUserIdFromAuth() {
  try {
    if (!fs.existsSync(AUTH_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf-8'));
    const cookie = (raw.cookies || []).find((c) => c.name === 'ds_user_id');
    return cookie ? String(cookie.value) : null;
  } catch (_) {
    return null;
  }
}

function addValidUser(userObj, targetMap, contextInfo) {
  if (!userObj || typeof userObj !== 'object') return;
  const username = typeof userObj.username === 'string' ? userObj.username.trim() : '';
  if (!username || !/^[a-zA-Z0-9._]+$/.test(username)) return;

  const lower = username.toLowerCase();
  const uid = userObj.id || userObj.pk ? String(userObj.id || userObj.pk) : null;

  // Ignora o próprio perfil pesquisado e a conta secundária logada
  if (lower === contextInfo.targetUsernameLower) return;
  if (contextInfo.loggedInUserId && uid && uid === contextInfo.loggedInUserId) return;
  if (contextInfo.loggedInUsernameLower && lower === contextInfo.loggedInUsernameLower) return;

  const cleanName = typeof userObj.full_name === 'string' ? userObj.full_name.trim() : '';
  if (!targetMap.has(lower)) {
    targetMap.set(lower, {
      username,
      fullName: cleanName,
    });
  } else if (!targetMap.get(lower).fullName && cleanName) {
    targetMap.get(lower).fullName = cleanName;
  }
}

// Extrai apenas os nós oficiais de seguidores/seguindo no GraphQL, ignorando "suggested_users" e "viewer"
function extractTargetedGraphqlUsers(node, type, targetMap, contextInfo, insideTargetBranch = false, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return;

  if (Array.isArray(node)) {
    for (const item of node) {
      extractTargetedGraphqlUsers(item, type, targetMap, contextInfo, insideTargetBranch, depth + 1);
    }
    return;
  }

  // Captura o username da conta logada se aparecer no nó "viewer" para filtrá-la
  if (node.viewer && typeof node.viewer.username === 'string') {
    contextInfo.loggedInUsernameLower = node.viewer.username.toLowerCase();
  }

  if (insideTargetBranch) {
    if (node.node && typeof node.node === 'object' && typeof node.node.username === 'string') {
      addValidUser(node.node, targetMap, contextInfo);
    } else if (typeof node.username === 'string' && ('full_name' in node || 'pk' in node || 'id' in node)) {
      addValidUser(node, targetMap, contextInfo);
    }
  }

  const allowedKeys =
    type === 'followers'
      ? ['edge_followed_by', 'xdt_api__v1__friendships__followers']
      : ['edge_follow', 'xdt_api__v1__friendships__following'];

  for (const [key, value] of Object.entries(node)) {
    if (!value || typeof value !== 'object') continue;
    // Bloqueia explicitamente blocos de sugestões e encadeamento do Instagram
    if (key === 'suggested_users' || key === 'chaining' || key === 'viewer') continue;

    const nextInside = insideTargetBranch || allowedKeys.includes(key);
    extractTargetedGraphqlUsers(value, type, targetMap, contextInfo, nextInside, depth + 1);
  }
}

// Localiza e clica no botão/link visível de Seguidores ou Seguindo
async function openConnectionsDialog(page, lowerUser, type) {
  const endpointKeyword = type === 'followers' ? 'followers' : 'following';
  const counterRegex =
    type === 'followers'
      ? /^\s*[\d.,]+\s*(mil|mi|m|k)?\s*(seguidores|followers)\s*$/i
      : /^\s*[\d.,]+\s*(mil|mi|m|k)?\s*(seguindo|following)\s*$/i;

  const candidates = [
    page.locator(`a[href*="/${lowerUser}/${endpointKeyword}"]:not([href*="mutual"]):visible`).first(),
    page.locator(`a[href*="/${endpointKeyword}"]:not([href*="mutual"]):visible`).first(),
    page
      .locator('a:visible, button:visible, [role="link"]:visible, [role="button"]:visible')
      .filter({ hasText: counterRegex })
      .first(),
    page.locator(`a[href*="/${endpointKeyword}"]:visible`).first(),
  ];

  for (let i = 0; i < candidates.length; i++) {
    const loc = candidates[i];
    if ((await loc.count()) > 0) {
      console.log(`   [${type}] Abrindo lista (estratégia ${i + 1})...`);
      await loc.click({ timeout: 8000 });
      await page.waitForSelector('div[role="dialog"]', { timeout: 12000 });
      return true;
    }
  }

  return false;
}

// Fecha o modal de forma garantida antes de abrir o próximo
async function closeConnectionsDialog(page) {
  const closeBtn = page
    .locator('div[role="dialog"] button:has(svg[aria-label="Fechar"]), div[role="dialog"] button:has(svg[aria-label="Close"])')
    .first();

  if ((await closeBtn.count()) > 0) {
    await closeBtn.click().catch(() => {});
  } else {
    await page.keyboard.press('Escape').catch(() => {});
  }

  await page.waitForSelector('div[role="dialog"]', { state: 'detached', timeout: 5000 }).catch(() => {});
  await randomDelay(800, 1300);
}

// Abre o modal de seguidores ou seguindo, rola e coleta apenas os perfis reais do alvo
async function collectConnections(page, contextInfo, type, limit) {
  const collected = new Map();
  const endpointKeyword = type === 'followers' ? 'followers' : 'following';
  const maxItems = limit > 0 ? limit : Infinity;
  let restrictedByInstagram = false;

  const onResponse = async (response) => {
    try {
      const url = response.url();
      const contentType = response.headers()['content-type'] || '';
      if (!contentType.includes('application/json')) return;

      // 1. Endpoint REST oficial de amizades: valida o ID do perfil alvo e lê apenas json.users
      if (url.includes('/api/v1/friendships/') && url.includes(`/${endpointKeyword}`)) {
        if (contextInfo.targetUserId && !url.includes(`/friendships/${contextInfo.targetUserId}/`)) {
          return;
        }
        const json = await response.json();
        if (Array.isArray(json?.users)) {
          for (const u of json.users) {
            addValidUser(u, collected, contextInfo);
          }
        }
        return;
      }

      // 2. Endpoint GraphQL: extrai estritamente edge_followed_by ou edge_follow
      if (url.includes('/graphql/query') || url.includes('/api/graphql')) {
        const json = await response.json();
        extractTargetedGraphqlUsers(json, type, collected, contextInfo, false, 0);
      }
    } catch (_) {}
  };

  page.on('response', onResponse);

  try {
    const opened = await openConnectionsDialog(page, contextInfo.targetUsernameLower, type);
    if (!opened) {
      console.log(`⚠️ Não foi possível encontrar o botão visível de ${endpointKeyword}.`);
      return { users: [], restrictedByInstagram: false };
    }

    await randomDelay(2200, 3000);

    const dialogLocator = page.locator('div[role="dialog"]').first();

    const dialogText = await dialogLocator.innerText().catch(() => '');
    if (
      dialogText.includes('pode ver todos os seguidores') ||
      dialogText.includes('can see all followers')
    ) {
      restrictedByInstagram = true;
      console.log(`⚠️ O Instagram restringiu a lista completa de ${endpointKeyword} (conta verificada).`);
    }

    let previousSize = 0;
    let stagnantRounds = 0;

    while (collected.size < maxItems && stagnantRounds < 5) {
      // Leitura complementar pelo DOM visível, parando imediatamente antes de "Sugestões para você"
      const domResult = await page.evaluate(
        ({ ownerLower, selfLower }) => {
          const dialog = document.querySelector('div[role="dialog"]');
          if (!dialog) return { items: [], hitSuggestions: false };

          const ignored = new Set([
            'explore',
            'reels',
            'direct',
            'accounts',
            'stories',
            'p',
            'reel',
            'tv',
            ownerLower,
            ...(selfLower ? [selfLower] : []),
          ]);

          const items = [];
          let hitSuggestions = false;

          const walker = document.createTreeWalker(dialog, NodeFilter.SHOW_ELEMENT);
          let currentNode = walker.nextNode();

          while (currentNode) {
            // Interrompe a leitura se atingir o bloco de sugestões do Instagram dentro do modal
            if (currentNode.children.length === 0 && currentNode.textContent) {
              const txt = currentNode.textContent.trim();
              if (
                /^(sugestões para você|suggested for you|pessoas que talvez você conheça|people you may know)$/i.test(
                  txt
                )
              ) {
                hitSuggestions = true;
                break;
              }
            }

            if (currentNode.tagName === 'A') {
              const href = currentNode.getAttribute('href') || '';
              const match = href.match(/^\/([a-zA-Z0-9._]+)\/?$/);
              if (match) {
                const uname = match[1];
                if (!ignored.has(uname.toLowerCase())) {
                  const row =
                    currentNode.closest('div[role="button"]') ||
                    currentNode.parentElement?.parentElement?.parentElement;
                  const spans = row ? Array.from(row.querySelectorAll('span')) : [];
                  const fullNameSpan = spans.find(
                    (s) =>
                      s.textContent &&
                      s.textContent.trim() !== uname &&
                      !['Seguir', 'Seguindo', 'Remover', 'Solicitado', 'Follow', 'Following'].includes(
                        s.textContent.trim()
                      )
                  );

                  items.push({
                    username: uname,
                    fullName: fullNameSpan ? fullNameSpan.textContent.trim() : '',
                  });
                }
              }
            }

            currentNode = walker.nextNode();
          }

          return { items, hitSuggestions };
        },
        {
          ownerLower: contextInfo.targetUsernameLower,
          selfLower: contextInfo.loggedInUsernameLower,
        }
      );

      for (const item of domResult.items) {
        const key = item.username.toLowerCase();
        if (!collected.has(key)) {
          collected.set(key, item);
        } else if (!collected.get(key).fullName && item.fullName) {
          collected.get(key).fullName = item.fullName;
        }
      }

      const limitLabel = limit > 0 ? limit : '∞';
      console.log(`   [${type}] Coletados: ${collected.size}/${limitLabel}`);

      // Se atingiu o limite ou chegou na área de sugestões do Instagram, encerra a rolagem
      if (collected.size >= maxItems || domResult.hitSuggestions) {
        if (domResult.hitSuggestions) {
          console.log(`   [${type}] Fim da lista real atingido (seção de sugestões ignorada).`);
        }
        break;
      }

      if (collected.size === previousSize) {
        stagnantRounds++;
      } else {
        stagnantRounds = 0;
        previousSize = collected.size;
      }

      const box = await dialogLocator.boundingBox().catch(() => null);
      if (box) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.wheel(0, 1600);
      }

      await page.evaluate(() => {
        const dialog = document.querySelector('div[role="dialog"]');
        if (!dialog) return;

        const divs = Array.from(dialog.querySelectorAll('div'));
        const scrollables = divs.filter((el) => {
          const style = window.getComputedStyle(el);
          const canScroll = style.overflowY === 'auto' || style.overflowY === 'scroll';
          return canScroll && el.scrollHeight > el.clientHeight + 10;
        });

        const targetScroll =
          scrollables[scrollables.length - 1] ||
          divs.find((el) => el.scrollHeight > el.clientHeight + 20 && el.clientHeight > 100);

        if (targetScroll) {
          targetScroll.scrollTop = targetScroll.scrollHeight;
        }
      });

      await randomDelay(1800, 3000);
    }

    await closeConnectionsDialog(page);
  } finally {
    page.off('response', onResponse);
  }

  const finalList =
    limit > 0 ? Array.from(collected.values()).slice(0, limit) : Array.from(collected.values());

  return { users: finalList, restrictedByInstagram };
}

// =========================================================================
// ROTA PRINCIPAL DA API
// =========================================================================
app.get('/api/instagram/:username', async (req, res) => {
  const rawUsername = (req.params.username || '').trim().replace(/^@/, '');
  const parsedLimit = parseInt(req.query.limit, 10);
  const limit = parsedLimit === 0 ? 0 : Math.min(Math.max(parsedLimit || 300, 10), 5000);
  const headless = req.query.headless !== 'false';

  if (!rawUsername) {
    return res.status(400).json({ error: 'Informe um nome de usuário válido.' });
  }

  if (!fs.existsSync(AUTH_FILE)) {
    return res.status(401).json({
      error: 'Sessão não encontrada. Execute "npm run login" no terminal primeiro.',
    });
  }

  if (isScraping) {
    return res.status(429).json({
      error: 'Já existe uma busca em andamento. Aguarde a conclusão.',
    });
  }

  isScraping = true;
  let browser = null;

  try {
    console.log(`\n🔍 Iniciando análise de @${rawUsername} (limite: ${limit === 0 ? 'Todos' : limit})...`);

    const loggedInUserId = getLoggedInUserIdFromAuth();

    browser = await chromium.launch({
      headless,
      args: ['--disable-blink-features=AutomationControlled'],
    });

    const context = await browser.newContext({
      storageState: AUTH_FILE,
      viewport: { width: 1280, height: 800 },
      locale: 'pt-BR',
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });

    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });

    await context.route('**/*', (route) => {
      const resourceType = route.request().resourceType();
      if (['image', 'media'].includes(resourceType)) {
        return route.abort();
      }
      return route.continue();
    });

    const page = await context.newPage();

    let profileVerifiedByApi = false;
    let targetUserId = null;
    let profileData = {
      username: rawUsername,
      fullName: '',
      followersCount: null,
      followingCount: null,
      isPrivate: false,
      isVerified: false,
    };

    page.on('response', async (response) => {
      try {
        if (response.url().includes('/api/v1/users/web_profile_info/')) {
          const json = await response.json();
          const user = json?.data?.user;
          if (user) {
            profileVerifiedByApi = true;
            targetUserId = user.id ? String(user.id) : null;
            profileData = {
              username: user.username || rawUsername,
              fullName: user.full_name || '',
              followersCount: user.edge_followed_by?.count ?? null,
              followingCount: user.edge_follow?.count ?? null,
              isPrivate: Boolean(user.is_private),
              isVerified: Boolean(user.is_verified),
            };
          }
        }
      } catch (_) {}
    });

    await page.goto(`https://www.instagram.com/${encodeURIComponent(rawUsername)}/`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });

    await page.waitForSelector('header, a[href*="followers"]', { timeout: 12000 }).catch(() => {});
    await randomDelay(2000, 3000);

    const currentUrl = page.url();
    if (currentUrl.includes('/accounts/login')) {
      return res.status(401).json({
        error: 'A sessão da conta secundária expirou. Rode "npm run login" novamente.',
      });
    }

    if (currentUrl.includes('/challenge')) {
      return res.status(403).json({
        error: 'O Instagram pediu verificação de segurança na conta secundária. Rode "npm run login" para confirmar.',
      });
    }

    if (!profileVerifiedByApi) {
      const headerExists = (await page.locator('header').count()) > 0;
      const pageText = await page.evaluate(() => document.body.innerText || '');

      if (
        !headerExists &&
        (pageText.includes('Esta página não está disponível') ||
          pageText.includes("Sorry, this page isn't available"))
      ) {
        return res.status(404).json({
          error: `O perfil @${rawUsername} não foi encontrado ou está indisponível.`,
        });
      }
    }

    if (profileData.followersCount === null) {
      const headerStats = await page.evaluate(() => {
        const text = document.body.innerText || '';
        const followersMatch = text.match(/([\d.,]+\s*[milMILkKmM]?)\s*seguidores/i);
        const followingMatch = text.match(/([\d.,]+\s*[milMILkKmM]?)\s*seguindo/i);
        return {
          followers: followersMatch ? followersMatch[1] : null,
          following: followingMatch ? followingMatch[1] : null,
        };
      });

      if (headerStats) {
        profileData.followersCount = headerStats.followers;
        profileData.followingCount = headerStats.following;
      }
    }

    if (profileData.isPrivate) {
      return res.status(403).json({
        error: `O perfil @${rawUsername} é privado e a conta secundária não o segue.`,
        profile: profileData,
      });
    }

    console.log(`✅ Perfil carregado: @${profileData.username} (ID: ${targetUserId || 'N/D'})`);

    const contextInfo = {
      targetUsernameLower: profileData.username.toLowerCase(),
      targetUserId,
      loggedInUserId,
      loggedInUsernameLower: null,
    };

    const followersRes = await collectConnections(page, contextInfo, 'followers', limit);
    const followingRes = await collectConnections(page, contextInfo, 'following', limit);

    console.log(`🎉 Concluído! Seguidores: ${followersRes.users.length} | Seguindo: ${followingRes.users.length}\n`);

    return res.json({
      profile: profileData,
      followers: followersRes.users,
      following: followingRes.users,
      restrictedFollowers: followersRes.restrictedByInstagram,
    });
  } catch (err) {
    console.error('❌ Erro durante a automação:', err);
    return res.status(500).json({
      error: 'Falha ao extrair dados do Instagram.',
      details: err.message,
    });
  } finally {
    if (browser) {
      await browser.close();
    }
    isScraping = false;
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Servidor rodando em http://localhost:${PORT}`);
  console.log(`📄 Painel disponível em http://localhost:${PORT}/index.html`);
});