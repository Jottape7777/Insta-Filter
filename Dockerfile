FROM node:20-bookworm-slim

WORKDIR /app

COPY package*.json ./
RUN npm install

# Instala o Chromium e todas as dependências do sistema operacional Linux
RUN npx playwright install --with-deps chromium

COPY . .

EXPOSE 3000

CMD ["node", "server.js"]