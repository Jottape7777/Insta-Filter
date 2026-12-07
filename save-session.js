const { chromium } = require('playwright');
const readline = require('readline');
const path = require('path');

const AUTH_FILE = path.join(__dirname, 'auth.json');

function waitForEnter(question) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question(question, () => {
      rl.close();
      resolve();
    });
  });
}

(async () => {
  console.log('Abrindo o Chromium...');
  const browser = await chromium.launch({
    headless: false,
  });

  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: 'pt-BR',
  });

  const page = await context.newPage();
  await page.goto('https://www.instagram.com/accounts/login/', {
    waitUntil: 'domcontentloaded',
  });

  console.log('\n----------------------------------------------------------');
  console.log('1. No navegador que abriu, faça login na CONTA SECUNDÁRIA.');
  console.log('2. Conclua qualquer verificação de segurança, se aparecer.');
  console.log('3. Aguarde o feed inicial do Instagram carregar.');
  console.log('----------------------------------------------------------\n');

  await waitForEnter('Após entrar na conta, pressione ENTER aqui no terminal para salvar a sessão... ');

  await context.storageState({ path: AUTH_FILE });
  console.log(`\nSessão salva com sucesso em: ${AUTH_FILE}`);

  await browser.close();
  process.exit(0);
})();