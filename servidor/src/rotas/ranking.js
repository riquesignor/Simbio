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
      papel: z.enum(['aprender', 'ensinar']).optional(),       // abas "Aprendizes" / "Mentores"
    }), req.query);

    const base = `
      SELECT u.id, u.nome_completo, u.foto_id, u.xp_total, u.serie, u.sala,
             rank() OVER (ORDER BY u.xp_total DESC) AS posicao
        FROM usuarios u
       WHERE u.status = 'ativo' AND u.excluido_em IS NULL AND u.tipo = 'Aluno'
         AND u.visibilidade <> 'Privado' AND ($1::text IS NULL OR u.serie = $1)
         AND ($PAPEL::papel_comunidade IS NULL OR u.papel_comunidade = $PAPEL)`;

    // o filtro de papel usa um número de parâmetro diferente em cada consulta
    const comPapel = (n) => base.split('$PAPEL').join(`$${n}`);
    const { rows } = await db.query(
      `SELECT b.*, (SELECT jsonb_object_agg(e.ancora, e.cosmetico_id) FROM usuario_equipados e WHERE e.usuario_id = b.id) AS equipados
         FROM (${comPapel(4)}) b ORDER BY b.posicao, b.id LIMIT $2 OFFSET $3`,
      [q.serie ?? null, q.tamanho, (q.pagina - 1) * q.tamanho, q.papel ?? null]);
    const total = Number((await db.query(`SELECT count(*) AS n FROM (${comPapel(2)}) b`, [q.serie ?? null, q.papel ?? null])).rows[0].n);
    const eu = (await db.query(`SELECT posicao FROM (${comPapel(3)}) b WHERE b.id = $2`, [q.serie ?? null, req.usuario.id, q.papel ?? null])).rows[0];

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
