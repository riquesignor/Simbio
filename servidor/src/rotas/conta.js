import { Router } from 'express';
import { z } from 'zod';
import { exigirLogin } from '../auth.js';
import { verificarSenha } from '../seguranca.js';
import { validar, ErroHttp } from './comum.js';

// LGPD: a pessoa baixa e apaga os próprios dados.
//   GET    /eu/dados      tudo o que o Simbio guarda sobre mim (JSON)
//   DELETE /eu            { senha }  exclui a conta
//
// Excluir = ANONIMIZAR: nome, e-mail, RA, bio, foto, matérias, lembretes, aparelhos e sessões
// somem; o histórico que outras pessoas precisam (mensagens trocadas, avaliações, XP do
// ledger) fica, mas sem identificar quem era.

export function criarRotasConta({ db, cfg, armazenamento }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });

  r.get('/eu/dados', login, async (req, res) => {
    const eu = req.usuario.id;
    const dados = await db.transacao(async (c) => {
      const q = async (sql) => (await c.query(sql, [eu])).rows;
      return {
        conta: (await q(`SELECT id, email, nome_completo, ra, serie, curso, sala, tipo, papel_comunidade, status, bio,
                                xp_total, moedas_saldo, streak_dias, visibilidade, criado_em FROM usuarios WHERE id = $1`))[0],
        preferencias: (await q(`SELECT * FROM usuario_preferencias WHERE usuario_id = $1`))[0] ?? null,
        consentimentos: await q(`SELECT documento, versao, aceito_em FROM consentimentos WHERE usuario_id = $1`),
        materias: await q(`SELECT m.nome, um.uso FROM usuario_materias um JOIN materias m ON m.id = um.materia_id WHERE um.usuario_id = $1`),
        lembretes: await q(`SELECT data, titulo, descricao, criado_em FROM lembretes WHERE usuario_id = $1`),
        resumos: await q(`SELECT titulo, corpo, privado, criado_em FROM resumos WHERE autor_id = $1`),
        comentarios: await q(`SELECT texto, criado_em FROM resumo_comentarios WHERE autor_id = $1`),
        itens: await q(`SELECT cosmetico_id, adquirido_em FROM usuario_itens WHERE usuario_id = $1`),
        historicoXp: await q(`SELECT origem, xp_delta, moedas_delta, criado_em FROM movimentos_xp WHERE usuario_id = $1 ORDER BY criado_em`),
        avaliacoesFeitas: await q(`SELECT estrelas, entendeu, comentario_privado, criado_em FROM avaliacoes_professor WHERE aluno_id = $1`),
        mensagensEnviadas: await q(`SELECT conversa_id, tipo, conteudo, criada_em FROM mensagens WHERE remetente_id = $1 ORDER BY criada_em`),
        arquivos: await q(`SELECT id, nome_original, mime, tamanho, criado_em FROM arquivos WHERE dono_id = $1`),
      };
    }, { usuarioId: eu });
    res.set('Content-Disposition', 'attachment; filename="meus-dados-simbio.json"');
    res.json({ geradoEm: new Date().toISOString(), ...dados });
  });

  r.delete('/eu', login, async (req, res) => {
    const { senha } = validar(z.object({ senha: z.string().min(1).max(128) }), req.body);
    const eu = req.usuario.id;
    const atual = (await db.query(`SELECT senha_hash FROM usuarios WHERE id = $1`, [eu])).rows[0];
    if (!atual?.senha_hash || !(await verificarSenha(atual.senha_hash, senha))) {
      throw new ErroHttp(403, 'senha_incorreta', 'Senha incorreta.');
    }

    const arquivos = await db.transacao(async (c) => {
      const meus = (await c.query(`SELECT id, caminho FROM arquivos WHERE dono_id = $1`, [eu])).rows;
      await c.query(`UPDATE sessoes SET revogada_em = now() WHERE usuario_id = $1 AND revogada_em IS NULL`, [eu]);
      for (const sql of [
        `DELETE FROM dispositivos_push WHERE usuario_id = $1`,
        `DELETE FROM lembretes WHERE usuario_id = $1`,
        `DELETE FROM usuario_materias WHERE usuario_id = $1`,
        `DELETE FROM usuario_preferencias WHERE usuario_id = $1`,
        `DELETE FROM notificacoes_vistas WHERE usuario_id = $1`,
        `DELETE FROM mensagens_favoritas WHERE usuario_id = $1`,
        `DELETE FROM usuario_equipados WHERE usuario_id = $1`,
        `UPDATE match_solicitacoes SET status = 'cancelada' WHERE (de_id = $1 OR para_id = $1) AND status = 'pendente'`,
        `UPDATE convites_grupo SET status = 'cancelado' WHERE (de_id = $1 OR para_id = $1) AND status = 'pendente'`,
        // mensagens com foto/arquivo da pessoa viram "apagada" (o banco exige arquivo em mensagem de imagem)
        `UPDATE mensagens SET apagada_para_todos_em = now(), conteudo = NULL, arquivo_id = NULL
          WHERE arquivo_id IN (SELECT id FROM arquivos WHERE dono_id = $1)`,
        `DELETE FROM arquivos WHERE dono_id = $1`,      // demais referências viram NULL (foto, capa, anexo de resumo)
      ]) await c.query(sql, [eu]);
      await c.query(
        `UPDATE usuarios SET email = $2, nome_completo = 'Conta excluída', ra = NULL, bio = NULL, foto_id = NULL,
                senha_hash = NULL, status = 'excluido', excluido_em = now(), visibilidade = 'Privado',
                visivel_match = false, online = false, serie = NULL, curso = NULL, sala = NULL
          WHERE id = $1`, [eu, `excluido-${eu}@simbio.invalid`]);
      await c.query(`INSERT INTO auditoria (usuario_id, acao) VALUES ($1, 'conta_excluida')`, [eu]);
      return meus;
    }, { usuarioId: eu });

    // apaga os arquivos do armazenamento depois do banco confirmar
    for (const a of arquivos) await armazenamento.apagar(a.caminho).catch(() => {});
    res.status(204).end();
  });

  return r;
}
