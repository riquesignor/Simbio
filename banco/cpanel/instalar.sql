-- ═══ Simbio · instalação do banco no cPanel (gerado por scripts/gerar-instalar-cpanel.js) ═══
-- ANTES de rodar: crie no cPanel os usuários simbio_app e simbio_leitura (Bancos de dados PostgreSQL).
-- Rode UMA vez, no banco simbio_simbio, pelo phpPgAdmin (aba SQL). Tudo ou nada: se der erro, nada fica pela metade.
BEGIN;

CREATE TABLE IF NOT EXISTS schema_migracoes (
  nome        text PRIMARY KEY,
  sha256      text NOT NULL,
  aplicada_em timestamptz NOT NULL DEFAULT now()
);

-- gen_random_uuid(): embutida no PostgreSQL 13+. Em versão mais antiga, cria uma equivalente (UUID v4).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'gen_random_uuid') THEN
    EXECUTE $f$
      CREATE FUNCTION gen_random_uuid() RETURNS uuid LANGUAGE sql VOLATILE AS $g$
        SELECT (lpad(to_hex((random()*4294967295)::bigint), 8, '0') || '-' ||
                lpad(to_hex((random()*65535)::int), 4, '0') || '-4' ||
                lpad(to_hex((random()*4095)::int), 3, '0') || '-' ||
                to_hex(8 + (random()*3)::int) || lpad(to_hex((random()*4095)::int), 3, '0') || '-' ||
                lpad(to_hex((random()*281474976710655)::bigint), 12, '0'))::uuid
      $g$;
    $f$;
  END IF;
END $$;

-- ─────────────── 001_base.sql ───────────────
-- ═══════════════════════════════════════════════════════════════════════════
-- Simbio · 001_base.sql
-- Estrutura completa: tipos, tabelas, chaves, CHECKs, índices e gatilhos.
-- Baseado no documento "Simbio: migração Firebase → PostgreSQL" (v1) e no que
-- o app mobile (Expo) realmente grava hoje no Firestore. Serve web e mobile.
-- Rode como o dono do banco (papel de migração). Não contém dados nem senhas.
-- ═══════════════════════════════════════════════════════════════════════════

-- (extensão pgcrypto removida: não existe nesta hospedagem)
-- (extensão text removida: não existe nesta hospedagem)

-- ───────────────────────────────────────────────────────────────────────────
-- 1. TIPOS
-- ───────────────────────────────────────────────────────────────────────────
CREATE TYPE tipo_usuario        AS ENUM ('Aluno', 'Gremista', 'Administrador');
CREATE TYPE papel_comunidade    AS ENUM ('aprender', 'ensinar');
CREATE TYPE status_usuario      AS ENUM ('pendente', 'ativo', 'suspenso', 'excluido');
CREATE TYPE visibilidade_perfil AS ENUM ('Público', 'Apenas Contatos', 'Privado');
CREATE TYPE tipo_materia_uso    AS ENUM ('ensinar', 'aprender');
CREATE TYPE tipo_evento         AS ENUM ('Prova', 'Feriado', 'Aviso', 'Evento');
CREATE TYPE status_solicitacao  AS ENUM ('pendente', 'aceita', 'recusada', 'cancelada');
CREATE TYPE categoria_cosmetico AS ENUM ('chapeu', 'acessorio', 'moldura');
CREATE TYPE ancora_cosmetico    AS ENUM ('cabeca', 'olhos', 'pescoco', 'moldura');
CREATE TYPE animal              AS ENUM ('coruja', 'raposa', 'gaviao', 'leopardo', 'tubarao');
CREATE TYPE origem_movimento    AS ENUM ('checkin', 'elo_aluno', 'elo_professor', 'compra',
                                         'decaimento', 'ajuste_admin', 'migracao');
CREATE TYPE categoria_post      AS ENUM ('destaque', 'oportunidades', 'olimpiadas', 'avisos', 'passeios');
CREATE TYPE tipo_conversa       AS ENUM ('direta', 'grupo');
CREATE TYPE papel_membro        AS ENUM ('membro', 'admin');
CREATE TYPE tipo_mensagem       AS ENUM ('texto', 'imagem', 'video', 'documento', 'sistema');
CREATE TYPE status_convite      AS ENUM ('pendente', 'aceito', 'recusado', 'cancelado');
CREATE TYPE status_denuncia     AS ENUM ('pendente', 'procedente', 'descartada');
CREATE TYPE finalidade_token    AS ENUM ('verificar_email', 'redefinir_senha');
CREATE TYPE plataforma_push     AS ENUM ('android', 'ios', 'web');
CREATE TYPE tipo_reacao         AS ENUM ('curtir', 'descurtir');

-- Atualiza `atualizado_em` sozinho em todo UPDATE.
CREATE FUNCTION tocar_atualizado_em() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.atualizado_em := now();
  RETURN NEW;
END $$;

-- Tabelas de histórico só aceitam inserção (ledger e auditoria).
CREATE FUNCTION bloquear_alteracao() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A tabela % só aceita inserção', TG_TABLE_NAME;
END $$;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. CONTAS E SEGURANÇA
-- ───────────────────────────────────────────────────────────────────────────
CREATE TABLE usuarios (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                    text NOT NULL UNIQUE,
  email_verificado_em      timestamptz,
  senha_hash               text,                          -- Argon2id. Nulo = ainda não definiu (conta migrada)
  nome_completo            text NOT NULL CHECK (char_length(btrim(nome_completo)) BETWEEN 2 AND 120),
  ra                       text UNIQUE,                    -- só alunos
  serie                    text,                           -- '1', '2', '3'
  curso                    text,                           -- 'Regular', 'Técnico'...
  sala                     text,                           -- 'A', 'B'...
  tipo                     tipo_usuario NOT NULL DEFAULT 'Aluno',      -- definido pelo SERVIDOR
  papel_comunidade         papel_comunidade NOT NULL DEFAULT 'aprender',
  status                   status_usuario NOT NULL DEFAULT 'pendente',
  bio                      text CHECK (char_length(bio) <= 500),
  foto_id                  uuid,                           -- FK adicionada depois de `arquivos`
  -- gamificação (só o servidor altera, sempre junto de uma linha em movimentos_xp)
  xp_total                 integer NOT NULL DEFAULT 0 CHECK (xp_total >= 0),
  moedas_saldo             integer NOT NULL DEFAULT 0 CHECK (moedas_saldo >= 0),
  streak_dias              integer NOT NULL DEFAULT 0 CHECK (streak_dias >= 0),
  ultimo_checkin_dia       date,
  matches_bonificados_hoje integer NOT NULL DEFAULT 0 CHECK (matches_bonificados_hoje >= 0),
  ultimo_reset_diario      date,
  ultimo_acesso            timestamptz,
  ultimo_decaimento_check  timestamptz,
  avaliacao_media          numeric(3,2) CHECK (avaliacao_media BETWEEN 0 AND 5),
  avaliacao_contagem       integer NOT NULL DEFAULT 0 CHECK (avaliacao_contagem >= 0),
  -- privacidade
  visibilidade             visibilidade_perfil NOT NULL DEFAULT 'Público',
  mostrar_status_online    boolean NOT NULL DEFAULT true,
  visivel_match            boolean NOT NULL DEFAULT true,  -- aparecer em "Descobrir" nos elos
  online                   boolean NOT NULL DEFAULT false,
  ultimo_ping              timestamptz,
  -- migração e LGPD
  firebase_uid             text UNIQUE,                    -- só para a importação do Firestore
  excluido_em              timestamptz,                    -- conta anonimizada a pedido do titular
  criado_em                timestamptz NOT NULL DEFAULT now(),
  atualizado_em            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT aluno_tem_ra CHECK (tipo <> 'Aluno' OR ra IS NOT NULL OR status IN ('pendente', 'excluido'))
);
CREATE TRIGGER usuarios_atualizado BEFORE UPDATE ON usuarios
  FOR EACH ROW EXECUTE FUNCTION tocar_atualizado_em();
CREATE INDEX usuarios_ranking_idx ON usuarios (xp_total DESC) WHERE status = 'ativo';
CREATE INDEX usuarios_turma_idx   ON usuarios (serie, curso, sala);

-- Preferências (antes: notif_prefs dentro do usuário + filtro de série no aparelho)
CREATE TABLE usuario_preferencias (
  usuario_id      uuid PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
  notif_geral     boolean NOT NULL DEFAULT true,
  notif_avisos    boolean NOT NULL DEFAULT true,
  notif_eventos   boolean NOT NULL DEFAULT true,
  notif_match     boolean NOT NULL DEFAULT true,
  notif_mensagens boolean NOT NULL DEFAULT true,
  notif_diario    boolean NOT NULL DEFAULT true,
  serie_filtro    text,
  atualizado_em   timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER usuario_preferencias_atualizado BEFORE UPDATE ON usuario_preferencias
  FOR EACH ROW EXECUTE FUNCTION tocar_atualizado_em();

-- Aparelhos que recebem push (antes: um único fcmToken por usuário)
CREATE TABLE dispositivos_push (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id    uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  token         text NOT NULL UNIQUE,
  plataforma    plataforma_push NOT NULL,
  criado_em     timestamptz NOT NULL DEFAULT now(),
  ultimo_uso_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dispositivos_push_usuario_idx ON dispositivos_push (usuario_id);

-- Refresh tokens (só o hash)
CREATE TABLE sessoes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id  uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  expira_em   timestamptz NOT NULL,
  revogada_em timestamptz,
  criada_em   timestamptz NOT NULL DEFAULT now(),
  ip          inet,
  user_agent  text
);
CREATE INDEX sessoes_usuario_ativas_idx ON sessoes (usuario_id) WHERE revogada_em IS NULL;

-- Confirmação de e-mail e redefinição de senha (uso único, só o hash)
CREATE TABLE tokens_verificacao (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  finalidade finalidade_token NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expira_em  timestamptz NOT NULL,
  usado_em   timestamptz,
  criado_em  timestamptz NOT NULL DEFAULT now()
);

-- Ações sensíveis (login, falha, troca de senha, promoção, suspensão, exclusão)
CREATE TABLE auditoria (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  usuario_id uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  acao       text NOT NULL,
  detalhes   jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip         inet,
  criado_em  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auditoria_usuario_idx ON auditoria (usuario_id, criado_em DESC);
CREATE INDEX auditoria_acao_idx    ON auditoria (acao, criado_em DESC);
CREATE TRIGGER auditoria_so_insere BEFORE UPDATE OR DELETE ON auditoria
  FOR EACH ROW EXECUTE FUNCTION bloquear_alteracao();

-- LGPD: aceite de termos/privacidade e, se a escola exigir, do responsável
CREATE TABLE consentimentos (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  usuario_id        uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  documento         text NOT NULL CHECK (documento IN ('termos', 'privacidade', 'responsavel')),
  versao            text NOT NULL,
  aceito_em         timestamptz NOT NULL DEFAULT now(),
  ip                inet,
  responsavel_nome  text,
  responsavel_email text
);
CREATE INDEX consentimentos_usuario_idx ON consentimentos (usuario_id, documento);

-- ───────────────────────────────────────────────────────────────────────────
-- 3. ARQUIVOS (fora do banco; aqui só metadados)
-- ───────────────────────────────────────────────────────────────────────────
CREATE TABLE arquivos (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dono_id       uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  nome_original text CHECK (char_length(nome_original) <= 255),
  mime          text NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4',
                                              'application/pdf',
                                              'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
  tamanho       integer NOT NULL CHECK (tamanho > 0 AND tamanho <= 26214400),   -- até 25 MB
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  caminho       text NOT NULL UNIQUE,                                           -- chave no disco/S3 (UUID, nunca o nome enviado)
  criado_em     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX arquivos_dono_idx ON arquivos (dono_id);

ALTER TABLE usuarios
  ADD CONSTRAINT usuarios_foto_fk FOREIGN KEY (foto_id) REFERENCES arquivos(id) ON DELETE SET NULL;

-- ───────────────────────────────────────────────────────────────────────────
-- 4. PERFIL E MATÉRIAS
-- ───────────────────────────────────────────────────────────────────────────
CREATE TABLE materias (
  id   serial PRIMARY KEY,
  nome text NOT NULL UNIQUE,
  area text CHECK (area IN ('exatas', 'humanas', 'biologicas', 'linguagens', 'tecnologia'))
);

-- Substitui posso_ensinar / ensinar / quer_aprender / melhorar
CREATE TABLE usuario_materias (
  usuario_id uuid    NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  materia_id integer NOT NULL REFERENCES materias(id) ON DELETE CASCADE,
  uso        tipo_materia_uso NOT NULL,
  PRIMARY KEY (usuario_id, materia_id, uso)
);
CREATE INDEX usuario_materias_busca_idx ON usuario_materias (materia_id, uso);

CREATE TABLE medalhas (
  id        text PRIMARY KEY,
  nome      text NOT NULL,
  descricao text,
  icone     text
);
CREATE TABLE usuario_medalhas (
  usuario_id     uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  medalha_id     text NOT NULL REFERENCES medalhas(id) ON DELETE CASCADE,
  conquistada_em timestamptz NOT NULL DEFAULT now(),
  visivel        boolean NOT NULL DEFAULT false,      -- antes: medalhas_visiveis
  PRIMARY KEY (usuario_id, medalha_id)
);

-- ───────────────────────────────────────────────────────────────────────────
-- 5. GAMIFICAÇÃO E LOJA
-- ───────────────────────────────────────────────────────────────────────────
CREATE TABLE cosmeticos (
  id            text PRIMARY KEY,
  nome          text NOT NULL,
  categoria     categoria_cosmetico NOT NULL,
  ancora        ancora_cosmetico NOT NULL,           -- slot no avatar: 1 item por âncora
  preco         integer NOT NULL CHECK (preco >= 0),
  prestigio     boolean NOT NULL DEFAULT false,
  animal_minimo animal,
  cor           text,
  ativo         boolean NOT NULL DEFAULT true,
  UNIQUE (id, ancora)                                 -- alvo da FK composta de usuario_equipados
);

CREATE TABLE usuario_itens (
  usuario_id   uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  cosmetico_id text NOT NULL REFERENCES cosmeticos(id) ON DELETE CASCADE,
  adquirido_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (usuario_id, cosmetico_id)
);

-- Um item por âncora; o banco garante que o item é dessa âncora E que a pessoa o comprou.
CREATE TABLE usuario_equipados (
  usuario_id   uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  ancora       ancora_cosmetico NOT NULL,
  cosmetico_id text NOT NULL,
  PRIMARY KEY (usuario_id, ancora),
  FOREIGN KEY (cosmetico_id, ancora) REFERENCES cosmeticos(id, ancora) ON DELETE CASCADE,
  FOREIGN KEY (usuario_id, cosmetico_id) REFERENCES usuario_itens(usuario_id, cosmetico_id) ON DELETE CASCADE
);

-- Ledger: toda mudança de XP/Sementes vira uma linha. Só inserção.
CREATE TABLE movimentos_xp (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  usuario_id    uuid NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
  origem        origem_movimento NOT NULL,
  xp_delta      integer NOT NULL DEFAULT 0,
  moedas_delta  integer NOT NULL DEFAULT 0,
  referencia_id uuid,                                 -- elo, compra, etc.
  detalhe       text,
  criado_em     timestamptz NOT NULL DEFAULT now(),
  CHECK (xp_delta <> 0 OR moedas_delta <> 0)
);
CREATE INDEX movimentos_xp_usuario_idx ON movimentos_xp (usuario_id, criado_em DESC);
CREATE TRIGGER movimentos_xp_so_insere BEFORE UPDATE OR DELETE ON movimentos_xp
  FOR EACH ROW EXECUTE FUNCTION bloquear_alteracao();

-- Único jeito de mudar XP/Sementes: atualiza o saldo e grava o ledger na mesma
-- transação. XP nunca fica negativo (decaimento para no zero); Sementes sem
-- saldo dão erro (compra recusada pelo CHECK).
CREATE FUNCTION registrar_movimento(
  p_usuario uuid, p_origem origem_movimento, p_xp integer, p_moedas integer,
  p_referencia uuid DEFAULT NULL, p_detalhe text DEFAULT NULL
) RETURNS TABLE (xp_total integer, moedas_saldo integer, xp_aplicado integer)
LANGUAGE plpgsql AS $$
DECLARE
  v_xp_antes integer;
  v_xp_aplicado integer;
BEGIN
  SELECT u.xp_total INTO v_xp_antes FROM usuarios u WHERE u.id = p_usuario FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Usuário % não existe', p_usuario; END IF;
  v_xp_aplicado := GREATEST(-v_xp_antes, p_xp);

  UPDATE usuarios u
     SET xp_total = u.xp_total + v_xp_aplicado,
         moedas_saldo = u.moedas_saldo + p_moedas
   WHERE u.id = p_usuario;

  IF v_xp_aplicado <> 0 OR p_moedas <> 0 THEN
    INSERT INTO movimentos_xp (usuario_id, origem, xp_delta, moedas_delta, referencia_id, detalhe)
    VALUES (p_usuario, p_origem, v_xp_aplicado, p_moedas, p_referencia, p_detalhe);
  END IF;

  RETURN QUERY SELECT u.xp_total, u.moedas_saldo, v_xp_aplicado FROM usuarios u WHERE u.id = p_usuario;
END $$;

-- ───────────────────────────────────────────────────────────────────────────
-- 6. AGENDA, POSTS E NOTIFICAÇÕES
-- ───────────────────────────────────────────────────────────────────────────
-- Unifica as subcoleções provas / feriados / avisos / eventos
CREATE TABLE eventos_admin (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo       tipo_evento NOT NULL,
  titulo     text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 1 AND 120),
  descricao  text CHECK (char_length(descricao) <= 2000),
  data       date NOT NULL,
  series     text[] NOT NULL DEFAULT '{}' CHECK (series <@ ARRAY['1º', '2º', '3º']::text[]),
  criado_por uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  criado_em  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX eventos_admin_data_idx   ON eventos_admin (data);
CREATE INDEX eventos_admin_series_idx ON eventos_admin USING gin (series);

-- Lembretes pessoais
CREATE TABLE lembretes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  data       date NOT NULL,
  titulo     text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 1 AND 120),
  descricao  text CHECK (char_length(descricao) <= 2000),
  criado_em  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lembretes_usuario_data_idx ON lembretes (usuario_id, data);

-- Mural da Home
CREATE TABLE posts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  categoria     categoria_post NOT NULL,
  titulo        text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 1 AND 160),
  subtitulo     text CHECK (char_length(subtitulo) <= 300),
  corpo         text NOT NULL DEFAULT '',
  tags          text[] NOT NULL DEFAULT '{}',
  capa_id       uuid REFERENCES arquivos(id) ON DELETE SET NULL,
  autor_id      uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  oculto        boolean NOT NULL DEFAULT false,     -- "Ocultar" do modo editor: some do mural, continua guardado
  publicado_em  timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER posts_atualizado BEFORE UPDATE ON posts
  FOR EACH ROW EXECUTE FUNCTION tocar_atualizado_em();
CREATE INDEX posts_mural_idx ON posts (publicado_em DESC) WHERE NOT oculto;

CREATE TABLE post_anexos (
  post_id    uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  arquivo_id uuid NOT NULL REFERENCES arquivos(id) ON DELETE CASCADE,
  ordem      smallint NOT NULL DEFAULT 0,
  PRIMARY KEY (post_id, arquivo_id)
);

-- Quem leu (substitui leitores[] + visualizacoes sem duplicar contagem)
CREATE TABLE post_visualizacoes (
  post_id    uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  visto_em   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, usuario_id)
);

-- Notificações da agenda já descartadas (antes só no aparelho)
CREATE TABLE notificacoes_vistas (
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  chave      text NOT NULL,
  visto_em   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (usuario_id, chave)
);

-- ───────────────────────────────────────────────────────────────────────────
-- 7. RESUMOS
-- ───────────────────────────────────────────────────────────────────────────
CREATE TABLE resumos (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  autor_id      uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  materia_id    integer REFERENCES materias(id) ON DELETE SET NULL,
  ano           smallint CHECK (ano BETWEEN 1 AND 3),
  titulo        text NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 1 AND 160),
  corpo         text NOT NULL DEFAULT '' CHECK (char_length(corpo) <= 20000),
  arquivo_id    uuid REFERENCES arquivos(id) ON DELETE SET NULL,
  privado       boolean NOT NULL DEFAULT false,
  criado_em     timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER resumos_atualizado BEFORE UPDATE ON resumos
  FOR EACH ROW EXECUTE FUNCTION tocar_atualizado_em();
CREATE INDEX resumos_feed_idx  ON resumos (criado_em DESC) WHERE NOT privado;
CREATE INDEX resumos_autor_idx ON resumos (autor_id, criado_em DESC);

CREATE TABLE resumo_avaliacoes (
  resumo_id  uuid NOT NULL REFERENCES resumos(id) ON DELETE CASCADE,
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  nota       smallint NOT NULL CHECK (nota BETWEEN 1 AND 5),
  criado_em  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (resumo_id, usuario_id)
);

-- Curtir / "não curti" (uma reação por pessoa)
CREATE TABLE resumo_reacoes (
  resumo_id  uuid NOT NULL REFERENCES resumos(id) ON DELETE CASCADE,
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  tipo       tipo_reacao NOT NULL,
  criado_em  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (resumo_id, usuario_id)
);

CREATE TABLE resumo_comentarios (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resumo_id  uuid NOT NULL REFERENCES resumos(id) ON DELETE CASCADE,
  autor_id   uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  texto      text NOT NULL CHECK (char_length(btrim(texto)) BETWEEN 1 AND 1000),
  editado_em timestamptz,
  criado_em  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX resumo_comentarios_resumo_idx ON resumo_comentarios (resumo_id, criado_em);

-- O autor não avalia nem reage ao próprio resumo
CREATE FUNCTION impedir_autoavaliacao() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM resumos r WHERE r.id = NEW.resumo_id AND r.autor_id = NEW.usuario_id) THEN
    RAISE EXCEPTION 'O autor não pode avaliar o próprio resumo';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER resumo_avaliacoes_autor BEFORE INSERT OR UPDATE ON resumo_avaliacoes
  FOR EACH ROW EXECUTE FUNCTION impedir_autoavaliacao();
CREATE TRIGGER resumo_reacoes_autor BEFORE INSERT OR UPDATE ON resumo_reacoes
  FOR EACH ROW EXECUTE FUNCTION impedir_autoavaliacao();

-- Contadores calculados (em vez de guardar mapas/contagens no documento)
CREATE VIEW resumos_estatisticas AS
SELECT r.id AS resumo_id,
       (SELECT round(avg(a.nota)::numeric, 2) FROM resumo_avaliacoes a WHERE a.resumo_id = r.id) AS avaliacao_media,
       (SELECT count(*) FROM resumo_avaliacoes a WHERE a.resumo_id = r.id)                        AS avaliacao_contagem,
       (SELECT count(*) FROM resumo_reacoes x WHERE x.resumo_id = r.id AND x.tipo = 'curtir')     AS curtidas,
       (SELECT count(*) FROM resumo_reacoes x WHERE x.resumo_id = r.id AND x.tipo = 'descurtir')  AS descurtidas,
       (SELECT count(*) FROM resumo_comentarios c WHERE c.resumo_id = r.id)                       AS comentarios
FROM resumos r;

-- ───────────────────────────────────────────────────────────────────────────
-- 8. CONVERSAS (1:1 e grupos) E MENSAGENS
-- ───────────────────────────────────────────────────────────────────────────
-- Uma conversa direta por par de pessoas (par_a < par_b), reaproveitada em
-- novos elos entre as mesmas pessoas. Grupos não têm par.
CREATE TABLE conversas (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo               tipo_conversa NOT NULL,
  par_a              uuid REFERENCES usuarios(id) ON DELETE CASCADE,
  par_b              uuid REFERENCES usuarios(id) ON DELETE CASCADE,
  nome               text CHECK (char_length(nome) <= 40),
  descricao          text CHECK (char_length(descricao) <= 300),
  foto_id            uuid REFERENCES arquivos(id) ON DELETE SET NULL,
  materia_id         integer REFERENCES materias(id) ON DELETE SET NULL,
  criado_por         uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  ultima_mensagem_em timestamptz,
  criado_em          timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (tipo = 'direta' AND par_a IS NOT NULL AND par_b IS NOT NULL AND par_a < par_b AND nome IS NULL)
    OR (tipo = 'grupo' AND par_a IS NULL AND par_b IS NULL AND nome IS NOT NULL)
  )
);
CREATE UNIQUE INDEX conversas_direta_par_uq ON conversas (par_a, par_b) WHERE tipo = 'direta';

-- Estado de cada participante: leitura, "apagar conversa", "limpar conversa",
-- silenciar e papel (admin do grupo). Substitui leitura/ocultaEm/limpaEm/
-- silenciados/admins e o mapa dadosMembros.
CREATE TABLE conversa_membros (
  conversa_id uuid NOT NULL REFERENCES conversas(id) ON DELETE CASCADE,
  usuario_id  uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  papel       papel_membro NOT NULL DEFAULT 'membro',
  entrou_em   timestamptz NOT NULL DEFAULT now(),
  lida_ate    timestamptz,             -- ✓✓ azul e bolinha de não lida
  oculta_em   timestamptz,             -- "apagar conversa" só pra mim
  limpa_em    timestamptz,             -- "limpar conversa" só pra mim
  silenciada  boolean NOT NULL DEFAULT false,
  PRIMARY KEY (conversa_id, usuario_id)
);
CREATE INDEX conversa_membros_usuario_idx ON conversa_membros (usuario_id);

CREATE TABLE conversa_banidos (
  conversa_id uuid NOT NULL REFERENCES conversas(id) ON DELETE CASCADE,
  usuario_id  uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  banido_por  uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  banido_em   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversa_id, usuario_id)
);

CREATE TABLE convites_grupo (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversa_id   uuid NOT NULL REFERENCES conversas(id) ON DELETE CASCADE,
  de_id         uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  para_id       uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  status        status_convite NOT NULL DEFAULT 'pendente',
  criado_em     timestamptz NOT NULL DEFAULT now(),
  respondido_em timestamptz,
  CHECK (de_id <> para_id)
);
CREATE UNIQUE INDEX convites_grupo_pendente_uq ON convites_grupo (conversa_id, para_id) WHERE status = 'pendente';

CREATE TABLE mensagens (
  id                     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversa_id            uuid NOT NULL REFERENCES conversas(id) ON DELETE CASCADE,
  remetente_id           uuid REFERENCES usuarios(id) ON DELETE SET NULL,   -- nulo = mensagem do sistema
  tipo                   tipo_mensagem NOT NULL DEFAULT 'texto',
  conteudo               text CHECK (char_length(conteudo) <= 4000),
  arquivo_id             uuid REFERENCES arquivos(id) ON DELETE SET NULL,
  citacao_id             bigint REFERENCES mensagens(id) ON DELETE SET NULL, -- "responder"
  encaminhada            boolean NOT NULL DEFAULT false,
  editada_em             timestamptz,
  apagada_para_todos_em  timestamptz,
  criada_em              timestamptz NOT NULL DEFAULT now(),
  CHECK (
    apagada_para_todos_em IS NOT NULL
    OR (tipo = 'texto' AND conteudo IS NOT NULL)
    OR (tipo IN ('imagem', 'video', 'documento') AND arquivo_id IS NOT NULL)
    OR (tipo = 'sistema' AND remetente_id IS NULL)
  )
);
CREATE INDEX mensagens_conversa_idx ON mensagens (conversa_id, criada_em);

-- "Apagar pra mim" de uma mensagem específica
CREATE TABLE mensagens_ocultas (
  mensagem_id bigint NOT NULL REFERENCES mensagens(id) ON DELETE CASCADE,
  usuario_id  uuid   NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  PRIMARY KEY (mensagem_id, usuario_id)
);

CREATE TABLE mensagens_favoritas (
  usuario_id  uuid   NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  mensagem_id bigint NOT NULL REFERENCES mensagens(id) ON DELETE CASCADE,
  criada_em   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (usuario_id, mensagem_id)
);

-- Mantém a ordem da lista de conversas sem guardar o texto da última mensagem
CREATE FUNCTION marcar_ultima_mensagem() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE conversas SET ultima_mensagem_em = NEW.criada_em WHERE id = NEW.conversa_id;
  RETURN NEW;
END $$;
CREATE TRIGGER mensagens_ultima AFTER INSERT ON mensagens
  FOR EACH ROW EXECUTE FUNCTION marcar_ultima_mensagem();

-- Denúncia guarda uma cópia do texto: o admin analisa SEM ler a conversa.
CREATE TABLE denuncias (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mensagem_id       bigint REFERENCES mensagens(id) ON DELETE SET NULL,
  conversa_id       uuid REFERENCES conversas(id) ON DELETE SET NULL,
  denunciante_id    uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  autor_id          uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  motivo            text NOT NULL CHECK (char_length(motivo) BETWEEN 1 AND 300),
  conteudo_copia    text CHECK (char_length(conteudo_copia) <= 4000),
  status            status_denuncia NOT NULL DEFAULT 'pendente',
  analisada_por     uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  analisada_em      timestamptz,
  criado_em         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (mensagem_id, denunciante_id)
);
CREATE INDEX denuncias_status_idx ON denuncias (status, criado_em);

-- ───────────────────────────────────────────────────────────────────────────
-- 9. ELOS (match)
-- ───────────────────────────────────────────────────────────────────────────
CREATE TABLE match_solicitacoes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  de_id         uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  para_id       uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  materia_id    integer REFERENCES materias(id) ON DELETE SET NULL,
  status        status_solicitacao NOT NULL DEFAULT 'pendente',
  criada_em     timestamptz NOT NULL DEFAULT now(),
  respondida_em timestamptz,
  CHECK (de_id <> para_id)
);
-- No máximo UMA pendente entre o mesmo par, em qualquer direção
CREATE UNIQUE INDEX match_solicitacoes_pendente_uq
  ON match_solicitacoes (LEAST(de_id, para_id), GREATEST(de_id, para_id)) WHERE status = 'pendente';
CREATE INDEX match_solicitacoes_para_idx ON match_solicitacoes (para_id, status);

-- O aluno é quem pediu ajuda (de_id da solicitação aceita) e é quem avalia ao finalizar.
CREATE TABLE elos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_a      uuid NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
  usuario_b      uuid NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
  aluno_id       uuid NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
  solicitacao_id uuid REFERENCES match_solicitacoes(id) ON DELETE SET NULL,
  materia_id     integer REFERENCES materias(id) ON DELETE SET NULL,
  conversa_id    uuid REFERENCES conversas(id) ON DELETE SET NULL,
  criado_em      timestamptz NOT NULL DEFAULT now(),
  finalizado_em  timestamptz,
  CHECK (usuario_a < usuario_b),
  CHECK (aluno_id IN (usuario_a, usuario_b))
);
-- Um elo ATIVO por par; depois de finalizado, o par pode criar outro ciclo.
CREATE UNIQUE INDEX elos_ativo_par_uq ON elos (usuario_a, usuario_b) WHERE finalizado_em IS NULL;
CREATE INDEX elos_usuario_b_idx ON elos (usuario_b);

-- Avaliação do professor ao finalizar (uma por elo). Mesma regra do app:
-- dúvida resolvida → 4 ou 5 estrelas; não resolvida → 0 a 3.
CREATE TABLE avaliacoes_professor (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  elo_id             uuid NOT NULL UNIQUE REFERENCES elos(id) ON DELETE RESTRICT,
  aluno_id           uuid NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
  professor_id       uuid NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
  estrelas           smallint NOT NULL CHECK (estrelas BETWEEN 0 AND 5),
  entendeu           boolean NOT NULL,
  comentario_privado text CHECK (char_length(comentario_privado) <= 1000),
  criado_em          timestamptz NOT NULL DEFAULT now(),
  CHECK (aluno_id <> professor_id),
  CHECK ((entendeu AND estrelas BETWEEN 4 AND 5) OR (NOT entendeu AND estrelas BETWEEN 0 AND 3))
);
CREATE INDEX avaliacoes_professor_idx ON avaliacoes_professor (professor_id, criado_em DESC);

-- ───────────────────────────────────────────────────────────────────────────
-- 10. VISÕES DE APOIO
-- ───────────────────────────────────────────────────────────────────────────
-- Turma no formato antigo do app ("1 - Regular - A")
CREATE VIEW usuarios_turma AS
SELECT id, concat_ws(' - ', serie, curso, sala) AS turma FROM usuarios;


-- Sem citext: e-mail sempre em minúsculas; matéria e e-mail do responsável sem diferenciar maiúsculas
ALTER TABLE usuarios ADD CONSTRAINT usuarios_email_minusculo CHECK (email = lower(email));
CREATE UNIQUE INDEX materias_nome_sem_caixa ON materias (lower(nome));
INSERT INTO schema_migracoes (nome, sha256) VALUES ('001_base.sql', 'ef7cb5157e91085d4b8bef86ee115d30333215c9502de19d0afb7328b813c4c1');

-- ─────────────── 002_seguranca.sql ───────────────
-- ═══════════════════════════════════════════════════════════════════════════
-- Simbio · 002_seguranca.sql
-- Papéis do banco, permissões e Row Level Security (segunda barreira: mesmo que
-- uma rota da API esqueça uma checagem, o banco não entrega dado de outra pessoa).
--
-- Como a API usa:  em cada requisição autenticada, dentro da transação,
--   SELECT set_config('app.usuario_id', '<uuid do usuário logado>', true);
-- Tarefas do servidor (cron de lembretes, decaimento, faxina) usam:
--   SELECT set_config('app.sistema', 'on', true);
-- Sem nenhum dos dois, as tabelas protegidas não devolvem nenhuma linha.
-- As senhas dos papéis NÃO ficam aqui: são definidas por scripts/definir-senhas.js.
-- ═══════════════════════════════════════════════════════════════════════════

-- ───────────────────────────────────────────────────────────────────────────
-- 1. PAPÉIS (criados sem login; o login é ligado pelo script de senhas)
-- ───────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'simbio_app') THEN
    CREATE ROLE simbio_app NOLOGIN;          -- a API: lê e escreve, sujeita a RLS
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'simbio_leitura') THEN
    CREATE ROLE simbio_leitura NOLOGIN;      -- relatórios: só leitura, sem dados sensíveis
  END IF;
END $$;
-- O papel de migração é o DONO do banco (no Neon: neondb_owner). Como dono das
-- tabelas ele não passa pelo RLS, e é o único que cria/altera estrutura.

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO simbio_app, simbio_leitura;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. FUNÇÕES DE CONTEXTO (quem está logado)
-- ───────────────────────────────────────────────────────────────────────────
CREATE FUNCTION app_usuario_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.usuario_id', true), '')::uuid
$$;

CREATE FUNCTION app_sistema() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.sistema', true), '') = 'on'
$$;

-- As três abaixo são SECURITY DEFINER (rodam como o dono, sem RLS) para poderem
-- consultar membros/usuários de dentro de uma política sem recursão.
CREATE FUNCTION eh_membro(p_conversa uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM conversa_membros m
                 WHERE m.conversa_id = p_conversa AND m.usuario_id = app_usuario_id())
$$;

CREATE FUNCTION eh_admin_conversa(p_conversa uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM conversa_membros m
                 WHERE m.conversa_id = p_conversa AND m.usuario_id = app_usuario_id() AND m.papel = 'admin')
$$;

CREATE FUNCTION eh_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM usuarios u
                 WHERE u.id = app_usuario_id() AND u.tipo = 'Administrador' AND u.status = 'ativo')
$$;

-- "Limpar/apagar conversa": quando TODOS os participantes já esconderam o
-- histórico, apaga de vez as mensagens até o menor corte. Roda como dono porque
-- apaga mensagens de outras pessoas, mas só para quem é membro da conversa.
CREATE FUNCTION faxinar_conversa(p_conversa uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_limite timestamptz;
  v_apagadas integer;
BEGIN
  IF NOT (eh_membro(p_conversa) OR app_sistema()) THEN
    RAISE EXCEPTION 'Sem permissão para esta conversa';
  END IF;
  SELECT CASE WHEN bool_and(GREATEST(oculta_em, limpa_em) IS NOT NULL)
              THEN min(GREATEST(oculta_em, limpa_em)) END
    INTO v_limite
    FROM conversa_membros WHERE conversa_id = p_conversa;
  IF v_limite IS NULL THEN RETURN 0; END IF;
  DELETE FROM mensagens WHERE conversa_id = p_conversa AND criada_em <= v_limite;
  GET DIAGNOSTICS v_apagadas = ROW_COUNT;
  RETURN v_apagadas;
END $$;

-- ───────────────────────────────────────────────────────────────────────────
-- 3. ROW LEVEL SECURITY
-- ───────────────────────────────────────────────────────────────────────────
-- Conversas: só quem participa (ou quem acabou de criar, antes de entrar como membro)
ALTER TABLE conversas ENABLE ROW LEVEL SECURITY;
CREATE POLICY conversas_ver ON conversas FOR SELECT
  USING (app_sistema() OR eh_membro(id) OR criado_por = app_usuario_id()
         OR app_usuario_id() IN (par_a, par_b));
CREATE POLICY conversas_criar ON conversas FOR INSERT
  WITH CHECK (app_sistema() OR criado_por = app_usuario_id());
CREATE POLICY conversas_editar ON conversas FOR UPDATE
  USING (app_sistema() OR eh_admin_conversa(id) OR (tipo = 'direta' AND eh_membro(id)));
CREATE POLICY conversas_apagar ON conversas FOR DELETE
  USING (app_sistema() OR eh_admin_conversa(id));

ALTER TABLE conversa_membros ENABLE ROW LEVEL SECURITY;
CREATE POLICY membros_ver ON conversa_membros FOR SELECT
  USING (app_sistema() OR eh_membro(conversa_id));
CREATE POLICY membros_entrar ON conversa_membros FOR INSERT
  WITH CHECK (app_sistema() OR usuario_id = app_usuario_id() OR eh_admin_conversa(conversa_id)
              OR EXISTS (SELECT 1 FROM conversas c WHERE c.id = conversa_id AND c.criado_por = app_usuario_id()));
CREATE POLICY membros_editar ON conversa_membros FOR UPDATE
  USING (app_sistema() OR usuario_id = app_usuario_id() OR eh_admin_conversa(conversa_id));
CREATE POLICY membros_sair ON conversa_membros FOR DELETE
  USING (app_sistema() OR usuario_id = app_usuario_id() OR eh_admin_conversa(conversa_id));

ALTER TABLE conversa_banidos ENABLE ROW LEVEL SECURITY;
CREATE POLICY banidos_ver ON conversa_banidos FOR SELECT
  USING (app_sistema() OR eh_membro(conversa_id));
CREATE POLICY banidos_gerir ON conversa_banidos FOR ALL
  USING (app_sistema() OR eh_admin_conversa(conversa_id))
  WITH CHECK (app_sistema() OR eh_admin_conversa(conversa_id));

-- Mensagens: ler só nas suas conversas; escrever só em seu nome.
-- Não existe política para administrador do app ler mensagens (promessa da Central de Ajuda).
ALTER TABLE mensagens ENABLE ROW LEVEL SECURITY;
CREATE POLICY mensagens_ver ON mensagens FOR SELECT
  USING (app_sistema() OR eh_membro(conversa_id));
CREATE POLICY mensagens_enviar ON mensagens FOR INSERT
  WITH CHECK (app_sistema() OR (remetente_id = app_usuario_id() AND eh_membro(conversa_id)));
CREATE POLICY mensagens_editar ON mensagens FOR UPDATE
  USING (app_sistema() OR remetente_id = app_usuario_id() OR eh_admin_conversa(conversa_id));
CREATE POLICY mensagens_apagar ON mensagens FOR DELETE
  USING (app_sistema() OR remetente_id = app_usuario_id() OR eh_admin_conversa(conversa_id));

ALTER TABLE mensagens_ocultas ENABLE ROW LEVEL SECURITY;
CREATE POLICY ocultas_proprias ON mensagens_ocultas FOR ALL
  USING (app_sistema() OR usuario_id = app_usuario_id())
  WITH CHECK (app_sistema() OR usuario_id = app_usuario_id());

ALTER TABLE mensagens_favoritas ENABLE ROW LEVEL SECURITY;
CREATE POLICY favoritas_proprias ON mensagens_favoritas FOR ALL
  USING (app_sistema() OR usuario_id = app_usuario_id())
  WITH CHECK (app_sistema() OR usuario_id = app_usuario_id());

-- Elos e avaliações: só os dois participantes
ALTER TABLE elos ENABLE ROW LEVEL SECURITY;
CREATE POLICY elos_participantes ON elos FOR ALL
  USING (app_sistema() OR app_usuario_id() IN (usuario_a, usuario_b))
  WITH CHECK (app_sistema() OR app_usuario_id() IN (usuario_a, usuario_b));

ALTER TABLE avaliacoes_professor ENABLE ROW LEVEL SECURITY;
CREATE POLICY avaliacoes_ver ON avaliacoes_professor FOR SELECT
  USING (app_sistema() OR app_usuario_id() IN (aluno_id, professor_id));
CREATE POLICY avaliacoes_criar ON avaliacoes_professor FOR INSERT
  WITH CHECK (app_sistema() OR aluno_id = app_usuario_id());

-- Lembretes pessoais: só o dono
ALTER TABLE lembretes ENABLE ROW LEVEL SECURITY;
CREATE POLICY lembretes_dono ON lembretes FOR ALL
  USING (app_sistema() OR usuario_id = app_usuario_id())
  WITH CHECK (app_sistema() OR usuario_id = app_usuario_id());

-- Resumos: privado só para o autor; editar só o autor; administrador pode moderar (apagar)
ALTER TABLE resumos ENABLE ROW LEVEL SECURITY;
CREATE POLICY resumos_ver ON resumos FOR SELECT
  USING (app_sistema() OR NOT privado OR autor_id = app_usuario_id());
CREATE POLICY resumos_criar ON resumos FOR INSERT
  WITH CHECK (app_sistema() OR autor_id = app_usuario_id());
CREATE POLICY resumos_editar ON resumos FOR UPDATE
  USING (app_sistema() OR autor_id = app_usuario_id());
CREATE POLICY resumos_apagar ON resumos FOR DELETE
  USING (app_sistema() OR autor_id = app_usuario_id() OR eh_admin());

-- ───────────────────────────────────────────────────────────────────────────
-- 4. PERMISSÕES
-- ───────────────────────────────────────────────────────────────────────────
-- API
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO simbio_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO simbio_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO simbio_app;
-- Histórico é só inserção (o gatilho também bloqueia, isto é a segunda trava)
REVOKE UPDATE, DELETE ON movimentos_xp, auditoria, consentimentos FROM simbio_app;
-- Saldo de XP/Sementes só muda via registrar_movimento(); a API não edita direto.
-- (Revogar só a coluna não basta quando a tabela inteira tem UPDATE: por isso a
-- lista explícita do que a API PODE alterar.)
REVOKE UPDATE ON usuarios FROM simbio_app;
GRANT UPDATE (email, email_verificado_em, senha_hash, nome_completo, ra, serie, curso, sala,
              tipo, papel_comunidade, status, bio, foto_id, streak_dias, ultimo_checkin_dia,
              matches_bonificados_hoje, ultimo_reset_diario, ultimo_acesso, ultimo_decaimento_check,
              avaliacao_media, avaliacao_contagem, visibilidade, mostrar_status_online,
              visivel_match, online, ultimo_ping, excluido_em, atualizado_em)
  ON usuarios TO simbio_app;
-- registrar_movimento precisa alterar o saldo: roda como dono
ALTER FUNCTION registrar_movimento(uuid, origem_movimento, integer, integer, uuid, text)
  SECURITY DEFINER SET search_path = public, pg_temp;

-- Relatórios: tudo menos credenciais, mensagens e dados de contato
GRANT SELECT ON ALL TABLES IN SCHEMA public TO simbio_leitura;
REVOKE SELECT ON sessoes, tokens_verificacao, dispositivos_push, consentimentos,
                 mensagens, mensagens_ocultas, mensagens_favoritas, denuncias
  FROM simbio_leitura;
REVOKE SELECT ON usuarios FROM simbio_leitura;
GRANT SELECT (id, nome_completo, ra, serie, curso, sala, tipo, papel_comunidade, status,
              xp_total, moedas_saldo, streak_dias, avaliacao_media, avaliacao_contagem,
              visibilidade, criado_em, excluido_em)
  ON usuarios TO simbio_leitura;

-- Tabelas criadas por migrações futuras já nascem com as permissões da API
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO simbio_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO simbio_app;

INSERT INTO schema_migracoes (nome, sha256) VALUES ('002_seguranca.sql', '257a62b8a90f0e30512db75385aac31ae5937015bfafeab7033f14b65330f585');

-- ─────────────── 003_catalogos.sql ───────────────
-- ═══════════════════════════════════════════════════════════════════════════
-- Simbio · 003_catalogos.sql
-- Catálogos fixos, copiados do app atual:
--   matérias  → MATERIA_AREA de src/screens/Perfil.tsx
--   cosméticos → COSMETICOS de src/constants/cosmeticos.ts
-- Imagens e ajustes de posição dos cosméticos continuam no app (são visuais).
-- ═══════════════════════════════════════════════════════════════════════════

INSERT INTO materias (nome, area) VALUES
  ('Matemática', 'exatas'), ('Física', 'exatas'), ('Química', 'exatas'),
  ('Cálculo', 'exatas'), ('Estatística', 'exatas'),
  ('História', 'humanas'), ('Geografia', 'humanas'), ('Filosofia', 'humanas'),
  ('Sociologia', 'humanas'), ('Atualidades', 'humanas'),
  ('Biologia', 'biologicas'), ('Ciências', 'biologicas'),
  ('Anatomia', 'biologicas'), ('Ecologia', 'biologicas'),
  ('Português', 'linguagens'), ('Literatura', 'linguagens'), ('Redação', 'linguagens'),
  ('Inglês', 'linguagens'), ('Espanhol', 'linguagens'),
  ('Gramática', 'linguagens'), ('Artes', 'linguagens'),
  ('Programação', 'tecnologia'), ('Lógica', 'tecnologia'), ('Robótica', 'tecnologia'),
  ('Banco de Dados', 'tecnologia'), ('Web', 'tecnologia'), ('Python', 'tecnologia')
ON CONFLICT (nome) DO NOTHING;

INSERT INTO cosmeticos (id, nome, categoria, ancora, preco, prestigio, animal_minimo, cor) VALUES
  ('chapeu_bone',    'Boné',              'chapeu',    'cabeca',  15,  false, NULL,       NULL),
  ('chapeu_cartola', 'Cartola',           'chapeu',    'cabeca',  30,  false, NULL,       NULL),
  ('chapeu_capelo',  'Capelo',            'chapeu',    'cabeca',  40,  false, NULL,       NULL),
  ('chapeu_coroa',   'Coroa Real',        'chapeu',    'cabeca',  80,  true,  'tubarao',  NULL),
  ('acs_oculos',     'Óculos Escuros',    'acessorio', 'olhos',   20,  false, NULL,       NULL),
  ('acs_monoculo',   'Monóculo de Sábio', 'acessorio', 'olhos',   60,  true,  'leopardo', NULL),
  ('acs_laco',       'Laço',              'acessorio', 'pescoco', 15,  false, NULL,       NULL),
  ('acs_colar',      'Colar',             'acessorio', 'pescoco', 25,  false, NULL,       NULL),
  ('mol_prata',      'Moldura Prata',     'moldura',   'moldura', 20,  false, NULL,       '#C0C0C0'),
  ('mol_ouro',       'Moldura Ouro',      'moldura',   'moldura', 50,  false, NULL,       '#FFD700'),
  ('mol_diamante',   'Moldura Diamante',  'moldura',   'moldura', 100, true,  'gaviao',   '#4FC3F7')
ON CONFLICT (id) DO NOTHING;

INSERT INTO schema_migracoes (nome, sha256) VALUES ('003_catalogos.sql', 'ee4f55c0e0d6afc26a57789289b29900cac134faf95aa49edca3e4769da533c7');

-- ─────────────── 004_auditoria_exclusao.sql ───────────────
-- ═══════════════════════════════════════════════════════════════════════════
-- Simbio · 004_auditoria_exclusao.sql
-- Corrige: a auditoria é só-inserção, mas a chave dela para `usuarios` é
-- ON DELETE SET NULL, e SET NULL é um UPDATE, então o gatilho bloqueava a
-- exclusão de qualquer pessoa que tivesse registro na auditoria.
--
-- Agora o gatilho permite UM único tipo de mudança: zerar `usuario_id`, e só
-- isso (nenhuma outra coluna pode mudar). O histórico fica, sem dono.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION auditoria_protegida() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.usuario_id IS NOT NULL
     AND NEW.usuario_id IS NULL
     AND (to_jsonb(NEW) - 'usuario_id') = (to_jsonb(OLD) - 'usuario_id') THEN
    RETURN NEW;   -- é só a anonimização feita pela exclusão da pessoa
  END IF;
  RAISE EXCEPTION 'A tabela auditoria só aceita inserção';
END $$;

DROP TRIGGER auditoria_so_insere ON auditoria;
CREATE TRIGGER auditoria_so_insere BEFORE UPDATE OR DELETE ON auditoria
  FOR EACH ROW EXECUTE FUNCTION auditoria_protegida();

INSERT INTO schema_migracoes (nome, sha256) VALUES ('004_auditoria_exclusao.sql', 'faa748bf40a9b5573ff51233a7bd460427955190aa842ff1da274d5b3b5dc3e8');

COMMIT;

-- Conferência (deve listar as 4 migrações):
SELECT nome, aplicada_em FROM schema_migracoes ORDER BY nome;
