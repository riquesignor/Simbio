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
