import { Router } from 'express';
import { z } from 'zod';
import { exigirLogin } from '../auth.js';
import { calcularNivel } from '../gamificacao/regras.js';
import { validar, idDaRota, naoEncontrado, invalido, texto } from './comum.js';

// Perfil: o próprio (editar) e o de outras pessoas (respeitando a visibilidade).
//
//   GET   /materias                   lista de matérias
//   GET   /usuarios/:id               perfil de alguém
//   PATCH /eu                         nome, bio, papel, turma, privacidade
//   PUT   /eu/materias                o que ensino e o que quero aprender
//   GET   /eu/preferencias · PATCH    interruptores de notificação e série padrão da agenda
//   POST  /eu/presenca                "estou online" (o app chama a cada ~60 s)
//   DELETE /eu/presenca               "saí"

const ONLINE_SQL = `(u.online AND u.mostrar_status_online AND u.ultimo_ping > now() - interval '150 seconds')`;

// Monta o perfil que OUTRA pessoa vê. Visibilidade:
//   Público          → tudo
//   Apenas Contatos  → tudo só para quem tem (ou teve) elo com a pessoa
//   Privado          → só nome, foto e nível
// Quem olha o próprio perfil, ou é administrador, vê tudo.
export async function perfilVisto(c, alvoId, eu) {
  const u = (await c.query(
    `SELECT u.id, u.nome_completo, u.foto_id, u.tipo, u.papel_comunidade, u.bio, u.serie, u.curso, u.sala,
            u.xp_total, u.avaliacao_media, u.avaliacao_contagem, u.visibilidade, ${ONLINE_SQL} AS online
       FROM usuarios u
      WHERE u.id = $1 AND u.status = 'ativo' AND u.excluido_em IS NULL`, [alvoId])).rows[0];
  if (!u) return null;

  const basico = {
    id: u.id, nome: u.nome_completo, fotoId: u.foto_id, tipo: u.tipo,
    nivel: calcularNivel(u.xp_total),
    equipados: Object.fromEntries((await c.query(
      `SELECT ancora, cosmetico_id FROM usuario_equipados WHERE usuario_id = $1`, [u.id])).rows.map(r => [r.ancora, r.cosmetico_id])),
  };

  let completo = alvoId === eu.id || eu.tipo === 'Administrador' || u.visibilidade === 'Público';
  if (!completo && u.visibilidade === 'Apenas Contatos') {
    // RLS: a pessoa logada só enxerga os próprios elos
    completo = (await c.query(`SELECT 1 FROM elos WHERE $1 IN (usuario_a, usuario_b) LIMIT 1`, [alvoId])).rowCount > 0;
  }
  if (!completo) return { ...basico, restrito: true };

  const materias = (await c.query(
    `SELECT m.nome, um.uso FROM usuario_materias um JOIN materias m ON m.id = um.materia_id
      WHERE um.usuario_id = $1 ORDER BY m.nome`, [u.id])).rows;
  const medalhas = (await c.query(
    `SELECT m.id, m.nome, m.icone FROM usuario_medalhas um JOIN medalhas m ON m.id = um.medalha_id
      WHERE um.usuario_id = $1 AND um.visivel ORDER BY um.conquistada_em`, [u.id])).rows;

  return {
    ...basico, restrito: false,
    papel: u.papel_comunidade, bio: u.bio, serie: u.serie, curso: u.curso, sala: u.sala,
    xp: u.xp_total,
    avaliacaoMedia: u.avaliacao_media === null ? null : Number(u.avaliacao_media),
    ajudas: u.avaliacao_contagem,            // elos finalizados e avaliados como professor
    online: u.online,
    ensina: materias.filter(m => m.uso === 'ensinar').map(m => m.nome),
    aprende: materias.filter(m => m.uso === 'aprender').map(m => m.nome),
    medalhas,
  };
}

// Converte nomes de matéria em ids (recusa nome que não existe)
export async function idsDeMaterias(c, nomes) {
  if (!nomes.length) return [];
  // lower() dos dois lados: funciona com a coluna citext (Neon) ou text (cPanel, sem a extensão)
  const { rows } = await c.query(
    `SELECT id, nome FROM materias WHERE lower(nome::text) = ANY (SELECT lower(x) FROM unnest($1::text[]) x)`, [nomes]);
  if (rows.length !== new Set(nomes.map(n => n.toLowerCase())).size) throw invalido('materia_invalida', 'Matéria inexistente.');
  return rows.map(r => r.id);
}

const esquemaEu = z.object({
  nome: texto(2, 120).optional(),
  bio: z.string().trim().max(500, 'A bio tem no máximo 500 caracteres.').nullable().optional(),
  papel: z.enum(['aprender', 'ensinar']).optional(),
  serie: z.string().trim().max(10).nullable().optional(),
  curso: z.string().trim().max(40).nullable().optional(),
  sala: z.string().trim().max(10).nullable().optional(),
  visibilidade: z.enum(['Público', 'Apenas Contatos', 'Privado']).optional(),
  mostrarStatusOnline: z.boolean().optional(),
  visivelMatch: z.boolean().optional(),
});
const COLUNA = {
  nome: 'nome_completo', bio: 'bio', papel: 'papel_comunidade', serie: 'serie', curso: 'curso', sala: 'sala',
  visibilidade: 'visibilidade', mostrarStatusOnline: 'mostrar_status_online', visivelMatch: 'visivel_match',
};

const esquemaPrefs = z.object({
  geral: z.boolean(), avisos: z.boolean(), eventos: z.boolean(), match: z.boolean(),
  mensagens: z.boolean(), diario: z.boolean(), serieFiltro: z.string().trim().max(10).nullable(),
}).partial();

const prefsDe = (p) => ({
  geral: p.notif_geral, avisos: p.notif_avisos, eventos: p.notif_eventos, match: p.notif_match,
  mensagens: p.notif_mensagens, diario: p.notif_diario, serieFiltro: p.serie_filtro,
});

export function criarRotasPerfil({ db, cfg }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });

  r.get('/materias', login, async (_req, res) => {
    res.json({ materias: (await db.query(`SELECT nome, area FROM materias ORDER BY nome`)).rows });
  });

  // Busca de pessoas pelo nome (convidar para grupo). Só o básico, que todo perfil mostra.
  r.get('/usuarios', login, async (req, res) => {
    const busca = String(req.query.busca ?? '').trim().slice(0, 60);
    if (busca.length < 2) return res.json({ itens: [] });
    const termo = `%${busca.replace(/[%_\\]/g, ch => `\\${ch}`)}%`;
    const { rows } = await db.query(
      `SELECT id, nome_completo, foto_id FROM usuarios
        WHERE status = 'ativo' AND excluido_em IS NULL AND id <> $2 AND nome_completo ILIKE $1
        ORDER BY nome_completo LIMIT 20`, [termo, req.usuario.id]);
    res.json({ itens: rows.map(u => ({ id: u.id, nome: u.nome_completo, fotoId: u.foto_id })) });
  });

  r.get('/usuarios/:id', login, async (req, res) => {
    const id = idDaRota(req);
    const p = await db.transacao(c => perfilVisto(c, id, req.usuario), { usuarioId: req.usuario.id });
    if (!p) throw naoEncontrado();
    res.json({ usuario: p });
  });

  r.patch('/eu', login, async (req, res) => {
    const d = validar(esquemaEu, req.body);
    const campos = Object.keys(d).filter(k => d[k] !== undefined);
    if (campos.length) {
      const sets = campos.map((k, i) => `${COLUNA[k]} = $${i + 2}`).join(', ');
      await db.query(`UPDATE usuarios SET ${sets} WHERE id = $1`, [req.usuario.id, ...campos.map(k => d[k])]);
    }
    res.json({ usuario: await db.transacao(c => perfilVisto(c, req.usuario.id, req.usuario), { usuarioId: req.usuario.id }) });
  });

  r.put('/eu/materias', login, async (req, res) => {
    const lista = z.array(z.string().trim().min(1).max(60)).max(30).default([]);
    const d = validar(z.object({ ensina: lista, aprende: lista }), req.body);
    await db.transacao(async (c) => {
      const ensina = await idsDeMaterias(c, d.ensina);
      const aprende = await idsDeMaterias(c, d.aprende);
      await c.query(`DELETE FROM usuario_materias WHERE usuario_id = $1`, [req.usuario.id]);
      for (const [ids, uso] of [[ensina, 'ensinar'], [aprende, 'aprender']]) {
        if (ids.length) {
          await c.query(`INSERT INTO usuario_materias (usuario_id, materia_id, uso) SELECT $1, unnest($2::int[]), $3`,
            [req.usuario.id, ids, uso]);
        }
      }
    }, { usuarioId: req.usuario.id });
    res.json({ ensina: d.ensina, aprende: d.aprende });
  });

  r.get('/eu/preferencias', login, async (req, res) => {
    const p = (await db.query(
      `INSERT INTO usuario_preferencias (usuario_id) VALUES ($1)
       ON CONFLICT (usuario_id) DO UPDATE SET usuario_id = EXCLUDED.usuario_id RETURNING *`, [req.usuario.id])).rows[0];
    res.json({ preferencias: prefsDe(p) });
  });

  r.patch('/eu/preferencias', login, async (req, res) => {
    const d = validar(esquemaPrefs, req.body);
    const mapa = { geral: 'notif_geral', avisos: 'notif_avisos', eventos: 'notif_eventos', match: 'notif_match',
      mensagens: 'notif_mensagens', diario: 'notif_diario', serieFiltro: 'serie_filtro' };
    const campos = Object.keys(d).filter(k => d[k] !== undefined);
    await db.query(`INSERT INTO usuario_preferencias (usuario_id) VALUES ($1) ON CONFLICT DO NOTHING`, [req.usuario.id]);
    if (campos.length) {
      await db.query(`UPDATE usuario_preferencias SET ${campos.map((k, i) => `${mapa[k]} = $${i + 2}`).join(', ')} WHERE usuario_id = $1`,
        [req.usuario.id, ...campos.map(k => d[k])]);
    }
    const p = (await db.query(`SELECT * FROM usuario_preferencias WHERE usuario_id = $1`, [req.usuario.id])).rows[0];
    res.json({ preferencias: prefsDe(p) });
  });

  r.post('/eu/presenca', login, async (req, res) => {
    await db.query(`UPDATE usuarios SET online = true, ultimo_ping = now() WHERE id = $1`, [req.usuario.id]);
    res.status(204).end();
  });
  r.delete('/eu/presenca', login, async (req, res) => {
    await db.query(`UPDATE usuarios SET online = false WHERE id = $1`, [req.usuario.id]);
    res.status(204).end();
  });

  return r;
}
