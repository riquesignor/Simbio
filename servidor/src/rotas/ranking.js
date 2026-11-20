import { Router } from 'express';
import { z } from 'zod';
import { exigirLogin } from '../auth.js';
import { calcularNivel } from '../gamificacao/regras.js';
import { validar, limite } from './comum.js';

// GET /ranking?pagina=1&tamanho=20&serie=1
// Paginado e SEM quem escolheu perfil Privado (antes o app baixava todo mundo).
// Só alunos ativos entram. `minhaPosicao` vem nulo se a pessoa está privada.
export function criarRotasRanking({ db, cfg }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });

  r.get('/ranking', login, async (req, res) => {
    const q = validar(z.object({
      pagina: z.coerce.number().int().min(1).max(1000).default(1),
      tamanho: limite(20, 50),
      serie: z.string().trim().max(10).optional(),
    }), req.query);

    const base = `
      SELECT u.id, u.nome_completo, u.foto_id, u.xp_total, u.serie, u.sala,
             rank() OVER (ORDER BY u.xp_total DESC) AS posicao
        FROM usuarios u
       WHERE u.status = 'ativo' AND u.excluido_em IS NULL AND u.tipo = 'Aluno'
         AND u.visibilidade <> 'Privado' AND ($1::text IS NULL OR u.serie = $1)`;

    const { rows } = await db.query(
      `SELECT b.*, (SELECT jsonb_object_agg(e.ancora, e.cosmetico_id) FROM usuario_equipados e WHERE e.usuario_id = b.id) AS equipados
         FROM (${base}) b ORDER BY b.posicao, b.id LIMIT $2 OFFSET $3`,
      [q.serie ?? null, q.tamanho, (q.pagina - 1) * q.tamanho]);
    const total = Number((await db.query(`SELECT count(*) AS n FROM (${base}) b`, [q.serie ?? null])).rows[0].n);
    const eu = (await db.query(`SELECT posicao FROM (${base}) b WHERE b.id = $2`, [q.serie ?? null, req.usuario.id])).rows[0];

    res.json({
      pagina: q.pagina, total, minhaPosicao: eu ? Number(eu.posicao) : null,
      itens: rows.map(u => ({
        posicao: Number(u.posicao), id: u.id, nome: u.nome_completo, fotoId: u.foto_id,
        xp: u.xp_total, serie: u.serie, sala: u.sala, nivel: calcularNivel(u.xp_total), equipados: u.equipados ?? {},
      })),
    });
  });

  return r;
}
