import { Router } from 'express';
import { z } from 'zod';
import { exigirLogin } from '../auth.js';
import { validar, idDaRota, naoEncontrado, exigirTipo, texto } from './comum.js';

// Agenda.
//   GET    /agenda/eventos?de=AAAA-MM-DD&ate=AAAA-MM-DD   eventos da escola (aluno vê os da sua série)
//   POST   /agenda/eventos · PATCH /agenda/eventos/:id · DELETE   só Administrador (avisa a série por push)
//   GET    /agenda/lembretes · POST · PATCH /agenda/lembretes/:id · DELETE   lembretes pessoais (RLS)
//   GET    /eu/notificacoes-vistas · PUT /eu/notificacoes-vistas/:chave     avisos já dispensados

const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data no formato AAAA-MM-DD.');
const SERIES = z.array(z.enum(['1º', '2º', '3º'])).max(3);

const esquemaEvento = z.object({
  tipo: z.enum(['Prova', 'Feriado', 'Aviso', 'Evento']),
  titulo: texto(1, 120, 'Dê um título.'),
  descricao: z.string().trim().max(2000).nullable().optional(),
  data,
  series: SERIES.default([]),          // vazio = todas as séries
});
const esquemaLembrete = z.object({
  titulo: texto(1, 120, 'Dê um título.'),
  descricao: z.string().trim().max(2000).nullable().optional(),
  data,
});

const evento = (e) => ({ id: e.id, tipo: e.tipo, titulo: e.titulo, descricao: e.descricao, data: e.data, series: e.series, criadoEm: e.criado_em });
const lembrete = (l) => ({ id: l.id, titulo: l.titulo, descricao: l.descricao, data: l.data, criadoEm: l.criado_em });

export function criarRotasAgenda({ db, cfg, enviarPush }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });
  const soAdmin = exigirTipo('Administrador');
  const comoEu = (req, fn) => db.transacao(fn, { usuarioId: req.usuario.id });

  // ── eventos da escola ──
  r.get('/agenda/eventos', login, async (req, res) => {
    const q = validar(z.object({ de: data.optional(), ate: data.optional() }), req.query);
    const admin = req.usuario.tipo === 'Administrador';
    const { rows } = await db.query(
      `SELECT * FROM eventos_admin
        WHERE ($1::date IS NULL OR data >= $1) AND ($2::date IS NULL OR data <= $2)
          AND ($3 OR cardinality(series) = 0 OR ($4::text || 'º') = ANY (series))
        ORDER BY data, criado_em`,
      [q.de ?? null, q.ate ?? null, admin, req.usuario.serie ?? '']);
    res.json({ itens: rows.map(evento) });
  });

  // avisa quem é da série (best-effort: um push que falhe não desfaz o evento)
  async function avisarSerie(e) {
    const alvos = (await db.query(
      `SELECT id FROM usuarios WHERE status = 'ativo' AND excluido_em IS NULL
          AND (cardinality($1::text[]) = 0 OR (serie || 'º') = ANY ($1::text[]))`, [e.series])).rows;
    for (const { id } of alvos) {
      await enviarPush({
        usuarioId: id, tipo: 'evento_admin', titulo: `${e.tipo}: ${e.titulo}`, corpo: `Marcado para ${e.data.split('-').reverse().join('/')}`,
        dados: { eventoId: e.id }, tag: `agenda_${e.id}`,
      }).catch(err => console.error('push de evento:', err.message));
    }
  }

  r.post('/agenda/eventos', login, soAdmin, async (req, res) => {
    const d = validar(esquemaEvento, req.body);
    const e = (await db.query(
      `INSERT INTO eventos_admin (tipo, titulo, descricao, data, series, criado_por) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [d.tipo, d.titulo, d.descricao ?? null, d.data, d.series, req.usuario.id])).rows[0];
    await avisarSerie(e);
    res.status(201).json({ evento: evento(e) });
  });

  r.patch('/agenda/eventos/:id', login, soAdmin, async (req, res) => {
    const id = idDaRota(req);
    const d = validar(esquemaEvento.partial(), req.body);
    // só o que veio no corpo (o valor padrão de `series` não pode apagar as séries existentes)
    const campos = Object.keys(d).filter(k => d[k] !== undefined && req.body?.[k] !== undefined);
    const e = (await db.query(
      `UPDATE eventos_admin SET ${campos.length ? campos.map((k, i) => `${k} = $${i + 2}`).join(', ') : 'id = id'}
        WHERE id = $1 RETURNING *`, [id, ...campos.map(k => d[k])])).rows[0];
    if (!e) throw naoEncontrado();
    res.json({ evento: evento(e) });
  });

  r.delete('/agenda/eventos/:id', login, soAdmin, async (req, res) => {
    const id = idDaRota(req);
    if (!(await db.query(`DELETE FROM eventos_admin WHERE id = $1`, [id])).rowCount) throw naoEncontrado();
    res.status(204).end();
  });

  // ── lembretes pessoais (o banco só mostra os da própria pessoa) ──
  r.get('/agenda/lembretes', login, async (req, res) => {
    const { rows } = await comoEu(req, c => c.query(`SELECT * FROM lembretes ORDER BY data, criado_em`));
    res.json({ itens: rows.map(lembrete) });
  });

  r.post('/agenda/lembretes', login, async (req, res) => {
    const d = validar(esquemaLembrete, req.body);
    const l = (await comoEu(req, c => c.query(
      `INSERT INTO lembretes (usuario_id, data, titulo, descricao) VALUES ($1, $2, $3, $4) RETURNING *`,
      [req.usuario.id, d.data, d.titulo, d.descricao ?? null]))).rows[0];
    res.status(201).json({ lembrete: lembrete(l) });
  });

  r.patch('/agenda/lembretes/:id', login, async (req, res) => {
    const id = idDaRota(req);
    const d = validar(esquemaLembrete.partial(), req.body);
    const campos = Object.keys(d).filter(k => d[k] !== undefined);
    const l = (await comoEu(req, c => c.query(
      `UPDATE lembretes SET ${campos.length ? campos.map((k, i) => `${k} = $${i + 2}`).join(', ') : 'id = id'}
        WHERE id = $1 RETURNING *`, [id, ...campos.map(k => d[k])]))).rows[0];
    if (!l) throw naoEncontrado();
    res.json({ lembrete: lembrete(l) });
  });

  r.delete('/agenda/lembretes/:id', login, async (req, res) => {
    const id = idDaRota(req);
    if (!(await comoEu(req, c => c.query(`DELETE FROM lembretes WHERE id = $1`, [id]))).rowCount) throw naoEncontrado();
    res.status(204).end();
  });

  // ── avisos já dispensados (sincroniza entre aparelhos) ──
  r.get('/eu/notificacoes-vistas', login, async (req, res) => {
    const { rows } = await db.query(`SELECT chave FROM notificacoes_vistas WHERE usuario_id = $1`, [req.usuario.id]);
    res.json({ chaves: rows.map(x => x.chave) });
  });

  r.put('/eu/notificacoes-vistas/:chave', login, async (req, res) => {
    const chave = z.string().min(1).max(200).safeParse(req.params.chave);
    if (!chave.success) throw naoEncontrado();
    await db.query(`INSERT INTO notificacoes_vistas (usuario_id, chave) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [req.usuario.id, chave.data]);
    res.status(204).end();
  });

  return r;
}
