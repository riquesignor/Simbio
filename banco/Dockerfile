# Aplica as migrações e liga o login dos papéis. Roda uma vez e termina.
FROM node:22-slim
WORKDIR /banco
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY migrations ./migrations
COPY scripts ./scripts
USER node
CMD ["sh", "-c", "node scripts/migrar.js && node scripts/definir-senhas.js"]
