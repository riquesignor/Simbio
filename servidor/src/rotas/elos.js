import { Router } from 'express';
import { z } from 'zod';
import { exigirLogin } from '../auth.js';
import { REGRAS, movimentar, calcularNivel } from '../gamificacao/regras.js';
import { idsDeMaterias } from './perfil.js';
import { conversaDireta, mensagemSistema } from './conversas.js';
import { validar, idDaRota, naoEncontrado, proibido, invalido, conflito, uuid, HOJE_SQL } from './comum.js';

// Elos (match).
//   GET  /elos/descobrir?materias=Física,Química   quem ensina o que eu procuro
//   GET  /elos/solicitacoes                        recebidas e enviadas (pendentes)
//   POST /elos/solicitacoes                        { paraId, materia? }  (se a pessoa já me chamou, vira elo direto)
//   POST /elos/solicitacoes/:id/responder          { aceitar }
//   GET  /elos                                     meus elos (ativos e finalizados)
//   POST /elos/:id/finalizar                       { entendeu, estrelas, comentario? }  — só o aluno

const DIAS_ESPERA_APOS_RECUSA = 15;

export function criarRotasElos({ db, cfg, enviarPush, tempoReal }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });
  const comoEu = (req, fn) => db.transacao(fn, { usuarioId: req.usuario.id });
  const primeiroNome = (req) => req.usuario.nome_completo.split(' ')[0];

  r.get('/elos/descobrir', login, async (req, res) => {
    const filtro = String(req.query.materias ?? '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 20);
    const { rows } = await comoEu(req, c => c.query(
      `SELECT u.id, u.nome_completo, u.foto_id, u.xp_total, u.serie, u.bio,
              array_agg(m.nome ORDER BY m.nome) AS ensina
         FROM usuarios u
         JOIN usuario_materias um ON um.usuario_id = u.id AND um.uso = 'ensinar'
         JOIN materias m ON m.id = um.materia_id
        WHERE u.id <> $1 AND u.status = 'ativo' AND u.excluido_em IS NULL AND u.visivel_match
          AND NOT EXISTS (SELECT 1 FROM elos e WHERE e.finalizado_em IS NULL
                           AND e.usuario_a = least(u.id, $1) AND e.usuario_b = greatest(u.id, $1))
          AND NOT EXISTS (SELECT 1 FROM match_solicitacoes s
                           WHERE least(s.de_id, s.para_id) = least(u.id, $1) AND greatest(s.de_id, s.para_id) = greatest(u.id, $1)
                             AND (s.status = 'pendente'
                                  OR (s.status = 'recusada' AND s.respondida_em > now() - make_interval(days => $3))))
          AND ($2::text[] IS NULL OR EXISTS (
                SELECT 1 FROM usuario_materias f JOIN materias fm ON fm.id = f.materia_id
                 WHERE f.usuario_id = u.id AND f.uso = 'ensinar' AND lower(fm.nome::text) = ANY (SELECT lower(x) FROM unnest($2::text[]) x)))
        GROUP BY u.id
        ORDER BY count(*) DESC, u.xp_total DESC
        LIMIT 50`,
      [req.usuario.id, filtro.length ? filtro : null, DIAS_ESPERA_APOS_RECUSA]));
    res.json({
      itens: rows.map(u => ({ id: u.id, nome: u.nome_completo, fotoId: u.foto_id, serie: u.serie, bio: u.bio, ensina: u.ensina, nivel: calcularNivel(u.xp_total) })),
    });
  });

  r.get('/elos/solicitacoes', login, async (req, res) => {
    const { rows } = await db.query(
      `SELECT s.id, s.de_id, s.para_id, s.criada_em, m.nome AS materia,
              de.nome_completo AS de_nome, de.foto_id AS de_foto, para.nome_completo AS para_nome, para.foto_id AS para_foto
         FROM match_solicitacoes s
         JOIN usuarios de ON de.id = s.de_id JOIN usuarios para ON para.id = s.para_id
         LEFT JOIN materias m ON m.id = s.materia_id
        WHERE s.status = 'pendente' AND $1 IN (s.de_id, s.para_id)
        ORDER BY s.criada_em DESC`, [req.usuario.id]);
    const item = (s, quem) => ({ id: s.id, materia: s.materia, criadaEm: s.criada_em,
      pessoa: quem === 'de' ? { id: s.de_id, nome: s.de_nome, fotoId: s.de_foto } : { id: s.para_id, nome: s.para_nome, fotoId: s.para_foto } });
    res.json({
      recebidas: rows.filter(s => s.para_id === req.usuario.id).map(s => item(s, 'de')),
      enviadas: rows.filter(s => s.de_id === req.usuario.id).map(s => item(s, 'para')),
    });
  });

  // Aceita: fecha os pendentes do par, cria o elo e a conversa (dentro da transação c)
  async function criarElo(c, solicitacao, eu) {
    await c.query(
      `UPDATE match_solicitacoes SET status = 'aceita', respondida_em = now()
        WHERE status = 'pendente' AND least(de_id, para_id) = least($1::uuid, $2::uuid) AND greatest(de_id, para_id) = greatest($1::uuid, $2::uuid)`,
      [solicitacao.de_id, solicitacao.para_id]);
    const [a, b] = [solicitacao.de_id, solicitacao.para_id].sort();
    const conversaId = await conversaDireta(c, eu, eu === a ? b : a);
    const { id } = (await c.query(
      `INSERT INTO elos (usuario_a, usuario_b, aluno_id, solicitacao_id, materia_id, conversa_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [a, b, solicitacao.de_id, solicitacao.id, solicitacao.materia_id, conversaId])).rows[0];
    await mensagemSistema(c, conversaId, 'Vocês criaram um elo! 🤝');
    return { eloId: id, conversaId };
  }

  r.post('/elos/solicitacoes', login, async (req, res) => {
    const d = validar(z.object({ paraId: uuid, materia: z.string().trim().max(60).optional() }), req.body);
    if (d.paraId === req.usuario.id) throw invalido('mesma_pessoa', 'Você não pode criar um elo com você mesmo.');
    const resultado = await comoEu(req, async (c) => {
      const alvo = (await c.query(`SELECT 1 FROM usuarios WHERE id = $1 AND status = 'ativo' AND excluido_em IS NULL`, [d.paraId])).rowCount;
      if (!alvo) throw naoEncontrado('Pessoa não encontrada.');
      const [a, b] = [req.usuario.id, d.paraId].sort();
      if ((await c.query(`SELECT 1 FROM elos WHERE usuario_a = $1 AND usuario_b = $2 AND finalizado_em IS NULL`, [a, b])).rowCount) {
        throw conflito('ja_tem_elo', 'Vocês já têm um elo.');
      }
      // a outra pessoa já tinha me chamado? então é elo direto
      const dela = (await c.query(
        `SELECT * FROM match_solicitacoes WHERE de_id = $1 AND para_id = $2 AND status = 'pendente' FOR UPDATE`, [d.paraId, req.usuario.id])).rows[0];
      if (dela) return { elo: await criarElo(c, dela, req.usuario.id) };
      const materiaId = d.materia ? (await idsDeMaterias(c, [d.materia]))[0] : null;
      try {
        const s = (await c.query(
          `INSERT INTO match_solicitacoes (de_id, para_id, materia_id) VALUES ($1, $2, $3) RETURNING id`, [req.usuario.id, d.paraId, materiaId])).rows[0];
        return { solicitacaoId: s.id };
      } catch (e) {
        if (e.code === '23505') throw conflito('ja_pendente', 'Você já mandou uma solicitação para essa pessoa.');
        throw e;
      }
    });
    if (resultado.elo) {
      await enviarPush({ usuarioId: d.paraId, tipo: 'match_aceito', titulo: 'Novo elo!',
        corpo: `${primeiroNome(req)} aceitou estudar com você. Bora conversar?`, dados: { conversaId: resultado.elo.conversaId }, tag: `match_aceito_${req.usuario.id}` }).catch(() => {});
      tempoReal.emitir([req.usuario.id, d.paraId], { tipo: 'conversas' });
      return res.status(201).json(resultado);
    }
    await enviarPush({ usuarioId: d.paraId, tipo: 'solicitacao_match', titulo: 'Nova solicitação de elo',
      corpo: `${primeiroNome(req)} quer estudar com você!`, dados: { deId: req.usuario.id }, tag: `solicitacao_match_${req.usuario.id}` }).catch(() => {});
    res.status(201).json(resultado);
  });

  r.post('/elos/solicitacoes/:id/responder', login, async (req, res) => {
    const id = idDaRota(req);
    const { aceitar } = validar(z.object({ aceitar: z.boolean() }), req.body);
    const resultado = await comoEu(req, async (c) => {
      const s = (await c.query(`SELECT * FROM match_solicitacoes WHERE id = $1 AND para_id = $2 AND status = 'pendente' FOR UPDATE`,
        [id, req.usuario.id])).rows[0];
      if (!s) throw naoEncontrado('Solicitação não encontrada.');
      if (!aceitar) {
        // fecha TODAS as pendentes dessa pessoa para mim (antes uma antiga "voltava")
        await c.query(`UPDATE match_solicitacoes SET status = 'recusada', respondida_em = now()
                        WHERE de_id = $1 AND para_id = $2 AND status = 'pendente'`, [s.de_id, req.usuario.id]);
        return { elo: null, de: s.de_id };
      }
      return { elo: await criarElo(c, s, req.usuario.id), de: s.de_id };
    });
    if (resultado.elo) {
      await enviarPush({ usuarioId: resultado.de, tipo: 'match_aceito', titulo: 'Novo elo!',
        corpo: `${primeiroNome(req)} aceitou estudar com você. Bora conversar?`, dados: { conversaId: resultado.elo.conversaId }, tag: `match_aceito_${req.usuario.id}` }).catch(() => {});
      tempoReal.emitir([req.usuario.id, resultado.de], { tipo: 'conversas' });
    }
    res.json({ aceito: aceitar, elo: resultado.elo });
  });

  r.get('/elos', login, async (req, res) => {
    const { rows } = await comoEu(req, c => c.query(
      `SELECT e.id, e.aluno_id, e.conversa_id, e.criado_em, e.finalizado_em, m.nome AS materia,
              u.id AS outro_id, u.nome_completo AS outro_nome, u.foto_id AS outro_foto,
              EXISTS (SELECT 1 FROM avaliacoes_professor a WHERE a.elo_id = e.id) AS avaliado
         FROM elos e
         JOIN usuarios u ON u.id = CASE WHEN e.usuario_a = $1 THEN e.usuario_b ELSE e.usuario_a END
         LEFT JOIN materias m ON m.id = e.materia_id
        ORDER BY (e.finalizado_em IS NULL) DESC, e.criado_em DESC`, [req.usuario.id]));
    res.json({
      itens: rows.map(e => ({
        id: e.id, conversaId: e.conversa_id, materia: e.materia, criadoEm: e.criado_em, finalizadoEm: e.finalizado_em,
        souAluno: e.aluno_id === req.usuario.id, avaliado: e.avaliado,
        outro: { id: e.outro_id, nome: e.outro_nome, fotoId: e.outro_foto },
      })),
    });
  });

  // Finalizar: SÓ o aluno, uma vez. Regra das estrelas (igual ao app e garantida pelo banco):
  // entendeu → 4 ou 5 · não entendeu → 0 a 3.
  r.post('/elos/:id/finalizar', login, async (req, res) => {
    const id = idDaRota(req);
    const d = validar(z.object({
      entendeu: z.boolean(),
      estrelas: z.number().int().min(0).max(5),
      comentario: z.string().trim().max(1000).optional(),
    }), req.body);
    if (d.entendeu ? d.estrelas < 4 : d.estrelas > 3) {
      throw invalido('estrelas_invalidas', d.entendeu ? 'Se a dúvida foi resolvida, a nota é 4 ou 5.' : 'Se a dúvida não foi resolvida, a nota vai de 0 a 3.');
    }
    const resultado = await comoEu(req, async (c) => {
      const e = (await c.query(`SELECT * FROM elos WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!e) throw naoEncontrado('Elo não encontrado.');
      if (e.aluno_id !== req.usuario.id) throw proibido('Só quem pediu ajuda finaliza e avalia o elo.');
      if (e.finalizado_em) throw conflito('ja_finalizado', 'Este elo já foi finalizado.');
      const professor = e.usuario_a === req.usuario.id ? e.usuario_b : e.usuario_a;

      await c.query(`UPDATE elos SET finalizado_em = now() WHERE id = $1`, [id]);
      await c.query(
        `INSERT INTO avaliacoes_professor (elo_id, aluno_id, professor_id, estrelas, entendeu, comentario_privado) VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, req.usuario.id, professor, d.estrelas, d.entendeu, d.comentario || null]);

      // professor: nota entra na média e rende XP pela tabela
      await c.query(
        `UPDATE usuarios SET avaliacao_media = round(((coalesce(avaliacao_media, 0) * avaliacao_contagem) + $2) / (avaliacao_contagem + 1), 2),
                avaliacao_contagem = avaliacao_contagem + 1
          WHERE id = $1`, [professor, d.estrelas]);
      const tier = REGRAS.ELO_PROFESSOR[d.estrelas];
      const ganhoProfessor = tier.xp || tier.moedas ? await movimentar(c, professor, 'elo_professor', tier.xp, tier.moedas, id) : null;

      // aluno: só se entendeu, no máximo 3 elos premiados por dia (dia do Brasil)
      let ganhoAluno = null;
      if (d.entendeu) {
        const u = (await c.query(
          `SELECT CASE WHEN ultimo_reset_diario = ${HOJE_SQL} THEN matches_bonificados_hoje ELSE 0 END AS hoje
             FROM usuarios WHERE id = $1 FOR UPDATE`, [req.usuario.id])).rows[0];
        if (u.hoje < REGRAS.ELO_ALUNO.maxPorDia) {
          await c.query(`UPDATE usuarios SET matches_bonificados_hoje = $2, ultimo_reset_diario = ${HOJE_SQL} WHERE id = $1`, [req.usuario.id, u.hoje + 1]);
          ganhoAluno = await movimentar(c, req.usuario.id, 'elo_aluno', REGRAS.ELO_ALUNO.xp, REGRAS.ELO_ALUNO.moedas, id);
        }
      }
      return { conversaId: e.conversa_id, professor, ganhoAluno, ganhoProfessor };
    });
    if (resultado.conversaId) tempoReal.paraConversa(resultado.conversaId, { tipo: 'elo_finalizado', eloId: id }).catch(() => {});
    res.json({
      aluno: resultado.ganhoAluno ? { xp: resultado.ganhoAluno.xp, moedas: resultado.ganhoAluno.moedas, levelUp: resultado.ganhoAluno.levelUp }
        : { xp: 0, moedas: 0, levelUp: null, motivo: d.entendeu ? 'limite_diario' : 'nao_resolvido' },
      professorRecebeu: resultado.ganhoProfessor ? { xp: resultado.ganhoProfessor.xp, moedas: resultado.ganhoProfessor.moedas } : { xp: 0, moedas: 0 },
    });
  });

  return r;
}
