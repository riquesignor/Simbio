import { Router } from 'express';
import { z } from 'zod';
import { exigirLogin } from '../auth.js';
import { validar, idDaRota, naoEncontrado, invalido, exigirTipo, ehStaff, texto, uuid } from './comum.js';

// Mural da tela inicial.
//   GET    /posts                 publicações visíveis (equipe vê as ocultas com ?todas=1)
//   POST   /posts                 publicar (Administrador ou Gremista) → push "novo post" para todos
//   PATCH  /posts/:id · DELETE    editar/apagar (equipe)
//   POST   /posts/lote            { ids, acao: 'ocultar' | 'mostrar' | 'apagar' }  (seleção do "Ver tudo")
//   POST   /posts/:id/visualizacao  conta 1 leitura por pessoa

const CATEGORIAS = ['destaque', 'oportunidades', 'olimpiadas', 'avisos', 'passeios'];
const esquemaPost = z.object({
  categoria: z.enum(CATEGORIAS),
  titulo: texto(1, 160, 'Dê um título.'),
  subtitulo: z.string().trim().max(300).nullable().optional(),
  corpo: z.string().trim().max(20000).default(''),
  tags: z.array(z.string().trim().min(1).max(30)).max(10).default([]),
  capaId: uuid.nullable().optional(),
  anexos: z.array(uuid).max(10).default([]),
});

const SELECT_POST = `
  SELECT p.*, u.nome_completo AS autor_nome,
         (SELECT count(*) FROM post_visualizacoes v WHERE v.post_id = p.id) AS visualizacoes,
         EXISTS (SELECT 1 FROM post_visualizacoes v WHERE v.post_id = p.id AND v.usuario_id = $1) AS lido,
         coalesce((SELECT array_agg(a.arquivo_id ORDER BY a.ordem) FROM post_anexos a WHERE a.post_id = p.id), '{}') AS anexos
    FROM posts p LEFT JOIN usuarios u ON u.id = p.autor_id`;

const post = (p) => ({
  id: p.id, categoria: p.categoria, titulo: p.titulo, subtitulo: p.subtitulo, corpo: p.corpo, tags: p.tags,
  capaId: p.capa_id, anexos: p.anexos, oculto: p.oculto, autor: p.autor_nome, publicadoEm: p.publicado_em,
  atualizadoEm: p.atualizado_em, visualizacoes: Number(p.visualizacoes), lido: p.lido,
});

export function criarRotasPosts({ db, cfg, enviarPush }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });
  const equipe = exigirTipo('Administrador', 'Gremista');

  const arquivosMeus = async (ids, eu) => {
    const unicos = [...new Set(ids.filter(Boolean))];
    if (!unicos.length) return;
    const n = (await db.query(`SELECT count(*) AS n FROM arquivos WHERE id = ANY ($1::text[]::uuid[]) AND dono_id = $2`, [unicos, eu])).rows[0].n;
    if (Number(n) !== unicos.length) throw invalido('arquivo_invalido', 'Capa ou anexo inválido.');
  };
  const gravarAnexos = async (c, postId, anexos) => {
    await c.query(`DELETE FROM post_anexos WHERE post_id = $1`, [postId]);
    for (const [i, a] of anexos.entries()) {
      await c.query(`INSERT INTO post_anexos (post_id, arquivo_id, ordem) VALUES ($1, $2, $3)`, [postId, a, i]);
    }
  };

  r.get('/posts', login, async (req, res) => {
    const todas = req.query.todas === '1' && ehStaff(req.usuario);
    const { rows } = await db.query(`${SELECT_POST} WHERE ($2 OR NOT p.oculto) ORDER BY p.publicado_em DESC LIMIT 200`, [req.usuario.id, todas]);
    res.json({ itens: rows.map(post) });
  });

  r.post('/posts', login, equipe, async (req, res) => {
    const d = validar(esquemaPost, req.body);
    await arquivosMeus([d.capaId, ...d.anexos], req.usuario.id);
    const id = await db.transacao(async (c) => {
      const { id } = (await c.query(
        `INSERT INTO posts (categoria, titulo, subtitulo, corpo, tags, capa_id, autor_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [d.categoria, d.titulo, d.subtitulo ?? null, d.corpo, d.tags, d.capaId ?? null, req.usuario.id])).rows[0];
      await gravarAnexos(c, id, d.anexos);
      return id;
    });
    // avisa todo mundo (quem desligou "avisos" não recebe)
    const todos = (await db.query(`SELECT id FROM usuarios WHERE status = 'ativo' AND excluido_em IS NULL AND id <> $1`, [req.usuario.id])).rows;
    for (const { id: u } of todos) {
      await enviarPush({ usuarioId: u, tipo: 'novo_post', titulo: 'Novo no mural', corpo: d.titulo, dados: { postId: id }, tag: `post_${id}` })
        .catch(e => console.error('push de post:', e.message));
    }
    res.status(201).json({ post: post((await db.query(`${SELECT_POST} WHERE p.id = $2`, [req.usuario.id, id])).rows[0]) });
  });

  r.patch('/posts/:id', login, equipe, async (req, res) => {
    const id = idDaRota(req);
    const d = validar(esquemaPost.partial().extend({ oculto: z.boolean().optional() }), req.body);
    await arquivosMeus([d.capaId, ...(d.anexos ?? [])], req.usuario.id);
    const COL = { categoria: 'categoria', titulo: 'titulo', subtitulo: 'subtitulo', corpo: 'corpo', tags: 'tags', capaId: 'capa_id', oculto: 'oculto' };
    await db.transacao(async (c) => {
      if (!(await c.query(`SELECT 1 FROM posts WHERE id = $1`, [id])).rowCount) throw naoEncontrado();
      const campos = Object.keys(COL).filter(k => req.body?.[k] !== undefined && d[k] !== undefined);
      if (campos.length) {
        await c.query(`UPDATE posts SET ${campos.map((k, i) => `${COL[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...campos.map(k => d[k])]);
      }
      if (req.body?.anexos !== undefined) await gravarAnexos(c, id, d.anexos);
    });
    res.json({ post: post((await db.query(`${SELECT_POST} WHERE p.id = $2`, [req.usuario.id, id])).rows[0]) });
  });

  r.delete('/posts/:id', login, equipe, async (req, res) => {
    const id = idDaRota(req);
    if (!(await db.query(`DELETE FROM posts WHERE id = $1`, [id])).rowCount) throw naoEncontrado();
    res.status(204).end();
  });

  r.post('/posts/lote', login, equipe, async (req, res) => {
    const d = validar(z.object({ ids: z.array(uuid).min(1).max(200), acao: z.enum(['ocultar', 'mostrar', 'apagar']) }), req.body);
    const n = d.acao === 'apagar'
      ? (await db.query(`DELETE FROM posts WHERE id = ANY ($1::text[]::uuid[])`, [d.ids])).rowCount
      : (await db.query(`UPDATE posts SET oculto = $2 WHERE id = ANY ($1::text[]::uuid[])`, [d.ids, d.acao === 'ocultar'])).rowCount;
    res.json({ afetados: n });
  });

  r.post('/posts/:id/visualizacao', login, async (req, res) => {
    const id = idDaRota(req);
    if (!(await db.query(`SELECT 1 FROM posts WHERE id = $1 AND NOT oculto`, [id])).rowCount) throw naoEncontrado();
    await db.query(`INSERT INTO post_visualizacoes (post_id, usuario_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, req.usuario.id]);
    res.status(204).end();
  });

  return r;
}
