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
na página de confirmação, CORS, JSON gigante. 25 testes.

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

1. Crie a conta em [brevo.com](https://brevo.com) (300 e-mails por dia no plano gratuito).
2. **Senders & IP → Senders**: cadastre e confirme **um e-mail seu** como remetente (não precisa de domínio).
3. **SMTP & API → SMTP**: copie o **login** (algo como `xxxx@smtp-brevo.com`) e crie uma **chave SMTP**.
4. No Render: `SMTP_HOST=smtp-relay.brevo.com` · `SMTP_PORT=587` · `SMTP_USUARIO=<login>` ·
   `SMTP_SENHA=<chave SMTP>` · `EMAIL_DE=Simbio <seu-email-confirmado>`.

## Ainda não feito (próximos passos)

- Perfil, matérias, visibilidade e foto (upload de arquivos: R2/Supabase, a decidir).
- Gamificação (check-in, finalizar elo, loja) usando `registrar_movimento` do banco.
- Ranking, resumos, agenda, posts, elos e chat (WebSocket) e push.
- Rotas de administrador (aprovar funcionário, suspender, promover).
- Exportar e excluir os dados de uma pessoa (LGPD): hoje a exclusão funciona no banco,
  mas quem tem XP é **anonimizada**, não apagada.
