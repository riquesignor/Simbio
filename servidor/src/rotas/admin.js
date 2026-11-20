import { Router } from 'express';
import { z } from 'zod';
import { exigirLogin } from '../auth.js';
import { validar, idDaRota, naoEncontrado, invalido, exigirTipo, limite } from './comum.js';

// Painel do administrador (tipo verificado NO BANCO a cada requisição).
//   GET   /admin/usuarios?busca=&status=&pagina=      busca por nome, e-mail ou RA
//   PATCH /admin/usuarios/:id                          { status?, tipo? }  aprovar, suspender, reativar, promover
//   GET   /admin/denuncias?status=pendente
//   PATCH /admin/denuncias/:id                         { status: 'procedente' | 'descartada' }
//   GET   /admin/numeros                               contagens para o painel
// Administrador NÃO lê conversas: a denúncia traz só a cópia da mensagem denunciada.

export function criarRotasAdmin({ db, cfg, enviarPush }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });
  const admin = exigirTipo('Administrador');

  const auditar = (usuarioId, acao, req, detalhes) =>
    db.query(`INSERT INTO auditoria (usuario_id, acao, detalhes) VALUES ($1, $2, $3::jsonb)`,
      [usuarioId, acao, JSON.stringify({ ...detalhes, por: req.usuario.id })]);

  r.get('/admin/usuarios', login, admin, async (req, res) => {
    const q = validar(z.object({
      busca: z.string().trim().max(100).optional(),
      status: z.enum(['pendente', 'ativo', 'suspenso', 'excluido']).optional(),
      pagina: z.coerce.number().int().min(1).max(1000).default(1),
      tamanho: limite(30, 100),
    }), req.query);
    const termo = q.busca ? `%${q.busca.replace(/[%_\\]/g, ch => `\\${ch}`)}%` : null;
    const { rows } = await db.query(
      `SELECT id, nome_completo, email, ra, tipo, status, serie, curso, sala, email_verificado_em, criado_em
         FROM usuarios
        WHERE ($1::text IS NULL OR nome_completo ILIKE $1 OR email::text ILIKE $1 OR ra ILIKE $1)
          AND ($2::status_usuario IS NULL OR status = $2)
        ORDER BY criado_em DESC LIMIT $3 OFFSET $4`,
      [termo, q.status ?? null, q.tamanho, (q.pagina - 1) * q.tamanho]);
    res.json({
      itens: rows.map(u => ({ id: u.id, nome: u.nome_completo, email: u.email, ra: u.ra, tipo: u.tipo, status: u.status,
        serie: u.serie, curso: u.curso, sala: u.sala, emailVerificado: !!u.email_verificado_em, criadoEm: u.criado_em })),
    });
  });

  r.patch('/admin/usuarios/:id', login, admin, async (req, res) => {
    const id = idDaRota(req);
    const d = validar(z.object({
      status: z.enum(['ativo', 'suspenso']).optional(),
      tipo: z.enum(['Aluno', 'Gremista', 'Administrador']).optional(),
    }), req.body);
    if (id === req.usuario.id) throw invalido('propria_conta', 'Você não pode alterar a própria conta por aqui.');
    const antes = (await db.query(`SELECT status, tipo FROM usuarios WHERE id = $1 AND excluido_em IS NULL`, [id])).rows[0];
    if (!antes) throw naoEncontrado();
    try {
      await db.transacao(async (c) => {
        if (d.tipo) await c.query(`UPDATE usuarios SET tipo = $2 WHERE id = $1`, [id, d.tipo]);
        if (d.status) await c.query(`UPDATE usuarios SET status = $2 WHERE id = $1`, [id, d.status]);
        if (d.status === 'suspenso') await c.query(`UPDATE sessoes SET revogada_em = now() WHERE usuario_id = $1 AND revogada_em IS NULL`, [id]);
      });
    } catch (e) {
      // conta de funcionário (sem RA) não pode virar "Aluno" ativo
      if (e.code === '23514') throw invalido('precisa_tipo', 'Conta sem RA precisa ser Gremista ou Administrador para ser aprovada.');
      throw e;
    }
    await auditar(id, 'admin_alterou_conta', req, { antes, depois: d });
    if (d.status === 'suspenso' && antes.status !== 'suspenso') {
      await enviarPush({ usuarioId: id, tipo: 'conta_suspensa', titulo: 'Conta suspensa', corpo: 'Sua conta foi suspensa. Procure a coordenação.' }).catch(() => {});
    } else if (d.status === 'ativo' && antes.status === 'suspenso') {
      await enviarPush({ usuarioId: id, tipo: 'conta_reativada', titulo: 'Conta reativada', corpo: 'Sua conta voltou a funcionar.' }).catch(() => {});
    }
    const u = (await db.query(`SELECT id, status, tipo FROM usuarios WHERE id = $1`, [id])).rows[0];
    res.json({ usuario: u });
  });

  r.get('/admin/denuncias', login, admin, async (req, res) => {
    const { status } = validar(z.object({ status: z.enum(['pendente', 'procedente', 'descartada']).default('pendente') }), req.query);
    const { rows } = await db.query(
      `SELECT d.id, d.motivo, d.conteudo_copia, d.status, d.criado_em, d.analisada_em,
              den.nome_completo AS denunciante, aut.id AS autor_id, aut.nome_completo AS autor
         FROM denuncias d JOIN usuarios den ON den.id = d.denunciante_id LEFT JOIN usuarios aut ON aut.id = d.autor_id
        WHERE d.status = $1 ORDER BY d.criado_em DESC LIMIT 200`, [status]);
    res.json({
      itens: rows.map(x => ({ id: x.id, motivo: x.motivo, mensagem: x.conteudo_copia, status: x.status, criadoEm: x.criado_em,
        analisadaEm: x.analisada_em, denunciante: x.denunciante, autor: x.autor_id ? { id: x.autor_id, nome: x.autor } : null })),
    });
  });

  r.patch('/admin/denuncias/:id', login, admin, async (req, res) => {
    const id = idDaRota(req);
    const { status } = validar(z.object({ status: z.enum(['procedente', 'descartada']) }), req.body);
    const n = (await db.query(`UPDATE denuncias SET status = $2, analisada_por = $3, analisada_em = now() WHERE id = $1`,
      [id, status, req.usuario.id])).rowCount;
    if (!n) throw naoEncontrado();
    res.status(204).end();
  });

  r.get('/admin/numeros', login, admin, async (_req, res) => {
    const n = (await db.query(
      `SELECT (SELECT count(*) FROM usuarios WHERE status = 'ativo') AS ativos,
              (SELECT count(*) FROM usuarios WHERE status = 'pendente' AND email_verificado_em IS NOT NULL) AS aguardando_aprovacao,
              (SELECT count(*) FROM usuarios WHERE status = 'suspenso') AS suspensos,
              (SELECT count(*) FROM denuncias WHERE status = 'pendente') AS denuncias_pendentes,
              (SELECT count(*) FROM elos WHERE finalizado_em IS NULL) AS elos_ativos,
              (SELECT count(*) FROM resumos) AS resumos`)).rows[0];
    res.json(Object.fromEntries(Object.entries(n).map(([k, v]) => [k, Number(v)])));
  });

  return r;
}
