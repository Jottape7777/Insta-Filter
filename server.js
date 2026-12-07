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

// Percorre recursivamente qualquer JSON do Instagram e extrai { username, fullName }
function extractUsersRecursive(node, targetMap, targetUsernameLower, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 14) return;

  if (Array.isArray(node)) {
    for (const item of node) {
      extractUsersRecursive(item, targetMap, targetUsernameLower, depth + 1);
    }
    return;
  }

  if (
    typeof node.username === 'string' &&
    node.username.length > 0 &&
    /^[a-zA-Z0-9._]+$/.test(node.username) &&
    ('full_name' in node || 'pk' in node || 'id' in node || 'profile_pic_url' in node)
  ) {
    const lower = node.username.toLowerCase();
    if (lower !== targetUsernameLower) {
      const cleanName = typeof node.full_name === 'string' ? node.full_name.trim() : '';
      if (!targetMap.has(lower)) {
        targetMap.set(lower, {
          username: node.username,
          fullName: cleanName,
        });
      } else if (!targetMap.get(lower).fullName && cleanName) {
        targetMap.get(lower).fullName = cleanName;
      }
    }
  }

  for (const value of Object.values(node)) {
    if (value && typeof value === 'object') {
      extractUsersRecursive(value, targetMap, targetUsernameLower, depth + 1);
    }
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
    // 1. Link visível exato do perfil sem "mutual"
    page.locator(`a[href*="/${lowerUser}/${endpointKeyword}"]:not([href*="mutual"]):visible`).first(),
    // 2. Qualquer link visível contendo /followers ou /following sem "mutual"
    page.locator(`a[href*="/${endpointKeyword}"]:not([href*="mutual"]):visible`).first(),
    // 3. Botão/link visível pelo texto exato do contador (ex: "542 seguidores")
    page.locator('a:visible, button:visible, [role="link"]:visible, [role="button"]:visible')
      .filter({ hasText: counterRegex })
      .first(),
    // 4. Fallback caso o perfil só exiba link com mutual (contas verificadas)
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

// Abre o modal de seguidores ou seguindo, rola e coleta os perfis
async function collectConnections(page, targetUsername, type, limit) {
  const collected = new Map();
  const endpointKeyword = type === 'followers' ? 'followers' : 'following';
  const lowerUser = targetUsername.toLowerCase();
  const maxItems = limit > 0 ? limit : Infinity;
  let restrictedByInstagram = false;

  const onResponse = async (response) => {
    try {
      const url = response.url();
      const isRelevantEndpoint =
        url.includes('/api/v1/friendships/') ||
        url.includes('/graphql/query') ||
        url.includes(endpointKeyword);

      if (!isRelevantEndpoint) return;

      const contentType = response.headers()['content-type'] || '';
      if (!contentType.includes('application/json')) return;

      const json = await response.json();
      extractUsersRecursive(json, collected, lowerUser);
    } catch (_) {}
  };

  page.on('response', onResponse);

  try {
    const opened = await openConnectionsDialog(page, lowerUser, type);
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
      // Leitura complementar pelo DOM visível do modal
      const domUsers = await page.evaluate((ownerLower) => {
        const dialog = document.querySelector('div[role="dialog"]');
        if (!dialog) return [];

        const items = [];
        const links = dialog.querySelectorAll('a[href^="/"]');
        const ignored = new Set([
          'explore', 'reels', 'direct', 'accounts', 'stories', 'p', 'reel', 'tv', ownerLower
        ]);

        links.forEach((a) => {
          const href = a.getAttribute('href') || '';
          const match = href.match(/^\/([a-zA-Z0-9._]+)\/?$/);
          if (!match) return;

          const uname = match[1];
          if (ignored.has(uname.toLowerCase())) return;

          const row = a.closest('div[role="button"]') || a.parentElement?.parentElement?.parentElement;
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
        });

        return items;
      }, lowerUser);

      for (const item of domUsers) {
        const key = item.username.toLowerCase();
        if (!collected.has(key)) {
          collected.set(key, item);
        } else if (!collected.get(key).fullName && item.fullName) {
          collected.get(key).fullName = item.fullName;
        }
      }

      const limitLabel = limit > 0 ? limit : '∞';
      console.log(`   [${type}] Coletados: ${collected.size}/${limitLabel}`);

      if (collected.size >= maxItems) break;

      if (collected.size === previousSize) {
        stagnantRounds++;
      } else {
        stagnantRounds = 0;
        previousSize = collected.size;
      }

      // Simula rolagem real do mouse e scrollTop dentro do modal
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

        const links = dialog.querySelectorAll('a[href^="/"]');
        if (links.length > 0) {
          links[links.length - 1].scrollIntoView({ behavior: 'instant', block: 'end' });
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

    console.log(`✅ Perfil carregado: @${profileData.username} (${profileData.fullName || 'Sem nome'})`);

    const followersRes = await collectConnections(page, profileData.username, 'followers', limit);
    const followingRes = await collectConnections(page, profileData.username, 'following', limit);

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