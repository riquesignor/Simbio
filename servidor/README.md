# Simbio · API

API única do Simbio, usada pelo **app mobile** e pela **versão web**. É a única coisa
que conversa com o banco PostgreSQL (pasta `../banco`). O app nunca acessa o banco.

Node.js + Express 5 · `pg` (consultas parametrizadas) · Zod (validação) ·
Argon2id (senhas) · JWT curto + refresh token com rotação · Helmet · limite de tentativas.

## Rodar na sua máquina

```bash
cd servidor
npm install
cp .env.example .env      # preencha DATABASE_URL e JWT_SECRET (veja o arquivo)
npm run dev               # http://localhost:3000/saude
```

Com `EMAIL_MODO=console`, os links de confirmação e de nova senha aparecem **no terminal
onde o servidor está rodando** (não sai e-mail de verdade).

## Testes (não precisam de banco nem internet)

```bash
npm test
```

Sobem um PostgreSQL embutido, aplicam as migrações reais de `../banco/migrations`,
rodam a API e tentam "atacar" as regras: virar admin no cadastro, senha errada, bloqueio
por tentativas, reuso de refresh token roubado, token de e-mail usado duas vezes, XSS
na página de confirmação, CORS, JSON gigante, executável disfarçado de imagem, ver arquivo
ou conversa de outra pessoa, push para quem desligou a categoria, intruso no chat, nota fora da regra
das estrelas, XP em dobro, aluno no painel de admin. **96 testes.**

## Rotas

| Método e rota | O que faz | Login |
|---|---|---|
| `GET /saude` | Confere API e banco | não |
| `POST /auth/cadastro` | Cria conta (e-mail da escola + RA + aceite dos termos) e envia o link | não |
| `GET/POST /auth/verificar-email` | Página do link e confirmação (o botão faz o POST) | não |
| `POST /auth/login` | Entra. `cliente: "mobile"` recebe o refresh no corpo; `"web"` em cookie HttpOnly | não |
| `POST /auth/refresh` | Troca o refresh token (rotação). Reuso do antigo derruba todas as sessões | refresh |
| `POST /auth/logout` | Encerra a sessão | refresh |
| `POST /auth/esqueci-senha` | Envia link de nova senha (resposta igual exista ou não o e-mail) | não |
| `GET/POST /auth/redefinir-senha` | Página do link e troca da senha | não |
| `GET /eu` | Perfil de quem está logado | sim |
| `POST /eu/alterar-senha` | Troca a senha (exige a atual) e derruba as outras sessões | sim |
| `PUT /eu/dispositivo` · `DELETE /eu/dispositivo` | Registra/remove o token FCM do aparelho (push) | sim |
| `POST /arquivos` | Envia arquivo (corpo = os bytes). Confere o tipo real; imagem até 5 MB, outros até 25 MB | sim |
| `GET /arquivos/:id` | Baixa, só se a pessoa pode ver (dono, foto de perfil, conversa, resumo, post) | sim |
| `PUT /eu/foto` | Define ou remove a foto de perfil | sim |
| `GET /materias` · `GET /usuarios/:id` | Lista de matérias · perfil de alguém (respeita a visibilidade) | sim |
| `PATCH /eu` · `PUT /eu/materias` · `GET/PATCH /eu/preferencias` | Editar perfil, matérias (ensina/aprende), preferências de aviso | sim |
| `POST/DELETE /eu/presenca` | Online/offline (o WebSocket já faz isso sozinho) | sim |
| `POST /eu/checkin` · `GET /eu/xp` | Check-in diário (10 XP + 10 Sementes, sequência) · XP, nível e histórico | sim |
| `GET /loja` · `POST /loja/:id/comprar` · `PUT /eu/equipados` | Loja de cosméticos (402 sem saldo, 403 nível baixo) | sim |
| `GET /ranking` | Ranking por XP (`?pagina&serie`), sem perfis privados, com a minha posição | sim |
| `GET/POST /resumos` · `GET/PATCH/DELETE /resumos/:id` | Resumos (privado só o autor vê) | sim |
| `PUT /resumos/:id/reacao` · `PUT /resumos/:id/avaliacao` | Curtir/descurtir · nota 1 a 5 (autor não se avalia) | sim |
| `GET/POST /resumos/:id/comentarios` · `PATCH/DELETE /comentarios/:id` | Comentários (push para o autor) | sim |
| `GET/POST/PATCH/DELETE /agenda/eventos` | Eventos da escola por série (criar/editar: Administrador; push para a série) | sim |
| `GET/POST/PATCH/DELETE /agenda/lembretes` | Lembretes pessoais (só o dono) | sim |
| `GET /eu/notificacoes-vistas` · `PUT /eu/notificacoes-vistas/:chave` | Avisos dispensados | sim |
| `GET/POST /posts` · `PATCH/DELETE /posts/:id` · `POST /posts/lote` · `POST /posts/:id/visualizacao` | Mural (publicar: Administrador ou Gremista; push para todos) | sim |
| `GET /elos/descobrir` | Quem ensina as matérias (tira pendentes, elos e recusas de 15 dias) | sim |
| `GET/POST /elos/solicitacoes` · `POST /elos/solicitacoes/:id/responder` | Pedir elo e responder (recusar fecha todos os pedidos da pessoa) | sim |
| `GET /elos` · `POST /elos/:id/finalizar` | Meus elos · finalizar (só o aluno; regra das estrelas; XP dos dois; 3 por dia) | sim |
| `GET /conversas` · `POST /conversas/diretas` · `GET /conversas/:id` | Lista com não lidas e prévia · abrir conversa (precisa de elo) · detalhes e membros | sim |
| `GET/POST /conversas/:id/mensagens` | Mensagens (texto, imagem, vídeo, documento, resposta). Push agrupado | sim |
| `POST /conversas/:id/lida` · `/limpar` · `DELETE /conversas/:id` · `PUT /conversas/:id/silenciar` | Lida (✓✓) · limpar só para mim · ocultar · silenciar | sim |
| `PATCH/DELETE /mensagens/:id` · `PUT/DELETE /mensagens/:id/favorita` · `GET /eu/favoritas` · `POST /mensagens/:id/denunciar` | Editar · apagar (`?para=mim\|todos`, todos até 30 min) · favoritas · denúncia | sim |
| `POST /grupos` · `PATCH /grupos/:id` · `POST /grupos/:id/convites` | Grupos de até 8 pessoas | sim |
| `GET /eu/convites` · `POST /convites/:id/responder` · `POST /grupos/:id/sair` | Convites e sair (o último admin passa o cargo) | sim |
| `POST /grupos/:id/membros/:uid/remover` · `/promover` · `DELETE /grupos/:id/banidos/:uid` | Remover/banir, promover, desbanir (admin do grupo) | sim |
| `GET /admin/usuarios` · `PATCH /admin/usuarios/:id` | Buscar, aprovar funcionário (com tipo), suspender (derruba sessões) | Administrador |
| `GET /admin/denuncias` · `PATCH /admin/denuncias/:id` · `GET /admin/numeros` | Denúncias (com cópia da mensagem) e números do app | Administrador |
| `GET /eu/dados` · `DELETE /eu` | Exportar meus dados · excluir conta (pede a senha; anonimiza e apaga arquivos) | sim |
| `POST /tarefas/diarias` | Lembretes (3 dias, 1 dia, no dia) + perda de XP por inatividade. Header `X-Cron-Secret` | segredo |
| `WS /tempo-real` | Tempo real: 1ª mensagem `{"tipo":"auth","token":"<accessToken>"}`. Eventos: `mensagem`, `mensagem_editada`, `mensagem_apagada`, `lida`, `digitando`, `conversas`, `elo_finalizado` | token |

O app manda `Authorization: Bearer <accessToken>` (vale 15 minutos) e renova com `/auth/refresh`.

## Regras de segurança que já valem

- `tipo` e `status` **nunca** vêm do app: todo cadastro nasce `Aluno` + `pendente`.
- E-mail `@escolas.anchieta.br` vira ativo ao confirmar. E-mail `@anchieta.br` confirma, mas
  fica **aguardando aprovação** de um administrador.
- Senha mínima de 8 caracteres, hash Argon2id; nunca guardada nem registrada em log.
- Login errado dá sempre a mesma resposta (não revela quem tem conta) e bloqueia após 8
  falhas por IP + e-mail em 15 minutos.
- Papel e status vêm do **banco** a cada requisição: suspender alguém vale na hora.
- O banco recebe quem está logado (`app.usuario_id`) e aplica o Row Level Security.
- Toda ação sensível grava em `auditoria`; o aceite dos termos grava em `consentimentos` (LGPD).

## Colocar no ar de graça (Render)

O Render hospeda a API e aceita WebSocket (necessário para o chat). O plano gratuito
**dorme após 15 minutos sem uso** e a primeira requisição depois disso demora cerca de 1 minuto.
Para a demonstração, abra `/saude` uns minutos antes.

1. Em [render.com](https://render.com), **New → Web Service** e conecte o repositório `riquesignor/Simbio`.
2. Preencha: **Root Directory** `servidor` · **Build Command** `npm install` ·
   **Start Command** `npm start` · **Instance Type** `Free` · **Region** `São Paulo` se aparecer
   (senão `Ohio`) · **Health Check Path** `/saude`.
3. Em **Environment**, crie as variáveis do `.env.example`, com estes valores:
   - `NODE_ENV` = `production` · `TRUST_PROXY` = `1`
   - `DATABASE_URL` = a string do papel `simbio_app` (usuário e senha do `simbio_app`, não do dono)
   - `JWT_SECRET` = valor aleatório novo (o de produção deve ser diferente do seu `.env` local)
   - `URL_PUBLICA` = `https://NOME-DO-SERVICO.onrender.com` (aparece no topo da página do serviço)
   - `ORIGENS_PERMITIDAS` = o endereço do site web, se já existir
   - `EMAIL_MODO` = `smtp` e as variáveis `SMTP_*` e `EMAIL_DE` (próximo item)
4. Em produção o servidor **recusa subir** com `EMAIL_MODO=console`, por segurança.

### E-mail grátis (Brevo)

O Render grátis **bloqueia as portas SMTP** (25/465/587), então o envio é pela **API HTTPS do Brevo**:

1. Crie a conta em [brevo.com](https://brevo.com) (300 e-mails por dia no plano gratuito).
2. **Senders**: cadastre e confirme **um e-mail seu** como remetente (não precisa de domínio).
3. **SMTP & API → aba API Keys → Generate a new API key** (começa com `xkeysib-`).
4. No Render: `EMAIL_MODO=brevo` · `BREVO_API_KEY=<a chave>` · `EMAIL_DE=Simbio <seu-email-confirmado>`.
   (As variáveis `SMTP_*` podem ser apagadas.)

## Peças prontas para encaixar rotas

- **Push:** `enviarPush({ usuarioId, tipo, titulo, corpo, dados, tag, imagem })` em `src/push/enviar.js`. Respeita as
  preferências, manda para todos os aparelhos e apaga token morto. O envio real (FCM) está em `push/mensageiro.js`.
  Quem chama checa "conversa silenciada" antes.
- **Arquivos:** `armazenamento/` tem a interface (`salvar/ler/apagar`) e o driver de disco. Para S3, crie outro driver
  com os mesmos 3 métodos. A regra de quem pode ver cada arquivo está em `PODE_VER` (`arquivos.js`): ao criar um recurso
  que usa arquivo, acrescente a linha dele ali.
- **Banco com o usuário certo:** `db.transacao(fn, { usuarioId })` já diz ao PostgreSQL quem está logado (RLS).
  Tarefas do servidor usam `{ sistema: true }`.
- **Docker:** `Dockerfile` desta pasta e `../docker-compose.yml` (veja o README da raiz).

## Ainda não feito (próximos passos)

- Arquivos: em produção use `ARMAZENAMENTO_DRIVER=supabase` (Supabase Storage, bucket privado). Com `disco`,
  no Render grátis as fotos somem a cada reinício.
- Trocar as telas do app (guia no README da raiz).
- Medalhas: a tabela existe e o perfil já mostra; falta a regra de quando cada uma é dada.
- Aviso de `sslmode`: na `DATABASE_URL`, troque `sslmode=require` por `sslmode=verify-full` (mesma segurança, some o aviso).
