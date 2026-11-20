import { REGRAS, movimentar } from '../gamificacao/regras.js';

// Decaimento por inatividade (antes rodava no celular, quando a pessoa abria o app).
// Regra: depois de 5 dias sem acesso, perde 20 XP por dia, nunca abaixo de 0.
//
// Roda uma vez por dia. Para não descontar o mesmo dia duas vezes, calcula quanto a pessoa
// "deveria ter perdido" até agora e até a última conferência, e desconta só a diferença.
// Se ela voltou a usar o app depois da última conferência, a conta recomeça.

const perdaAte = (dias) => Math.max(0, dias - REGRAS.DECAIMENTO.diasCarencia) * REGRAS.DECAIMENTO.xpPorDia;

export async function executarDecaimento({ db }) {
  const { rows } = await db.query(
    `SELECT id,
            floor(extract(epoch FROM now() - ultimo_acesso) / 86400)::int AS dias,
            CASE WHEN ultimo_decaimento_check > ultimo_acesso
                 THEN floor(extract(epoch FROM ultimo_decaimento_check - ultimo_acesso) / 86400)::int ELSE 0 END AS dias_ja_contados
       FROM usuarios
      WHERE status = 'ativo' AND excluido_em IS NULL AND xp_total > 0
        AND ultimo_acesso < now() - make_interval(days => $1)`, [REGRAS.DECAIMENTO.diasCarencia]);

  let afetados = 0, xpRemovido = 0;
  for (const u of rows) {
    const perda = perdaAte(u.dias) - perdaAte(u.dias_ja_contados);
    if (perda <= 0) continue;
    const g = await db.transacao(async (c) => {
      const r = await movimentar(c, u.id, 'decaimento', -perda, 0, null, `${u.dias} dias sem acesso`);
      await c.query(`UPDATE usuarios SET ultimo_decaimento_check = now() WHERE id = $1`, [u.id]);
      return r;
    }, { sistema: true });
    if (g.xp < 0) { afetados++; xpRemovido += -g.xp; }
  }
  return { verificados: rows.length, afetados, xpRemovido };
}
