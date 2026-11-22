import { Router } from 'express';
import { z } from 'zod';
import { exigirLogin } from '../auth.js';
import { idsDeMaterias } from './perfil.js';
import { mensagemSistema } from './conversas.js';
import { validar, idDaRota, naoEncontrado, proibido, invalido, conflito, texto, uuid } from './comum.js';

// Grupos de estudo (até 8 pessoas) e convites. As mensagens usam as rotas de /conversas.
//
//   POST   /grupos                         { nome, descricao?, materia?, convidados? }
//   PATCH  /grupos/:id                     nome, descrição, foto, matéria (admin do grupo)
//   POST   /grupos/:id/convites            { paraIds }  (admin do grupo)
//   GET    /eu/convites                    convites pendentes para mim
//   POST   /convites/:id/responder         { aceitar }
//   POST   /grupos/:id/sair
//   POST   /grupos/:id/membros/:uid/remover  { banir? }   (admin do grupo)
//   POST   /grupos/:id/membros/:uid/promover            (admin do grupo)
//   DELETE /grupos/:id/banidos/:uid                     (admin do grupo)

export const MAX_MEMBROS_GRUPO = 8;

export function criarRotasGrupos({ db, cfg, enviarPush, tempoReal }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });
  const comoEu = (req, fn) => db.transacao(fn, { usuarioId: req.usuario.id });
  const primeiroNome = (req) => req.usuario.nome_completo.split(' ')[0];

  const grupoComoAdmin = async (c, id, eu) => {
    const m = (await c.query(
      `SELECT cm.papel, c.nome FROM conversa_membros cm JOIN conversas c ON c.id = cm.conversa_id
        WHERE cm.conversa_id = $1 AND cm.usuario_id = $2 AND c.tipo = 'grupo'`, [id, eu])).rows[0];
    if (!m) throw naoEncontrado('Grupo não encontrado.');
    if (m.papel !== 'admin') throw proibido('Só administradores do grupo podem fazer isso.');
    return m;
  };

  // convida (checa vaga, banimento, já ser membro); devolve quantos convites saíram
  async function convidar(c, grupoId, nomeGrupo, de, paraIds) {
    const ocupacao = Number((await c.query(
      `SELECT (SELECT count(*) FROM conversa_membros WHERE conversa_id = $1)
            + (SELECT count(*) FROM convites_grupo WHERE conversa_id = $1 AND status = 'pendente') AS n`, [grupoId])).rows[0].n);
    const vagas = MAX_MEMBROS_GRUPO - ocupacao;
    const validos = (await c.query(
      `SELECT u.id FROM usuarios u
        WHERE u.id = ANY ($2::text[]::uuid[]) AND u.id <> $3 AND u.status = 'ativo' AND u.excluido_em IS NULL
          AND NOT EXISTS (SELECT 1 FROM conversa_membros m WHERE m.conversa_id = $1 AND m.usuario_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM conversa_banidos b WHERE b.conversa_id = $1 AND b.usuario_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM convites_grupo g WHERE g.conversa_id = $1 AND g.para_id = u.id AND g.status = 'pendente')`,
      [grupoId, paraIds, de.id])).rows.map(x => x.id);
    if (validos.length > vagas) throw conflito('grupo_cheio', `O grupo tem no máximo ${MAX_MEMBROS_GRUPO} pessoas.`);
    for (const para of validos) {
      await c.query(`INSERT INTO convites_grupo (conversa_id, de_id, para_id) VALUES ($1, $2, $3)`, [grupoId, de.id, para]);
    }
    return { validos, nomeGrupo };
  }

  async function adicionarDiretos(c, grupoId, eu, ids) {
    if (!ids.length) return [];
    const diretos = (await c.query(
      `SELECT u.id FROM usuarios u
        WHERE u.id = ANY ($1::text[]::uuid[]) AND u.id <> $2 AND u.status = 'ativo' AND u.excluido_em IS NULL
          AND EXISTS (SELECT 1 FROM elos e WHERE e.usuario_a = least(u.id, $2) AND e.usuario_b = greatest(u.id, $2))
          AND NOT EXISTS (SELECT 1 FROM conversa_membros m WHERE m.conversa_id = $3 AND m.usuario_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM conversa_banidos b WHERE b.conversa_id = $3 AND b.usuario_id = u.id)`,
      [ids, eu, grupoId])).rows.map(x => x.id);
    const ocupacao = Number((await c.query(
      `SELECT (SELECT count(*) FROM conversa_membros WHERE conversa_id = $1)
            + (SELECT count(*) FROM convites_grupo WHERE conversa_id = $1 AND status = 'pendente') AS n`, [grupoId])).rows[0].n);
    if (ocupacao + diretos.length > MAX_MEMBROS_GRUPO) throw conflito('grupo_cheio', `O grupo tem no máximo ${MAX_MEMBROS_GRUPO} pessoas.`);
    for (const u of diretos) {
      await c.query(`INSERT INTO conversa_membros (conversa_id, usuario_id, papel) VALUES ($1, $2, 'membro')`, [grupoId, u]);
    }
    return diretos;
  }

  const avisarAdicionados = async (diretos, grupoId, nomeGrupo, deNome) => {
    for (const u of diretos) {
      await enviarPush({ usuarioId: u, tipo: 'grupo_adicionado', titulo: 'Novo grupo de estudo',
        corpo: `${deNome} te colocou em "${nomeGrupo}"`, dados: { grupoId }, tag: `grupo_${grupoId}` }).catch(() => {});
    }
    if (diretos.length) tempoReal.paraConversa(grupoId, { tipo: 'conversas' }).catch(() => {});
  };

  const avisarConvidados = async (validos, grupoId, nomeGrupo, deNome) => {
    for (const para of validos) {
      await enviarPush({
        usuarioId: para, tipo: 'convite_grupo', titulo: 'Convite para grupo de estudo',
        corpo: `${deNome} te convidou para "${nomeGrupo}"`, dados: { grupoId }, tag: `convite_grupo_${grupoId}`,
      }).catch(e => console.error('push de convite:', e.message));
      tempoReal.emitir([para], { tipo: 'conversas' });
    }
  };

  r.post('/grupos', login, async (req, res) => {
    const d = validar(z.object({
      nome: texto(1, 40, 'Dê um nome ao grupo.'),
      descricao: z.string().trim().max(200).nullable().optional(),
      materia: z.string().trim().max(60).nullable().optional(),
      convidados: z.array(uuid).max(MAX_MEMBROS_GRUPO - 1).default([]),
      membros: z.array(uuid).max(MAX_MEMBROS_GRUPO - 1).default([]),   // quem tem elo comigo entra direto
    }), req.body);
    if (new Set([...d.membros, ...d.convidados]).size > MAX_MEMBROS_GRUPO - 1) {
      throw conflito('grupo_cheio', `O grupo tem no máximo ${MAX_MEMBROS_GRUPO} pessoas.`);
    }
    const { id, validos, diretos } = await comoEu(req, async (c) => {
      const materiaId = d.materia ? (await idsDeMaterias(c, [d.materia]))[0] : null;
      const { id } = (await c.query(
        `INSERT INTO conversas (tipo, nome, descricao, materia_id, criado_por) VALUES ('grupo', $1, $2, $3, $4) RETURNING id`,
        [d.nome, d.descricao ?? null, materiaId, req.usuario.id])).rows[0];
      await c.query(`INSERT INTO conversa_membros (conversa_id, usuario_id, papel) VALUES ($1, $2, 'admin')`, [id, req.usuario.id]);
      // só entra direto quem tem (ou teve) elo comigo; os demais viram convite
      const diretos = await adicionarDiretos(c, id, req.usuario.id, d.membros);
      const resto = [...d.convidados, ...d.membros.filter(u => !diretos.includes(u))];
      const { validos } = await convidar(c, id, d.nome, { id: req.usuario.id }, resto);
      await mensagemSistema(c, id, `${primeiroNome(req)} criou o grupo`);
      return { id, validos, diretos };
    });
    await avisarConvidados(validos, id, d.nome, primeiroNome(req));
    await avisarAdicionados(diretos, id, d.nome, primeiroNome(req));
    res.status(201).json({ grupoId: id, convitesEnviados: validos.length, adicionados: diretos.length });
  });

  r.patch('/grupos/:id', login, async (req, res) => {
    const id = idDaRota(req);
    const d = validar(z.object({
      nome: texto(1, 40).optional(), descricao: z.string().trim().max(200).nullable().optional(),
      materia: z.string().trim().max(60).nullable().optional(), fotoId: uuid.nullable().optional(),
    }), req.body);
    await comoEu(req, async (c) => {
      await grupoComoAdmin(c, id, req.usuario.id);
      if (d.fotoId) {
        const a = (await c.query(`SELECT mime FROM arquivos WHERE id = $1 AND dono_id = $2`, [d.fotoId, req.usuario.id])).rows[0];
        if (!a?.mime.startsWith('image/')) throw invalido('arquivo_invalido', 'A foto precisa ser uma imagem sua.');
      }
      const sets = []; const vals = [id];
      const por = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
      if (d.nome !== undefined) por('nome', d.nome);
      if (d.descricao !== undefined) por('descricao', d.descricao);
      if (d.fotoId !== undefined) por('foto_id', d.fotoId);
      if (d.materia !== undefined) por('materia_id', d.materia ? (await idsDeMaterias(c, [d.materia]))[0] : null);
      if (sets.length) await c.query(`UPDATE conversas SET ${sets.join(', ')} WHERE id = $1`, vals);
    });
    tempoReal.paraConversa(id, { tipo: 'conversas' }).catch(() => {});
    res.status(204).end();
  });

  r.post('/grupos/:id/convites', login, async (req, res) => {
    const id = idDaRota(req);
    const d = validar(z.object({
      paraIds: z.array(uuid).max(MAX_MEMBROS_GRUPO).default([]),      // recebem convite
      membros: z.array(uuid).max(MAX_MEMBROS_GRUPO).default([]),      // elos do admin: entram direto
    }).refine(x => x.paraIds.length + x.membros.length > 0, 'Escolha alguém.'), req.body);
    const { validos, nomeGrupo, diretos } = await comoEu(req, async (c) => {
      const g = await grupoComoAdmin(c, id, req.usuario.id);
      const diretos = await adicionarDiretos(c, id, req.usuario.id, d.membros);
      const resto = [...d.paraIds, ...d.membros.filter(u => !diretos.includes(u))];
      const r = resto.length ? await convidar(c, id, g.nome, { id: req.usuario.id }, resto) : { validos: [], nomeGrupo: g.nome };
      if (diretos.length) await mensagemSistema(c, id, `${primeiroNome(req)} adicionou ${diretos.length === 1 ? 'uma pessoa' : `${diretos.length} pessoas`}`);
      return { ...r, nomeGrupo: g.nome, diretos };
    });
    await avisarConvidados(validos, id, nomeGrupo, primeiroNome(req));
    await avisarAdicionados(diretos, id, nomeGrupo, primeiroNome(req));
    res.status(201).json({ convitesEnviados: validos.length, adicionados: diretos.length });
  });

  r.get('/eu/convites', login, async (req, res) => {
    // quem foi convidado ainda não é membro, então o RLS esconderia o grupo: lê como sistema,
    // filtrando só os convites endereçados a mim
    const { rows } = await db.transacao((c) => c.query(
      `SELECT g.id, g.conversa_id, c.nome AS grupo, u.nome_completo AS de, g.criado_em
         FROM convites_grupo g JOIN conversas c ON c.id = g.conversa_id JOIN usuarios u ON u.id = g.de_id
        WHERE g.para_id = $1 AND g.status = 'pendente' ORDER BY g.criado_em DESC`, [req.usuario.id]), { sistema: true });
    res.json({ itens: rows.map(x => ({ id: x.id, grupoId: x.conversa_id, grupo: x.grupo, de: x.de, criadoEm: x.criado_em })) });
  });

  r.post('/convites/:id/responder', login, async (req, res) => {
    const id = idDaRota(req);
    const { aceitar } = validar(z.object({ aceitar: z.boolean() }), req.body);
    const convite = await comoEu(req, async (c) => {
      const cv = (await c.query(`SELECT * FROM convites_grupo WHERE id = $1 AND para_id = $2 AND status = 'pendente' FOR UPDATE`,
        [id, req.usuario.id])).rows[0];
      if (!cv) throw naoEncontrado('Convite não encontrado.');
      if (!aceitar) {
        await c.query(`UPDATE convites_grupo SET status = 'recusado', respondido_em = now() WHERE id = $1`, [id]);
        return null;
      }
      if ((await c.query(`SELECT 1 FROM conversa_banidos WHERE conversa_id = $1 AND usuario_id = $2`, [cv.conversa_id, req.usuario.id])).rowCount) {
        throw proibido('Você não pode entrar neste grupo.');
      }
      const membros = Number((await c.query(`SELECT count(*) AS n FROM conversa_membros WHERE conversa_id = $1`, [cv.conversa_id])).rows[0].n);
      if (membros >= MAX_MEMBROS_GRUPO) throw conflito('grupo_cheio', 'O grupo já está cheio.');
      await c.query(`UPDATE convites_grupo SET status = 'aceito', respondido_em = now() WHERE id = $1`, [id]);
      await c.query(`INSERT INTO conversa_membros (conversa_id, usuario_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [cv.conversa_id, req.usuario.id]);
      await mensagemSistema(c, cv.conversa_id, `${primeiroNome(req)} entrou no grupo`);
      return cv;
    });
    if (convite) {
      tempoReal.paraConversa(convite.conversa_id, { tipo: 'conversas' }).catch(() => {});
      const nome = (await db.query(`SELECT nome FROM conversas WHERE id = $1`, [convite.conversa_id])).rows[0]?.nome ?? 'Grupo';
      await enviarPush({
        usuarioId: convite.de_id, tipo: 'mensagem_grupo', titulo: nome,
        corpo: `${primeiroNome(req)} aceitou o convite e entrou no grupo`, dados: { conversaId: convite.conversa_id }, tag: `grupo_${convite.conversa_id}`,
      }).catch(() => {});
    }
    res.json({ aceito: !!convite, grupoId: convite?.conversa_id ?? null });
  });

  r.post('/grupos/:id/sair', login, async (req, res) => {
    const id = idDaRota(req);
    await comoEu(req, async (c) => {
      const eu = (await c.query(
        `SELECT cm.papel FROM conversa_membros cm JOIN conversas c ON c.id = cm.conversa_id
          WHERE cm.conversa_id = $1 AND cm.usuario_id = $2 AND c.tipo = 'grupo'`, [id, req.usuario.id])).rows[0];
      if (!eu) throw naoEncontrado('Grupo não encontrado.');
      const outros = (await c.query(
        `SELECT usuario_id, papel FROM conversa_membros WHERE conversa_id = $1 AND usuario_id <> $2 ORDER BY entrou_em`, [id, req.usuario.id])).rows;
      // último admin saindo: o participante mais antigo vira admin
      if (eu.papel === 'admin' && outros.length && !outros.some(o => o.papel === 'admin')) {
        await c.query(`UPDATE conversa_membros SET papel = 'admin' WHERE conversa_id = $1 AND usuario_id = $2`, [id, outros[0].usuario_id]);
      }
      await c.query(`UPDATE convites_grupo SET status = 'cancelado' WHERE conversa_id = $1 AND de_id = $2 AND status = 'pendente'`, [id, req.usuario.id]);
      if (outros.length) await mensagemSistema(c, id, `${primeiroNome(req)} saiu do grupo`);
      await c.query(`DELETE FROM conversa_membros WHERE conversa_id = $1 AND usuario_id = $2`, [id, req.usuario.id]);
      if (!outros.length) await c.query(`DELETE FROM conversas WHERE id = $1`, [id]);   // ninguém sobrou
    });
    tempoReal.paraConversa(id, { tipo: 'conversas' }).catch(() => {});
    res.status(204).end();
  });

  r.post('/grupos/:id/membros/:uid/remover', login, async (req, res) => {
    const id = idDaRota(req);
    const alvo = idDaRota(req, 'uid');
    const { banir } = validar(z.object({ banir: z.boolean().default(false) }), req.body);
    if (alvo === req.usuario.id) throw invalido('use_sair', 'Para sair, use "Sair do grupo".');
    await comoEu(req, async (c) => {
      await grupoComoAdmin(c, id, req.usuario.id);
      const nome = (await c.query(
        `SELECT u.nome_completo FROM conversa_membros m JOIN usuarios u ON u.id = m.usuario_id WHERE m.conversa_id = $1 AND m.usuario_id = $2`,
        [id, alvo])).rows[0]?.nome_completo;
      if (!nome) throw naoEncontrado('Essa pessoa não está no grupo.');
      await c.query(`DELETE FROM conversa_membros WHERE conversa_id = $1 AND usuario_id = $2`, [id, alvo]);
      if (banir) await c.query(`INSERT INTO conversa_banidos (conversa_id, usuario_id, banido_por) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [id, alvo, req.usuario.id]);
      await mensagemSistema(c, id, `${nome.split(' ')[0]} foi removido(a) do grupo`);
    });
    tempoReal.paraConversa(id, { tipo: 'conversas' }).catch(() => {});
    tempoReal.emitir([alvo], { tipo: 'conversas' });
    res.status(204).end();
  });

  r.post('/grupos/:id/membros/:uid/promover', login, async (req, res) => {
    const id = idDaRota(req);
    const alvo = idDaRota(req, 'uid');
    await comoEu(req, async (c) => {
      await grupoComoAdmin(c, id, req.usuario.id);
      const n = (await c.query(`UPDATE conversa_membros SET papel = 'admin' WHERE conversa_id = $1 AND usuario_id = $2`, [id, alvo])).rowCount;
      if (!n) throw naoEncontrado('Essa pessoa não está no grupo.');
    });
    tempoReal.paraConversa(id, { tipo: 'conversas' }).catch(() => {});
    res.status(204).end();
  });

  r.delete('/grupos/:id/banidos/:uid', login, async (req, res) => {
    const id = idDaRota(req);
    const alvo = idDaRota(req, 'uid');
    await comoEu(req, async (c) => {
      await grupoComoAdmin(c, id, req.usuario.id);
      await c.query(`DELETE FROM conversa_banidos WHERE conversa_id = $1 AND usuario_id = $2`, [id, alvo]);
    });
    res.status(204).end();
  });

  return r;
}
