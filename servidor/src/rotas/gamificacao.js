import { Router } from 'express';
import { z } from 'zod';
import { exigirLogin } from '../auth.js';
import { REGRAS, movimentar, atingiuAnimal, calcularNivel } from '../gamificacao/regras.js';
import { validar, ErroHttp, naoEncontrado, conflito, HOJE_SQL } from './comum.js';

// Gamificação. Tudo calculado aqui, em transação: o app só pede.
//
//   POST /eu/checkin              desafio do dia (+10 XP, +10 Sementes, sequência de dias)
//   GET  /eu/xp                   nível atual e histórico recente de ganhos
//   GET  /loja                    catálogo, com "já tenho", "equipado" e "bloqueado"
//   POST /loja/:id/comprar        compra (desconta Sementes)
//   PUT  /eu/equipados            equipa/remove um item numa âncora (cabeça, olhos, pescoço, moldura)

export function criarRotasGamificacao({ db, cfg }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });

  r.post('/eu/checkin', login, async (req, res) => {
    const resultado = await db.transacao(async (c) => {
      // FOR UPDATE: dois toques ao mesmo tempo não dão XP duas vezes
      // As datas são comparadas no banco ("hoje" do Brasil), nunca no fuso do servidor
      const u = (await c.query(
        `SELECT streak_dias,
                coalesce(ultimo_checkin_dia = ${HOJE_SQL}, false)     AS fez_hoje,
                coalesce(ultimo_checkin_dia = ${HOJE_SQL} - 1, false) AS fez_ontem
           FROM usuarios WHERE id = $1 FOR UPDATE`, [req.usuario.id])).rows[0];
      if (u.fez_hoje) return { ganhou: false, streak: u.streak_dias, xp: 0, moedas: 0, levelUp: null };
      const streak = u.fez_ontem ? u.streak_dias + 1 : 1;
      await c.query(`UPDATE usuarios SET streak_dias = $2, ultimo_checkin_dia = ${HOJE_SQL} WHERE id = $1`, [req.usuario.id, streak]);
      const g = await movimentar(c, req.usuario.id, 'checkin', REGRAS.CHECKIN.xp, REGRAS.CHECKIN.moedas);
      return { ganhou: true, streak, xp: g.xp, moedas: g.moedas, levelUp: g.levelUp };
    }, { usuarioId: req.usuario.id });
    res.json(resultado);
  });

  r.get('/eu/xp', login, async (req, res) => {
    const u = (await db.query(
      `SELECT xp_total, moedas_saldo, streak_dias, coalesce(ultimo_checkin_dia = ${HOJE_SQL}, false) AS fez_hoje
         FROM usuarios WHERE id = $1`, [req.usuario.id])).rows[0];
    const historico = (await db.query(
      `SELECT origem, xp_delta AS xp, moedas_delta AS moedas, criado_em FROM movimentos_xp
        WHERE usuario_id = $1 ORDER BY criado_em DESC, id DESC LIMIT 30`, [req.usuario.id])).rows;
    res.json({
      xp: u.xp_total, moedas: u.moedas_saldo, streakDias: u.streak_dias, nivel: calcularNivel(u.xp_total),
      checkinFeitoHoje: u.fez_hoje,
      historico,
    });
  });

  r.get('/loja', login, async (req, res) => {
    const { rows } = await db.query(
      `SELECT c.id, c.nome, c.categoria, c.ancora, c.preco, c.prestigio, c.animal_minimo, c.cor,
              (ui.cosmetico_id IS NOT NULL) AS possui, (ue.cosmetico_id IS NOT NULL) AS equipado
         FROM cosmeticos c
         LEFT JOIN usuario_itens ui ON ui.cosmetico_id = c.id AND ui.usuario_id = $1
         LEFT JOIN usuario_equipados ue ON ue.cosmetico_id = c.id AND ue.usuario_id = $1
        WHERE c.ativo ORDER BY c.ancora, c.preco`, [req.usuario.id]);
    const xp = req.usuario.xp_total;
    res.json({
      moedas: req.usuario.moedas_saldo,
      itens: rows.map(i => ({
        id: i.id, nome: i.nome, categoria: i.categoria, ancora: i.ancora, preco: i.preco, cor: i.cor,
        prestigio: i.prestigio, animalMinimo: i.animal_minimo, possui: i.possui, equipado: i.equipado,
        bloqueado: !!(i.prestigio && i.animal_minimo && !atingiuAnimal(xp, i.animal_minimo)),
      })),
    });
  });

  r.post('/loja/:id/comprar', login, async (req, res) => {
    const id = String(req.params.id).slice(0, 60);
    const saldo = await db.transacao(async (c) => {
      const item = (await c.query(`SELECT * FROM cosmeticos WHERE id = $1 AND ativo`, [id])).rows[0];
      if (!item) throw naoEncontrado('Item não encontrado.');
      const u = (await c.query(`SELECT xp_total, moedas_saldo FROM usuarios WHERE id = $1 FOR UPDATE`, [req.usuario.id])).rows[0];
      if ((await c.query(`SELECT 1 FROM usuario_itens WHERE usuario_id = $1 AND cosmetico_id = $2`, [req.usuario.id, id])).rowCount) {
        throw conflito('ja_possui', 'Você já tem este item.');
      }
      if (item.prestigio && item.animal_minimo && !atingiuAnimal(u.xp_total, item.animal_minimo)) {
        throw new ErroHttp(403, 'bloqueado', 'Este item é liberado em um nível mais alto.');
      }
      if (u.moedas_saldo < item.preco) throw new ErroHttp(402, 'sem_saldo', 'Sementes insuficientes.');
      await c.query(`INSERT INTO usuario_itens (usuario_id, cosmetico_id) VALUES ($1, $2)`, [req.usuario.id, id]);
      return (await movimentar(c, req.usuario.id, 'compra', 0, -item.preco, null, `cosmetico:${id}`)).moedasSaldo;
    }, { usuarioId: req.usuario.id });
    res.json({ comprado: true, moedas: saldo });
  });

  r.put('/eu/equipados', login, async (req, res) => {
    const d = validar(z.object({
      ancora: z.enum(['cabeca', 'olhos', 'pescoco', 'moldura']),
      cosmeticoId: z.string().max(60).nullable(),
    }), req.body);
    if (d.cosmeticoId === null) {
      await db.query(`DELETE FROM usuario_equipados WHERE usuario_id = $1 AND ancora = $2`, [req.usuario.id, d.ancora]);
    } else {
      try {
        // As chaves do banco garantem: o item é desta âncora E a pessoa comprou
        await db.query(
          `INSERT INTO usuario_equipados (usuario_id, ancora, cosmetico_id) VALUES ($1, $2, $3)
           ON CONFLICT (usuario_id, ancora) DO UPDATE SET cosmetico_id = EXCLUDED.cosmetico_id`,
          [req.usuario.id, d.ancora, d.cosmeticoId]);
      } catch (e) {
        if (e.code === '23503') throw new ErroHttp(400, 'item_indisponivel', 'Você não tem este item, ou ele não vai nesse lugar.');
        throw e;
      }
    }
    const equipados = (await db.query(`SELECT ancora, cosmetico_id FROM usuario_equipados WHERE usuario_id = $1`, [req.usuario.id])).rows;
    res.json({ equipados: Object.fromEntries(equipados.map(e => [e.ancora, e.cosmetico_id])) });
  });

  return r;
}
