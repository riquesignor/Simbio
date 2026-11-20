# Simbio · Banco de dados (PostgreSQL)

Banco único do Simbio, compartilhado pelo **app mobile** e pela **versão web**.
Segue o documento *"Simbio: migração Firebase → PostgreSQL" (v1)*, ajustado ao que
o app mobile realmente usa hoje (grupos, convites, denúncias, comentários, push etc.).

```
App mobile ─┐
            ├─HTTPS─► API (Node.js) ──TLS──► PostgreSQL (Neon, São Paulo)
Site web ───┘
```

Nenhum app fala direto com o banco: só a API. Este repositório cuida **apenas do banco**.

## O que tem aqui

| Arquivo | Para que serve |
|---|---|
| `migrations/001_base.sql` | 20 tipos, 37 tabelas, 2 visões, chaves, CHECKs, índices e gatilhos |
| `migrations/002_seguranca.sql` | Papéis (`simbio_app`, `simbio_leitura`), permissões e Row Level Security |
| `migrations/003_catalogos.sql` | Matérias (27) e cosméticos da loja (11) |
| `migrations/004_auditoria_exclusao.sql` | Permite anonimizar a auditoria ao excluir uma conta (LGPD) |
| `scripts/migrar.js` | Aplica as migrações em ordem e registra o que já rodou |
| `scripts/definir-senhas.js` | Liga o login dos papéis com senhas do `.env` |
| `scripts/testar-local.js` | 44 testes de segurança num PostgreSQL embutido (sem servidor) |

## Testar na sua máquina (não precisa de banco)

```bash
npm install
npm test
```

## Subir na nuvem (Neon), uma vez só

Recomendação: **[Neon](https://neon.tech)**. É PostgreSQL de verdade, gratuito para o
tamanho do projeto, com TLS obrigatório, backup automático e região **São Paulo**
(dados no Brasil ajudam na LGPD). O recurso de *branches* deixa cada dev ter uma
cópia própria do banco para testar sem estragar o principal.

1. Crie a conta em neon.tech e um projeto **simbio**:
   - Postgres version: **16**
   - Region: **AWS São Paulo (sa-east-1)**
   - Database name: **simbio**
2. Em **Connect**, copie a *connection string* (papel `neondb_owner`).
3. Neste repositório: copie `.env.example` para `.env` e cole a string em
   `DATABASE_URL_MIGRACAO`. Gere as duas senhas com o comando que está no arquivo.
4. Rode:
   ```bash
   npm run migrar
   npm run senhas
   ```
5. A API vai se conectar com o papel **`simbio_app`** (nunca com o dono):
   ```
   postgresql://simbio_app:<SENHA_SIMBIO_APP>@<mesmo host do Neon>/simbio?sslmode=require
   ```

### Equipe (4 pessoas)

- Convide os outros 3 no Neon (Settings → Members/Organization).
- **Branch `main` = produção.** Só a API e quem faz as migrações usam.
- Cada dev cria um branch próprio (`dev-henrique`, `dev-heloisa`...) a partir do `main`
  e usa a connection string dele no `.env` local.
- Senhas e connection strings **nunca** vão para o Git nem para o chat. Compartilhe
  pelo próprio Neon ou por um gerenciador de senhas.

### Mudar a estrutura depois

Nunca edite uma migração já aplicada. Crie a próxima (`004_o_que_mudou.sql`) e rode
`npm run migrar`. O script recusa migração antiga alterada.

## Como a API usa a segurança do banco

Em toda requisição autenticada, dentro da transação:

```sql
SELECT set_config('app.usuario_id', $1, true);   -- $1 = id do usuário logado
```

A partir daí o banco só devolve as mensagens das conversas dele, os próprios
lembretes, os resumos públicos e os privados dele, e os elos de que ele participa.
Tarefas do servidor (cron de lembretes, decaimento) usam `set_config('app.sistema','on',true)`.

XP e Sementes só mudam por `registrar_movimento(...)`, que atualiza o saldo e grava o
histórico (`movimentos_xp`) na mesma transação. A API não tem permissão de alterar
`xp_total`/`moedas_saldo` diretamente.

## Diferenças em relação ao PDF (e por quê)

| Ponto | PDF | Aqui | Motivo |
|---|---|---|---|
| Chat | `mensagens` ligadas a `elos` | `conversas` (direta ou grupo) + `conversa_membros` | O app tem grupos de estudo, e a conversa 1:1 continua depois do elo |
| Ler/limpar/apagar/silenciar | não previsto | colunas em `conversa_membros` | Recursos que o app já tem |
| Elos | `UNIQUE (a, b)` | um elo **ativo** por par | O app permite novo ciclo depois de finalizar |
| Aluno do elo | não previsto | `elos.aluno_id` | É quem avalia ao finalizar |
| Avaliação | `estrelas 0..5` | + regra: entendeu → 4–5, não entendeu → 0–3 | Regra atual do app, garantida no banco |
| Cosméticos equipados | 1 por categoria | 1 por **âncora** (cabeça, olhos, pescoço, moldura) | O app permite óculos + colar ao mesmo tempo |
| Push | não previsto | `dispositivos_push` (vários aparelhos) | Substitui o `fcmToken` único |
| Preferências | não previsto | `usuario_preferencias` | Substitui `notif_prefs` |
| Resumos | só avaliação | + `resumo_reacoes` e `resumo_comentarios` | Curtir/não curti e comentários do app |
| Grupos | não previsto | `conversa_banidos`, `convites_grupo` | Recursos do app |
| Denúncias | não previsto | `denuncias` com cópia do texto | Admin analisa sem ler a conversa |
| Posts | sem ocultar | `oculto`, `subtitulo`, `tags`, `post_anexos` | "Ocultar" do modo editor |
| LGPD | requisito | `consentimentos`, `usuarios.excluido_em` | Aceite dos termos e exclusão por anonimização |
| Migração | não previsto | `usuarios.firebase_uid` | Ligar cada conta antiga à nova na Fase 5 |
