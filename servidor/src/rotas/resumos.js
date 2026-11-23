import { Router } from 'express';
import { z } from 'zod';
import { exigirLogin } from '../auth.js';
import { idsDeMaterias } from './perfil.js';
import { validar, idDaRota, naoEncontrado, proibido, invalido, texto, limite, uuid } from './comum.js';

// Resumos (feed). O banco (RLS) já esconde resumo privado de quem não é o autor.
//
//   GET    /resumos?materia=&autor=&antes=&limite=     feed (mais novos primeiro)
//   POST   /resumos                                     publicar
//   PATCH  /resumos/:id · DELETE /resumos/:id           só o autor (admin também apaga)
//   PUT    /resumos/:id/reacao      { tipo: 'curtir' | 'descurtir' | null }
//   PUT    /resumos/:id/avaliacao   { nota: 1..5 }       (o autor não avalia o próprio)
//   GET    /resumos/:id/comentarios · POST
//   PATCH  /comentarios/:id · DELETE /comentarios/:id    autor do comentário (admin também apaga)

const SELECT_RESUMO = `
  SELECT r.id, r.titulo, r.corpo, r.ano, r.privado, r.arquivo_id, r.criado_em, r.atualizado_em,
         m.nome AS materia, u.id AS autor_id, u.nome_completo AS autor_nome, u.foto_id AS autor_foto,
         e.avaliacao_media, e.avaliacao_contagem, e.curtidas, e.descurtidas, e.comentarios,
         (SELECT tipo FROM resumo_reacoes x WHERE x.resumo_id = r.id AND x.usuario_id = $1) AS minha_reacao,
         (SELECT nota FROM resumo_avaliacoes a WHERE a.resumo_id = r.id AND a.usuario_id = $1) AS minha_nota
    FROM resumos r
    JOIN usuarios u ON u.id = r.autor_id
    LEFT JOIN materias m ON m.id = r.materia_id
    JOIN resumos_estatisticas e ON e.resumo_id = r.id`;

const formatar = (r) => ({
  id: r.id, titulo: r.titulo, corpo: r.corpo, ano: r.ano, privado: r.privado, materia: r.materia,
  arquivoId: r.arquivo_id, criadoEm: r.criado_em, atualizadoEm: r.atualizado_em,
  autor: { id: r.autor_id, nome: r.autor_nome, fotoId: r.autor_foto },
  avaliacaoMedia: r.avaliacao_media === null ? null : Number(r.avaliacao_media),
  avaliacoes: Number(r.avaliacao_contagem), curtidas: Number(r.curtidas), descurtidas: Number(r.descurtidas),
  comentarios: Number(r.comentarios), minhaReacao: r.minha_reacao, minhaNota: r.minha_nota,
});

const esquemaResumo = z.object({
  titulo: texto(1, 160, 'Dê um título ao resumo.'),
  corpo: z.string().trim().max(20000).default(''),
  materia: z.string().trim().max(60).nullable().optional(),
  ano: z.number().int().min(1).max(3).nullable().optional(),
  arquivoId: uuid.nullable().optional(),
  privado: z.boolean().optional(),
});

export function criarRotasResumos({ db, cfg, enviarPush }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });
  const comoEu = (req, fn) => db.transacao(fn, { usuarioId: req.usuario.id });

  // resumo visível para a pessoa (RLS) ou 404
  const resumoVisivel = async (c, id, eu) => {
    const linha = (await c.query(`${SELECT_RESUMO} WHERE r.id = $2`, [eu, id])).rows[0];
    if (!linha) throw naoEncontrado('Resumo não encontrado.');
    return linha;
  };

  const arquivoMeu = async (c, arquivoId, eu) => {
    if (!arquivoId) return;
    const ok = (await c.query(`SELECT 1 FROM arquivos WHERE id = $1 AND dono_id = $2`, [arquivoId, eu])).rowCount;
    if (!ok) throw invalido('arquivo_invalido', 'Anexo inválido.');
  };

  r.get('/resumos', login, async (req, res) => {
    const q = validar(z.object({
      materia: z.string().trim().max(60).optional(), autor: uuid.optional(),
      antes: z.string().datetime({ offset: true }).optional(), limite: limite(20, 50),
      ordem: z.enum(['recentes', 'populares']).default('recentes'),
    }), req.query);
    const { rows } = await comoEu(req, c => c.query(
      `${SELECT_RESUMO}
        WHERE ($2::text IS NULL OR lower(m.nome::text) = lower($2::text)) AND ($3::uuid IS NULL OR r.autor_id = $3)
          AND ($4::timestamptz IS NULL OR r.criado_em < $4)
        ORDER BY ${q.ordem === 'populares' ? 'e.curtidas DESC, ' : ''}r.criado_em DESC LIMIT $5`,
      [req.usuario.id, q.materia ?? null, q.autor ?? null, q.antes ?? null, q.limite]));
    const itens = rows.map(formatar);
    res.json({ itens, proximo: itens.length === q.limite ? itens.at(-1).criadoEm : null });
  });

  r.get('/resumos/:id', login, async (req, res) => {
    const id = idDaRota(req);
    res.json({ resumo: formatar(await comoEu(req, c => resumoVisivel(c, id, req.usuario.id))) });
  });

  r.post('/resumos', login, async (req, res) => {
    const d = validar(esquemaResumo, req.body);
    const resumo = await comoEu(req, async (c) => {
      await arquivoMeu(c, d.arquivoId, req.usuario.id);
      const materiaId = d.materia ? (await idsDeMaterias(c, [d.materia]))[0] : null;
      const { id } = (await c.query(
        `INSERT INTO resumos (autor_id, materia_id, ano, titulo, corpo, arquivo_id, privado)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [req.usuario.id, materiaId, d.ano ?? null, d.titulo, d.corpo, d.arquivoId ?? null, d.privado ?? false])).rows[0];
      return resumoVisivel(c, id, req.usuario.id);
    });
    res.status(201).json({ resumo: formatar(resumo) });
  });

  r.patch('/resumos/:id', login, async (req, res) => {
    const id = idDaRota(req);
    const d = validar(esquemaResumo.partial(), req.body);
    const resumo = await comoEu(req, async (c) => {
      const atual = await resumoVisivel(c, id, req.usuario.id);
      if (atual.autor_id !== req.usuario.id) throw proibido('Só o autor edita o resumo.');
      await arquivoMeu(c, d.arquivoId, req.usuario.id);
      const sets = []; const vals = [id];
      const por = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
      if (d.titulo !== undefined) por('titulo', d.titulo);
      if (d.corpo !== undefined) por('corpo', d.corpo);
      if (d.ano !== undefined) por('ano', d.ano);
      if (d.privado !== undefined) por('privado', d.privado);
      if (d.arquivoId !== undefined) por('arquivo_id', d.arquivoId);
      if (d.materia !== undefined) por('materia_id', d.materia ? (await idsDeMaterias(c, [d.materia]))[0] : null);
      if (sets.length) await c.query(`UPDATE resumos SET ${sets.join(', ')} WHERE id = $1`, vals);
      return resumoVisivel(c, id, req.usuario.id);
    });
    res.json({ resumo: formatar(resumo) });
  });

  r.delete('/resumos/:id', login, async (req, res) => {
    const id = idDaRota(req);
    // RLS: autor ou administrador
    const apagou = await comoEu(req, async c => (await c.query(`DELETE FROM resumos WHERE id = $1`, [id])).rowCount);
    if (!apagou) throw naoEncontrado('Resumo não encontrado.');
    res.status(204).end();
  });

  r.put('/resumos/:id/reacao', login, async (req, res) => {
    const id = idDaRota(req);
    const { tipo } = validar(z.object({ tipo: z.enum(['curtir', 'descurtir']).nullable() }), req.body);
    const { resumo, curtiuAgora } = await comoEu(req, async (c) => {
      const atual = await resumoVisivel(c, id, req.usuario.id);
      if (atual.autor_id === req.usuario.id) throw invalido('proprio_resumo', 'Você não reage ao próprio resumo.');
      if (tipo === null) await c.query(`DELETE FROM resumo_reacoes WHERE resumo_id = $1 AND usuario_id = $2`, [id, req.usuario.id]);
      else {
        await c.query(`INSERT INTO resumo_reacoes (resumo_id, usuario_id, tipo) VALUES ($1, $2, $3)
                       ON CONFLICT (resumo_id, usuario_id) DO UPDATE SET tipo = EXCLUDED.tipo, criado_em = now()`,
          [id, req.usuario.id, tipo]);
      }
      return { resumo: await resumoVisivel(c, id, req.usuario.id), curtiuAgora: tipo === 'curtir' && atual.minha_reacao !== 'curtir' };
    });
    if (curtiuAgora) {
      await enviarPush({
        usuarioId: resumo.autor_id, tipo: 'resumo_curtida', titulo: 'Seu resumo foi curtido',
        corpo: `${req.usuario.nome_completo.split(' ')[0]} curtiu "${resumo.titulo}"`,
        dados: { resumoId: id }, tag: `resumo_curtida_${id}`,
      }).catch(e => console.error('push de curtida:', e.message));
    }
    res.json({ resumo: formatar(resumo) });
  });

  r.put('/resumos/:id/avaliacao', login, async (req, res) => {
    const id = idDaRota(req);
    const { nota } = validar(z.object({ nota: z.number().int().min(1).max(5) }), req.body);
    const resumo = await comoEu(req, async (c) => {
      const atual = await resumoVisivel(c, id, req.usuario.id);
      if (atual.autor_id === req.usuario.id) throw invalido('proprio_resumo', 'Você não avalia o próprio resumo.');
      await c.query(`INSERT INTO resumo_avaliacoes (resumo_id, usuario_id, nota) VALUES ($1, $2, $3)
                     ON CONFLICT (resumo_id, usuario_id) DO UPDATE SET nota = EXCLUDED.nota`, [id, req.usuario.id, nota]);
      return resumoVisivel(c, id, req.usuario.id);
    });
    res.json({ resumo: formatar(resumo) });
  });

  // ── comentários ──
  const SELECT_COMENTARIO = `
    SELECT c.id, c.resumo_id, c.texto, c.criado_em, c.editado_em, u.id AS autor_id, u.nome_completo AS autor_nome, u.foto_id AS autor_foto
      FROM resumo_comentarios c JOIN usuarios u ON u.id = c.autor_id`;
  const comentario = (c) => ({
    id: c.id, resumoId: c.resumo_id, texto: c.texto, criadoEm: c.criado_em, editadoEm: c.editado_em,
    autor: { id: c.autor_id, nome: c.autor_nome, fotoId: c.autor_foto },
  });

  r.get('/resumos/:id/comentarios', login, async (req, res) => {
    const id = idDaRota(req);
    const rows = await comoEu(req, async (c) => {
      await resumoVisivel(c, id, req.usuario.id);       // comentário de resumo privado alheio também some
      return (await c.query(`${SELECT_COMENTARIO} WHERE c.resumo_id = $1 ORDER BY c.criado_em`, [id])).rows;
    });
    res.json({ itens: rows.map(comentario) });
  });

  r.post('/resumos/:id/comentarios', login, async (req, res) => {
    const id = idDaRota(req);
    const { texto: t } = validar(z.object({ texto: texto(1, 1000, 'Escreva o comentário.') }), req.body);
    const { novo, resumo } = await comoEu(req, async (c) => {
      const resumo = await resumoVisivel(c, id, req.usuario.id);
      const { id: cid } = (await c.query(
        `INSERT INTO resumo_comentarios (resumo_id, autor_id, texto) VALUES ($1, $2, $3) RETURNING id`, [id, req.usuario.id, t])).rows[0];
      return { resumo, novo: (await c.query(`${SELECT_COMENTARIO} WHERE c.id = $1`, [cid])).rows[0] };
    });
    if (resumo.autor_id !== req.usuario.id) {
      await enviarPush({
        usuarioId: resumo.autor_id, tipo: 'resumo_comentario', titulo: `${req.usuario.nome_completo.split(' ')[0]} comentou seu resumo`,
        corpo: t.slice(0, 140), dados: { resumoId: id }, tag: `resumo_comentario_${id}`,
      }).catch(e => console.error('push de comentário:', e.message));
    }
    res.status(201).json({ comentario: comentario(novo) });
  });

  r.patch('/comentarios/:id', login, async (req, res) => {
    const id = idDaRota(req);
    const { texto: t } = validar(z.object({ texto: texto(1, 1000, 'Escreva o comentário.') }), req.body);
    const atual = (await db.query(`SELECT autor_id FROM resumo_comentarios WHERE id = $1`, [id])).rows[0];
    if (!atual) throw naoEncontrado();
    if (atual.autor_id !== req.usuario.id) throw proibido('Só quem escreveu edita o comentário.');
    await db.query(`UPDATE resumo_comentarios SET texto = $2, editado_em = now() WHERE id = $1`, [id, t]);
    res.json({ comentario: comentario((await db.query(`${SELECT_COMENTARIO} WHERE c.id = $1`, [id])).rows[0]) });
  });

  r.delete('/comentarios/:id', login, async (req, res) => {
    const id = idDaRota(req);
    const atual = (await db.query(`SELECT autor_id FROM resumo_comentarios WHERE id = $1`, [id])).rows[0];
    if (!atual) throw naoEncontrado();
    if (atual.autor_id !== req.usuario.id && req.usuario.tipo !== 'Administrador') throw proibido();
    await db.query(`DELETE FROM resumo_comentarios WHERE id = $1`, [id]);
    res.status(204).end();
  });

  return r;
}
