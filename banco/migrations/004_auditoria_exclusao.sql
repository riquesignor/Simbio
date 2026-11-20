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
