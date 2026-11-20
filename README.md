# Simbio — migração para PostgreSQL

> **Em andamento.** O app que está neste repositório ainda usa o Firebase. Estamos trocando, peça por peça,
> por uma API própria + PostgreSQL, para a versão mobile e a web usarem o mesmo banco.
> (O texto mais abaixo descreve o app original.)

## Mapa do repositório

| Pasta | O que é | Estado |
|---|---|---|
| `banco/` | Migrações SQL do PostgreSQL (37 tabelas), segurança (RLS, papéis) e testes | **Pronto** · [README](banco/README.md) |
| `servidor/` | API Node.js/Express: login, arquivos, push, lembretes diários | **Base pronta**, faltam as rotas de negócio · [README](servidor/README.md) |
| `src/api/` | Cliente da API dentro do app (token, renovação, erros) | **Pronto**, nenhuma tela usa ainda |
| `src/`, `App.tsx` | Telas do app | Ainda no Firebase |
| `api/`, `vercel.json` | Funções de push na Vercel | Serão **substituídas** por `servidor/` |
| `firebase.json`, `firestore.rules` | Firebase | Serão **removidos** no fim |

## Rodar tudo

```bash
# 1) testes (não precisam de banco nem internet)
cd banco && npm ci && npm test            # 44 testes: estrutura e segurança do banco
cd ../servidor && npm ci && npm test      # 52 testes: a API de verdade, contra o banco

# 2) ambiente completo com Docker (PostgreSQL + API)
cp docker.env.example docker.env          # preencha as senhas
docker compose --env-file docker.env up --build
curl http://localhost:3000/saude

# 3) app apontando para a API
cp .env.example .env                      # defina EXPO_PUBLIC_API_URL
npm ci && npx expo start
```

O GitHub Actions roda os 3 conjuntos de testes a cada push (`.github/workflows/ci.yml`) e dispara
os lembretes diários (`lembretes-diarios.yml`).

## Como trabalhar nisto

- **Cada pessoa usa o seu próprio branch do banco** (Neon) e a connection string do papel `simbio_app`;
  só quem administra o banco usa a do dono. Nada de senha no Git nem no chat.
- **Mudança no banco = migração nova** (`banco/migrations/005_...sql`), nunca editar uma antiga.
  `npm run migrar` aplica e recusa migração antiga alterada.
- **Rota nova da API = teste novo** em `servidor/test/`. Os testes sobem um PostgreSQL de verdade com as
  migrações reais, então valem como prova de que a regra de segurança funciona.
- O app **nunca** fala com o banco: só com a API, por `src/api/`. Nem o app nem o cliente decidem XP,
  papel (`tipo`) ou status: quem decide é o servidor.

## O que falta (ordem sugerida)

1. Perfil: ver/editar, matérias, visibilidade, foto (arquivos já prontos)
2. Gamificação: check-in, finalizar elo, loja (usar `registrar_movimento` do banco)
3. Ranking, resumos (curtir/comentar/avaliar), agenda e lembretes, posts
4. Elos (solicitações, aceite, finalizar) e chat em tempo real (WebSocket), com limpar/apagar e grupos
5. Rotas de administrador e exportar/excluir dados (LGPD)
6. Trocar as telas do app, uma por vez, de Firebase para `src/api/`
7. Trocar o armazenamento de arquivos em disco por S3 ou compatível
8. Remover Firebase (menos o FCM, que continua como transporte do push), Vercel e EmailJS

---

# Symbius (versão original, Firebase)

Trabalho de Conclusão de Curso (TCC) — um app social/acadêmico mobile feito em React Native (Expo) com backend serverless na Vercel e Firebase como banco de dados e autenticação.

A proposta é um ambiente único pra vida escolar/acadêmica: feed de resumos entre colegas, chat privado, calendário de provas e eventos, sistema de gamificação (XP, níveis, leaderboard) e um painel administrativo.

## Funcionalidades

- **Autenticação e perfil** — cadastro, login, perfil público e configurações de conta.
- **Feed de resumos** — colegas publicam e consomem resumos de matérias.
- **Chat** — conversas privadas em tempo real (via WebSocket).
- **Calendário** — provas, feriados e avisos cadastrados pelo admin, mais lembretes pessoais.
- **Match** — sistema de pareamento entre usuários.
- **Gamificação** — XP, níveis e ranking (leaderboard) pra engajar o uso do app.
- **Loja** — resgate de itens/benefícios com os pontos acumulados.
- **Notificações push** — avisos de eventos, lembretes e mensagens via Firebase Cloud Messaging.
- **Painel admin** — gestão de eventos, provas, feriados e avisos exibidos no app.

## Stack

- **App:** React Native + Expo (SDK 57), React Navigation, TypeScript
- **Backend:** Vercel Serverless Functions (`api/`) com Firebase Admin SDK, agendadas via cron da Vercel
- **Chat em tempo real:** servidor WebSocket próprio (`server.js`)
- **Dados/Auth:** Firebase (Firestore + Authentication + Cloud Messaging)

## Rodando o projeto

### Pré-requisitos

- Node.js 20+ (alguns pacotes do backend pedem Node 22, veja aviso abaixo)
- Conta e projeto no [Firebase](https://console.firebase.google.com/) (Firestore, Authentication e Cloud Messaging habilitados)
- [Expo Go](https://expo.dev/go) ou um build de dev client, pra rodar no celular/emulador

### 1. Instalar dependências

```bash
npm install
```

### 2. Configurar variáveis de ambiente

Copie `.env.example` para `.env` e preencha com as credenciais do **seu** projeto Firebase (Console → Configurações do projeto):

```bash
cp .env.example .env
```

- As variáveis `EXPO_PUBLIC_FIREBASE_*` vêm de **Configurações do projeto → Seus apps → app Web → Configuração do SDK**. Esses valores não são secretos — o próprio Firebase foi desenhado pra eles irem embutidos no app; a proteção real dos dados é feita pelas regras do Firestore.
- As variáveis `FIREBASE_PROJECT_ID` / `FIREBASE_CLIENT_EMAIL` / `FIREBASE_PRIVATE_KEY` são da **service account** (Configurações do projeto → Contas de serviço → Gerar nova chave privada) e **são secretas** — usadas só pelo backend (`api/`) pra enviar push notifications. Nunca commite o `.env` nem o `.json` baixado do Firebase.
- `CRON_SECRET` é um valor aleatório gerado por você (ex: `openssl rand -hex 32`), usado pra proteger a rota de cron contra chamadas não autorizadas.

### 3. Build Android (opcional)

Pra builds nativas Android, baixe o `google-services.json` do seu projeto Firebase (Console → Configurações do projeto → Seus apps → app Android) e coloque na raiz do projeto — use `google-services.json.example` como referência de formato. Esse arquivo não é versionado.

### 4. Rodar o app

```bash
npm start
```

Escaneie o QR code com o Expo Go, ou pressione `a` / `i` pra abrir no emulador Android/iOS.

### 5. Chat em tempo real (opcional, local)

```bash
node server.js
```

Sobe o servidor WebSocket em `ws://localhost:3001`.

### 6. Backend serverless (opcional, local)

As funções em `api/` rodam na Vercel. Pra testar localmente, use a [Vercel CLI](https://vercel.com/docs/cli):

```bash
vercel dev
```

## Estrutura

```
api/              Funções serverless (push notifications, cron de lembretes)
src/
  components/     Componentes reutilizáveis
  config/         Configuração do Firebase (client)
  constants/      Cores, tema e constantes do app
  contexts/       Providers de contexto (configurações, notificações)
  screens/        Telas do app
  services/       Regras de negócio e acesso a dados (auth, gamificação, resumos, push)
  utils/          Funções utilitárias
server.js         Servidor WebSocket do chat
```

## Autores

Projeto desenvolvido em dupla como Trabalho de Conclusão de Curso:

- [Henrique](https://github.com/riquesignor)
- [João](https://github.com/jpx-nextage)
