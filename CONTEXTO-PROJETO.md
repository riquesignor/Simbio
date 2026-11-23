# Simbio — contexto do projeto (para outros chats / colegas)

> Resumo para quem vai continuar o trabalho. **Não contém senhas.** Os segredos ficam só nos
> painéis (Render, cPanel, Neon, Firebase) e nos arquivos `.env` locais, que o Git ignora.

## O que é
App de TCC para estudantes do Colégio Anchieta: alunos se conectam em **elos** (um ensina, outro aprende),
conversam por **chat**, ganham **XP/Sementes** (gamificação com níveis de animais), postam **resumos**,
veem a **agenda** da escola e um **mural** de avisos. Tem painel de **administrador**.

- E-mail de aluno: `@escolas.anchieta.br` (ativa ao confirmar o e-mail). Funcionário: `@anchieta.br`
  (fica aguardando aprovação de um administrador).
- Repositório: `github.com/riquesignor/Simbio` (privado), branch `main`.

## Arquitetura (saímos do Firebase)
```
App celular (React Native/Expo, APK)  ─┐
                                        ├─►  API (Node 22+/Express, pasta servidor/)  ─►  PostgreSQL (pasta banco/)
Navegador (npm run web)               ─┘          + WebSocket /tempo-real (chat ao vivo)
```
- O app **nunca** fala com o banco: só com a API (`src/api/` no app).
- Firebase ficou **só** como "carteiro" das notificações push (FCM) no Android.
- Segurança: senhas Argon2, JWT de 15 min + refresh com rotação, RLS no banco, XP só o servidor altera.
- Testes: `cd servidor && npm test` (110 testes). Formato cPanel: `TESTE_CPANEL=1 npm test`.

## Onde está cada coisa (no ar)
| Peça | Onde | Observação |
|---|---|---|
| **API do app (produção do TCC)** | Render: `https://simbio.onrender.com` | Tem tempo real. Plano grátis dorme após 15 min (abrir `/saude` antes de usar). |
| **Banco do app** | Neon (PostgreSQL 18, São Paulo) | Migrações em `banco/migrations` (`npm run migrar`). |
| **Fotos/anexos** | Supabase Storage, bucket privado `arquivos` | `ARMAZENAMENTO_DRIVER=supabase` no Render. |
| **E-mail do app** | Brevo pela API HTTPS (`EMAIL_MODO=brevo`) | O Render grátis bloqueia SMTP. Remetente verificado: `simbio.prjt@gmail.com`. |
| **Push** | Firebase Cloud Messaging | Chave da conta de serviço nas variáveis do Render. |
| **Lembretes diários** | GitHub Actions → `POST /tarefas/diarias` | Segredos `API_URL` e `CRON_SECRET` no GitHub. |
| **APK** | `eas build -p android --profile preview` | Endereço da API no `eas.json` (`EXPO_PUBLIC_API_URL`). |

## Domínio `simbio.com.br` (cPanel, cedido pelo professor)
- **`simbio.com.br`** → **landing page** do projeto: apresentação, simulação limitada do app
  (só demonstração, pode ser com dados de mentira) e "quer na sua escola? entre em contato".
  **Não precisa de chat em tempo real.**
- **E-mail:** conta `nao-responda@simbio.com.br` criada (SMTP: `mail.simbio.com.br`, porta 465).
- **`api.simbio.com.br`:** a mesma API instalada no cPanel (Setup Node.js App, Node 24, pasta
  `/home/simbio/simbio-api`, entrada `app.cjs`) com banco PostgreSQL **10** do cPanel (`simbio_simbio`,
  usuários `simbio_app` e `simbio_leitura`, instalado por `banco/cpanel/instalar.sql`).
  `/saude` funciona, **mas o nginx da hospedagem bloqueia WebSocket** → sem chat ao vivo lá.
  Por isso o **app de verdade continua no Render+Neon**; a API do cPanel pode servir para o formulário de
  contato da landing ou ficar parada.
- Decisão: quando uma escola fechar, o app oficial vai para um serviço com tempo real; a landing fica no cPanel.

## Regras de trabalho combinadas
- Nunca colocar senha/chave/connection string no Git nem no chat.
- Mudança no banco = migração nova (`banco/migrations/005_...`), nunca editar as antigas.
  Para o cPanel, regenerar o instalador: `node banco/scripts/gerar-instalar-cpanel.mjs`.
- Rota nova na API = teste novo em `servidor/test/`.
- Versões de dependências fixas e com pelo menos 2 semanas de lançamento.
- Detalhes: `README.md` (raiz), `servidor/README.md`, `banco/README.md`.
