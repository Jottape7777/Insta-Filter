# InstaFilter — Analisador de Conexões do Instagram

**Aplicação Online (Render):** [https://insta-filter.onrender.com](https://insta-filter.onrender.com)

Aplicação web full-stack desenvolvida com **Node.js**, **Express**, **Playwright** e **Tailwind CSS** para mapear, filtrar e classificar conexões (seguidores, seguindo, mútuos e não-recíprocos) de perfis públicos do Instagram — preparada para rodar tanto **online via Docker no Render** quanto **localmente no terminal**, sem depender de APIs externas pagas.

---

## Funcionalidades Principais

- **Coleta Automatizada e Isolada via Playwright:** Navega em perfis públicos utilizando Chromium com sessão persistente (`auth.json` ou variável de ambiente), valida o ID numérico do perfil pesquisado, interrompe a leitura antes do bloco *"Sugestões para você"* do Instagram e exclui a conta secundária logada dos resultados.
- **Deploy na Nuvem (Render + Docker):** Conta com `Dockerfile` configurado com as dependências gráficas Linux do Chromium, flags de otimização de memória RAM (compatível com o plano gratuito de 512 MB) e autenticação via variável de ambiente (`INSTAGRAM_AUTH_JSON`).
- **Exportação Automática em JSON e CSV:** Gera e baixa automaticamente o arquivo estruturado `instafilter_<usuario>_<data>.json` ao final de cada busca, além de permitir exportação filtrada em `.csv` (`UTF-8 BOM`) compatível com Excel.
- **Modo Híbrido (Online + Offline):** Além da busca automatizada, aceita importação manual de arquivos oficiais exportados pela Central de Contas da Meta (`followers_1.json` e `following.json`) ou de backups gerados pelo próprio sistema.
- **Motor de Classificação de Gênero em 2 Camadas:**
  1. **Camada 1 (Prioritária):** Analisa o primeiro nome real extraído do **Nome Completo** do perfil, ignorando títulos e prefixos (`Dr.`, `Dra.`, `Prof.`, `MC`, `DJ`, `Oficial`).
  2. **Camada 2 (Fallback):** Analisa o `@username`, decompondo prefixos e sobrenomes brasileiros comuns quando o nome completo não está disponível.
- **Correções Manuais Persistentes:** Permite reclassificar qualquer perfil (`M`, `F` ou `?`) diretamente na tabela com recálculo imediato das proporções e persistência no `localStorage`.
- **Interface Responsiva e Manual Interativo:** Alternância entre **Modo Azul Escuro** e **Modo Claro**, acompanhada de um manual completo em formato de slides (`manual.html`) com navegação pelas teclas **Esquerda (`←`)** e **Direita (`→`)** e roteiro de apresentação.

---

## Estrutura do Projeto

```text
instafilter/
├── public/              # (Opcional) Arquivos estáticos se não estiverem na raiz
├── .gitignore           # Bloqueia o envio de auth.json e node_modules ao GitHub
├── Dockerfile           # Imagem Linux + Chromium pronta para deploy no Render
├── auth.json            # Sessão autenticada gerada localmente (não versionar)
├── index.html           # Painel principal de busca, dashboard, gráficos e filtros
├── manual.html          # Manual interativo em slides (navegação por setas ← / →)
├── login.js             # Script de login assistido para gerar o auth.json
├── server.js            # Servidor Express + automação Playwright
├── package.json         # Dependências e scripts NPM
└── README.md            # Documentação do projeto
```

> **Nota:** O `server.js` resolve automaticamente os arquivos `index.html` e `manual.html` tanto na raiz do projeto quanto dentro da pasta `public/`.

---

## Acesso Online

- **Painel Principal:** [https://insta-filter.onrender.com](https://insta-filter.onrender.com)
- **Manual Interativo (Slides):** [https://insta-filter.onrender.com/manual.html](https://insta-filter.onrender.com/manual.html)

---

## Como Rodar Localmente (Terminal)

Certifique-se de ter o **Node.js (v18 ou superior)** instalado na máquina.

### 1. Clonar o repositório
```bash
git clone [https://github.com/Jottape7777/](https://github.com/Jottape7777/)<nome-do-repositorio>.git
cd <nome-do-repositorio>
```

### 2. Instalar dependências e o navegador Chromium
```bash
npm install
npx playwright install chromium
```

### 3. Gerar a sessão autenticada (`auth.json`)
Para evitar bloqueios ou verificações na sua conta principal, utilize uma **conta secundária** do Instagram:
```bash
npm run login
```
Uma janela do navegador será aberta. Faça login normalmente e aguarde o fechamento automático após a gravação do arquivo `auth.json`.

### 4. Iniciar o servidor local
```bash
npm start
```

### 5. Acessar no navegador
- **Painel Principal:** `http://localhost:3000/index.html`
- **Manual em Slides:** `http://localhost:3000/manual.html` *(use as setas `←` e `→` do teclado para navegar)*

---

## Deploy Online no Render (via Docker)

1. **Verifique o `.gitignore`:** Antes de publicar no GitHub, confirme que `auth.json` e `node_modules/` estão listados no `.gitignore` para manter seus cookies protegidos.
2. **Crie o Web Service no Render:**
   - Acesse [dashboard.render.com](https://dashboard.render.com) e clique em **New + → Web Service**.
   - Conecte o repositório do GitHub.
   - Em **Language / Runtime**, selecione **Docker**.
   - Em **Instance Type**, selecione **Free**.
3. **Adicione a sessão nas Variáveis de Ambiente:**
   - Abra seu arquivo `auth.json` local e copie todo o conteúdo JSON.
   - No Render, vá em **Environment → Add Environment Variable**:
     - **Key:** `INSTAGRAM_AUTH_JSON`
     - **Value:** *(cole o conteúdo completo do `auth.json`)*
4. **Finalize o Deploy:**
   - Clique em **Deploy Web Service** e aguarde o build do Docker concluir.

---

## Boas Práticas e Limitações da Plataforma

- **Faixa ideal no plano gratuito do Render (512 MB RAM):** Utilize os limites de **50** ou **300** perfis por lista na nuvem para evitar estouro de memória do Chromium. Reserve a opção *"Todos disponíveis (Completo)"* para execuções locais no computador.
- **Hibernação do servidor gratuito:** O Render suspende containers gratuitos após 15 minutos sem acessos; a primeira requisição após esse período leva cerca de 45 a 60 segundos para reativar o serviço.
- **Renovação de sessão:** Caso o Instagram expire os cookies ou peça verificação de segurança, execute `npm run login` localmente para atualizar o `auth.json` e cole o novo JSON na variável `INSTAGRAM_AUTH_JSON` no Render.
- **Contas Verificadas (Selo Azul):** Por restrição nativa da plataforma, perfis verificados de grande alcance exibem apenas seguidores em comum para visitantes; em perfis públicos comuns, a lista completa é coletada normalmente.

---

## Autor

Desenvolvido por **João Pedro Santos Oliveira** — [github.com/Jottape7777](https://github.com/Jottape7777)