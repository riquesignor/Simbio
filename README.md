# Simbio — migração para PostgreSQL

> **Em andamento.** O app que está neste repositório ainda usa o Firebase. Estamos trocando, peça por peça,
> por uma API própria + PostgreSQL, para a versão mobile e a web usarem o mesmo banco.
> (O texto mais abaixo descreve o app original.)

## Mapa do repositório

| Pasta | O que é | Estado |
|---|---|---|
| `banco/` | Migrações SQL do PostgreSQL (37 tabelas), segurança (RLS, papéis) e testes | **Pronto** · [README](banco/README.md) |
| `servidor/` | API Node.js/Express + WebSocket: todas as regras do app | **Pronto** (103 testes) · [README](servidor/README.md) |
| `src/api/` | Funções prontas que o app chama (uma para cada ação) + tempo real | **Pronto** |
| Telas em `src/` (todas) | Falam só com a API; nenhuma usa mais o Firebase JS (Firestore/Auth) | **Pronto** |
| `api/`, `vercel.json` | Funções de push na Vercel | Serão **substituídas** por `servidor/` |
| `firebase.json`, `firestore.rules` | Firebase | Podem ser **removidos** (o FCM fica, só como transporte do push) |

## Rodar tudo

```bash
# 1) testes (não precisam de banco nem internet)
cd banco && npm ci && npm test            # 44 testes: estrutura e segurança do banco
cd ../servidor && npm ci && npm test      # 103 testes: a API de verdade, contra o banco

# 2) API na sua máquina, usando o seu branch do Neon
cd servidor && cp .env.example .env       # preencha DATABASE_URL (papel simbio_app) e JWT_SECRET
npm run dev                               # http://localhost:3000/saude

# 3) app apontando para a API
cp .env.example .env                      # EXPO_PUBLIC_API_URL (no APK: o endereço do servidor no ar)
npm ci && npx expo start
```

Com Docker (opcional): `cp docker.env.example docker.env` e `docker compose --env-file docker.env up --build`.

O GitHub Actions roda os testes a cada push (`.github/workflows/ci.yml`) e chama as tarefas diárias
(lembretes + perda de XP por inatividade) em `tarefas-diarias.yml`.

## Como trabalhar nisto

- **Cada pessoa usa o seu próprio branch do banco** (Neon) e a connection string do papel `simbio_app`;
  só quem administra o banco usa a do dono. Nada de senha no Git nem no chat.
- **Mudança no banco = migração nova** (`banco/migrations/005_...sql`), nunca editar uma antiga.
- **Rota nova da API = teste novo** em `servidor/test/`.
- O app **nunca** fala com o banco: só com a API, por `src/api/`. XP, Sementes, papel (`tipo`) e status
  quem decide é o servidor: o app só mostra o que ele devolve.

## Telas × API (referência)

Todas as telas já usam a API. A tabela abaixo diz qual função cada uma chama, para quem for mexer nelas.
Para uma tela nova: chame a função pronta de `src/api` (tudo tipado: o editor completa os campos).

```ts
import { listarConversas, enviarMensagem, tempoReal, ErroApi } from '../api';

const [conversas, setConversas] = useState<ItemConversa[]>([]);
const recarregar = () => listarConversas().then(setConversas).catch(e => setAviso((e as ErroApi).message));
useEffect(() => {
  recarregar();
  // no lugar do onSnapshot:
  return tempoReal.ouvir(ev => { if (ev.tipo === 'mensagem' || ev.tipo === 'conversas') recarregar(); });
}, []);
```

Regras rápidas:
- **Erros**: toda função lança `ErroApi` com `message` já em português, pronta para o toast. `status 0` = sem internet.
- **Fotos**: `enviarArquivo(uri)` devolve `{ id }`; mostre com `<Image source={fonteDoArquivo(id)} />`. Acabou o base64.
- **Ids** de pessoas, elos e conversas agora são UUID. O `uid` do AsyncStorage passa a ser o id da API.
- **Datas** de agenda são texto `AAAA-MM-DD`; as demais vêm em ISO.
- Teste com o servidor rodando (`cd servidor; npm run dev`) e `npm run web`.

| Tela / arquivo | Hoje (Firestore) | Trocar por (`src/api`) |
|---|---|---|
| `Index.tsx` (início) | `usuarios`, `posts`, `eventos_admin`, `lembretes`, `conversas`, `match_solicitacoes` | `eu`, `meuXp`, `fazerCheckin`, `listarPosts`, `marcarPostLido`, `listarEventos`, `listarLembretes`, `listarConversas` (badge = soma de `naoLidas`), `listarSolicitacoes` |
| `Perfil.tsx` | `usuarios`, `medalhas` | `eu`, `verPerfil(id)`, `editarPerfil`, `definirMaterias`, `listarMaterias`, `enviarArquivo` + `definirFoto`, `listarElos`, `exportarMeusDados`, `excluirMinhaConta` |
| `Perfilpublico.tsx` | `usuarios`, `medalhas` | `verPerfil(id)` (se `restrito`, mostre só nome/foto/nível) |
| `Configuracoes.tsx`, `AppSettingsContext` | `usuarios`, `lembretes`, `eventos_admin` | `lerPreferencias`, `salvarPreferencias`, `editarPerfil` (visibilidade, online, aparecer no Match), `alterarSenha` |
| `Leaderboard.tsx` | `usuarios` (lista inteira) | `ranking({ pagina, serie })` |
| `Loja.tsx`, `gamificationService.ts` | `usuarios` (XP calculado no app) | `loja`, `comprarItem`, `equipar`, `meuXp`. **Apague** o cálculo de XP do app |
| `Match.tsx` | `usuarios`, `match_solicitacoes`, `conversas` | `descobrir(materias)`, `pedirElo`, `listarSolicitacoes`, `responderSolicitacao`, `listarElos`, `finalizarElo` |
| `Chat.tsx`, `utils/conversas.ts` | `chats/.../messages` + `onSnapshot` | `verConversa`, `listarMensagens`, `enviarMensagem`, `marcarLida`, `editarMensagem`, `apagarMensagem`, `favoritar`, `limparConversa`, `silenciarConversa`, `denunciarMensagem`, `tempoReal` |
| `GrupoChat.tsx`, `gruposService.ts`, `convitesService.ts`, `SeletorPessoas.tsx` | `conversas`, `mensagens`, convites | as mesmas do chat + `criarGrupo`, `editarGrupo`, `convidarParaGrupo`, `meusConvites`, `responderConvite`, `sairDoGrupo`, `removerDoGrupo`, `promoverAdmin`, `desbanir` |
| `FeedResumos.tsx`, `resumosService.ts` | `resumos`, `comentarios` | `listarResumos`, `criarResumo`, `editarResumo`, `apagarResumo`, `reagirResumo`, `avaliarResumo`, `listarComentarios`, `comentar`, `editarComentario`, `apagarComentario` |
| `Calendario.tsx` | `eventos_admin`, `lembretes` | `listarEventos`, `criarEvento`/`editarEvento`/`apagarEvento` (admin), `listarLembretes`, `criarLembrete`, `editarLembrete`, `apagarLembrete`, `avisosDispensados`, `dispensarAviso` |
| `Admin.tsx`, `EditorPost.tsx` | `usuarios`, `posts` | `adminNumeros`, `adminListarUsuarios`, `adminAlterarUsuario`, `adminDenuncias`, `adminAnalisarDenuncia`, `publicarPost`, `editarPost`, `postsEmLote` |
| `denunciasService.ts` | `denuncias` | `denunciarMensagem` |
| `NotificacaoProvider.tsx` | `onSnapshot` de conversas/solicitações/eventos | `tempoReal.ouvir` (mensagens) e recarregar `listarSolicitacoes`/`meusConvites` ao voltar para o app. **Os disparos de push saem do app**: o servidor já envia sozinho |
| `pushNotificationsService.ts` | `dispararPush*` chamando a Vercel | Já registra o aparelho na API. Depois de migrar as telas, **apague** `dispararPush`, `dispararPushSerie`, `dispararPushTodos` e `notificarAdmins` |

Falta só desligar o que sobrou do Firebase fora do app: `api/` e `vercel.json` (backend antigo de push),
`firestore.rules`, e as chaves `EXPO_PUBLIC_FIREBASE_*` do `.env` (o app não usa mais). O `google-services.json`
continua: é o FCM, que entrega as notificações no Android.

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

Sobe o servidor WebSocket em `ws://localhost:3001`. É legado e não tem login: só aceita conexões da própria máquina e não deve ir para o ar.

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
