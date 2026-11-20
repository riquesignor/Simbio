# API do Simbio. Build:  docker build -t simbio-servidor ./servidor
FROM node:22-slim

WORKDIR /app
ENV NODE_ENV=production

# dependências primeiro (aproveita o cache quando só o código muda)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src

# arquivos enviados ficam em /dados; use um volume. Pasta já nasce com o dono certo.
RUN mkdir /dados && chown node:node /dados
ENV ARMAZENAMENTO_DIR=/dados

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/saude').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
