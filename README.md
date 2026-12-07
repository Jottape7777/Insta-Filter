# InstaFilter — Analisador de Conexões do Instagram

Aplicação web local desenvolvida com **Node.js**, **Express**, **Playwright** e **Tailwind CSS** para mapear, filtrar e classificar conexões (seguidores, seguindo, mútuos e não-recíprocos) de perfis públicos do Instagram, sem depender de APIs externas pagas.

---

## Funcionalidades Principais

- **Coleta Automatizada via Playwright:** Navega em perfis públicos utilizando Chromium com sessão persistente (`auth.json`), interceptando respostas JSON da rede e aplicando rolagem híbrida (`mouse.wheel` + `scrollTop`) para carregar as listas de seguidores e seguindo.
- **Exportação Automática em JSON e CSV:** Gera e baixa automaticamente o arquivo estruturado `instafilter_<usuario>_<data>.json` ao final de cada busca, além de permitir exportação filtrada em `.csv` compatível com Excel.
- **Modo Híbrido (Online + Offline):** Além da busca automatizada, aceita importação manual de arquivos oficiais exportados pela Central de Contas da Meta (`followers_1.json` e `following.json`) ou de backups gerados pelo próprio sistema.
- **Motor de Classificação de Gênero em 2 Camadas:**
  1. **Camada 1 (Prioritária):** Analisa o primeiro nome real extraído do **Nome Completo** do perfil.
  2. **Camada 2 (Fallback):** Analisa o `@username`, decompondo prefixos e sobrenomes brasileiros comuns quando o nome completo não está disponível.
- **Correções Manuais Persistentes:** Permite reclassificar qualquer perfil (`M`, `F` ou `?`) diretamente na tabela, salvando os ajustes no `localStorage` do navegador.
- **Interface Responsiva com Tema Dinâmico:** Alternância entre **Modo Azul Escuro** e **Modo Claro**, além de um manual interativo integrado em formato de slides (`manual.html`).

---

## Estrutura do Projeto

```text
instafilter/
├── public/              # (Opcional) Arquivos estáticos se não estiverem na raiz
├── auth.json            # Sessão autenticada gerada pelo login (não versionar)
├── index.html           # Painel principal de busca, dashboard e filtros
├── manual.html          # Manual interativo em slides e roteiro de apresentação
├── login.js             # Script de login assistido para gerar o auth.json
├── server.js            # Servidor Express + automação Playwright
├── package.json         # Dependências e scripts NPM
└── README.md            # Documentação do projeto