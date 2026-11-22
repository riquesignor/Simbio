import { Router } from 'express';
import { z } from 'zod';
import { exigirLogin } from '../auth.js';
import { validar, idDaRota, naoEncontrado, proibido, invalido, conflito, limite, uuid } from './comum.js';

// Conversas (1:1 e grupos) e mensagens. O banco (RLS) só deixa ver/escrever quem é membro.
//
//   GET    /conversas                         minhas conversas, com prévia e não lidas
//   POST   /conversas/diretas { outroId }     abre (ou reaproveita) a conversa com alguém com quem tive elo
//   GET    /conversas/:id                     detalhes e participantes
//   GET    /conversas/:id/mensagens?antes=&limite=
//   POST   /conversas/:id/mensagens           { tipo, conteudo?, arquivoId?, citacaoId?, encaminhada? }
//   POST   /conversas/:id/lida                marca como lida (✓✓ azul para quem enviou)
//   POST   /conversas/:id/limpar              esconde o histórico só para mim
//   DELETE /conversas/:id                     tira a conversa da minha lista
//   PUT    /conversas/:id/silenciar           { silenciada }
//   PATCH  /mensagens/:id                     editar (só texto, só o autor)
//   DELETE /mensagens/:id?para=todos|mim      apagar (para todos: só o autor, até 30 min)
//   PUT/DELETE /mensagens/:id/favorita · GET /eu/favoritas
//   POST   /mensagens/:id/denunciar           { motivo }

export const JANELA_APAGAR_PARA_TODOS_MIN = 30;
export const MOTIVOS_DENUNCIA = ['Ofensa ou assédio', 'Conteúdo impróprio', 'Spam', 'Cola ou fraude em atividade', 'Outro'];

const TEXTO_DO_TIPO = { imagem: '📷 Foto', video: '🎥 Vídeo', documento: '📄 Documento' };
const MIME_DO_TIPO = { imagem: /^image\//, video: /^video\//, documento: /^application\// };

// Mensagem do sistema ("Vocês criaram um elo!", "Ana entrou no grupo").
// Liga o modo sistema na transação: chame no FIM, depois de todas as checagens.
export async function mensagemSistema(c, conversaId, texto) {
  await c.query(`SELECT set_config('app.sistema', 'on', true)`);
  return (await c.query(
    `INSERT INTO mensagens (conversa_id, remetente_id, tipo, conteudo) VALUES ($1, NULL, 'sistema', $2) RETURNING id, criada_em`,
    [conversaId, texto])).rows[0];
}

// A conversa direta de um par (uma só por par), criando se não existir
export async function conversaDireta(c, eu, outro) {
  const [a, b] = [eu, outro].sort();
  let id = (await c.query(`SELECT id FROM conversas WHERE tipo = 'direta' AND par_a = $1 AND par_b = $2`, [a, b])).rows[0]?.id;
  if (!id) {
    id = (await c.query(`INSERT INTO conversas (tipo, par_a, par_b, criado_por) VALUES ('direta', $1, $2, $3) RETURNING id`, [a, b, eu])).rows[0].id;
  }
  await c.query(`INSERT INTO conversa_membros (conversa_id, usuario_id) VALUES ($1, $2), ($1, $3) ON CONFLICT DO NOTHING`, [id, eu, outro]);
  return id;
}

const SELECT_MSG = `
  SELECT m.id, m.conversa_id, m.remetente_id, m.tipo, m.conteudo, m.arquivo_id, m.encaminhada, m.editada_em,
         m.apagada_para_todos_em, m.criada_em,
         q.id AS cit_id, q.tipo AS cit_tipo, q.conteudo AS cit_conteudo, q.remetente_id AS cit_remetente, q.apagada_para_todos_em AS cit_apagada,
         EXISTS (SELECT 1 FROM mensagens_favoritas f WHERE f.mensagem_id = m.id AND f.usuario_id = $1) AS favorita
    FROM mensagens m LEFT JOIN mensagens q ON q.id = m.citacao_id`;

export const formatarMensagem = (m) => {
  const apagada = !!m.apagada_para_todos_em;
  return {
    id: Number(m.id), conversaId: m.conversa_id, remetenteId: m.remetente_id, tipo: m.tipo,
    conteudo: apagada ? null : m.conteudo, arquivoId: apagada ? null : m.arquivo_id,
    encaminhada: m.encaminhada, editadaEm: m.editada_em, apagada, criadaEm: m.criada_em, favorita: !!m.favorita,
    citacao: m.cit_id ? {
      id: Number(m.cit_id), tipo: m.cit_tipo, remetenteId: m.cit_remetente,
      conteudo: m.cit_apagada ? null : (m.cit_conteudo ?? TEXTO_DO_TIPO[m.cit_tipo] ?? null)?.slice(0, 140),
    } : null,
  };
};

// Push de mensagem: UM aviso por conversa, com a lista do que a pessoa ainda não leu
// (a notificação nova substitui a anterior no celular, pela tag).
export async function notificarMensagem({ db, enviarPush }, conversaId, remetenteId) {
  const { conversa, alvos } = await db.transacao(async (c) => ({
    conversa: (await c.query(`SELECT tipo, nome FROM conversas WHERE id = $1`, [conversaId])).rows[0],
    alvos: (await c.query(
      `SELECT cm.usuario_id, greatest(cm.lida_ate, cm.oculta_em, cm.limpa_em) AS corte
         FROM conversa_membros cm WHERE cm.conversa_id = $1 AND cm.usuario_id <> $2 AND NOT cm.silenciada`,
      [conversaId, remetenteId])).rows,
  }), { sistema: true });
  if (!conversa) return;
  const remetente = (await db.query(`SELECT nome_completo FROM usuarios WHERE id = $1`, [remetenteId])).rows[0]?.nome_completo ?? 'Alguém';
  const grupo = conversa.tipo === 'grupo';

  for (const alvo of alvos) {
    const { rows } = await db.transacao(c => c.query(
      `SELECT m.tipo, m.conteudo, u.nome_completo FROM mensagens m JOIN usuarios u ON u.id = m.remetente_id
        WHERE m.conversa_id = $1 AND m.remetente_id <> $2 AND m.apagada_para_todos_em IS NULL
          AND ($3::timestamptz IS NULL OR m.criada_em > $3)
        ORDER BY m.criada_em DESC, m.id DESC LIMIT 30`, [conversaId, alvo.usuario_id, alvo.corte]), { sistema: true });
    if (!rows.length) continue;
    const linhas = rows.reverse().map(m => {
      const t = m.tipo === 'texto' ? m.conteudo.slice(0, 140) : (TEXTO_DO_TIPO[m.tipo] ?? '');
      return grupo ? `${m.nome_completo.split(' ')[0]}: ${t}` : t;
    });
    const ultimas = linhas.slice(-5);
    const antes = linhas.length - ultimas.length;
    const base = grupo ? conversa.nome : remetente;
    await enviarPush({
      usuarioId: alvo.usuario_id, tipo: grupo ? 'mensagem_grupo' : 'mensagem',
      titulo: linhas.length > 1 ? `${base} · ${linhas.length} mensagens` : base,
      corpo: ((antes > 0 ? `+${antes} anterior${antes > 1 ? 'es' : ''}\n` : '') + ultimas.join('\n')).slice(0, 400),
      dados: { conversaId }, tag: `${grupo ? 'grupo' : 'chat'}_${conversaId}`,
    }).catch(e => console.error('push de mensagem:', e.message));
  }
}

const esquemaMensagem = z.object({
  tipo: z.enum(['texto', 'imagem', 'video', 'documento']).default('texto'),
  conteudo: z.string().trim().max(4000).optional(),
  arquivoId: uuid.optional(),
  citacaoId: z.number().int().positive().optional(),
  encaminhada: z.boolean().default(false),
});

export function criarRotasConversas({ db, cfg, enviarPush, tempoReal }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });
  const comoEu = (req, fn) => db.transacao(fn, { usuarioId: req.usuario.id });

  const membro = async (c, conversaId, eu) => {
    const m = (await c.query(`SELECT * FROM conversa_membros WHERE conversa_id = $1 AND usuario_id = $2`, [conversaId, eu])).rows[0];
    if (!m) throw naoEncontrado('Conversa não encontrada.');
    return m;
  };
  const mensagemVisivel = async (c, id, eu) => {
    const m = (await c.query(`${SELECT_MSG} WHERE m.id = $2`, [eu, id])).rows[0];
    if (!m) throw naoEncontrado('Mensagem não encontrada.');
    return m;
  };

  r.get('/conversas', login, async (req, res) => {
    const { rows } = await comoEu(req, c => c.query(
      `SELECT c.id, c.tipo, c.nome, c.descricao, c.foto_id, c.ultima_mensagem_em, c.criado_em,
              cm.silenciada, cm.papel, cm.lida_ate,
              outro.id AS outro_id, outro.nome_completo AS outro_nome, outro.foto_id AS outro_foto,
              (outro.online AND outro.mostrar_status_online AND outro.ultimo_ping > now() - interval '150 seconds') AS outro_online,
              ult.id AS ult_id, ult.tipo AS ult_tipo, ult.conteudo AS ult_conteudo, ult.remetente_id AS ult_remetente,
              ult.criada_em AS ult_em, ult.apagada_para_todos_em AS ult_apagada,
              nl.n AS nao_lidas,
              (SELECT count(*) FROM conversa_membros x WHERE x.conversa_id = c.id) AS n_membros,
              (SELECT json_build_object('id', e.id, 'finalizado', e.finalizado_em IS NOT NULL, 'souAluno', e.aluno_id = $1)
                 FROM elos e WHERE e.conversa_id = c.id ORDER BY e.criado_em DESC LIMIT 1) AS elo
         FROM conversa_membros cm
         JOIN conversas c ON c.id = cm.conversa_id
         LEFT JOIN LATERAL (
           SELECT u.* FROM conversa_membros o JOIN usuarios u ON u.id = o.usuario_id
            WHERE c.tipo = 'direta' AND o.conversa_id = c.id AND o.usuario_id <> $1 LIMIT 1) outro ON true
         LEFT JOIN LATERAL (
           SELECT m.* FROM mensagens m
            WHERE m.conversa_id = c.id
              AND m.criada_em > coalesce(greatest(cm.oculta_em, cm.limpa_em), '-infinity')
              AND NOT EXISTS (SELECT 1 FROM mensagens_ocultas mo WHERE mo.mensagem_id = m.id AND mo.usuario_id = $1)
            ORDER BY m.criada_em DESC, m.id DESC LIMIT 1) ult ON true
         LEFT JOIN LATERAL (
           SELECT count(*) AS n FROM mensagens m
            WHERE m.conversa_id = c.id AND m.remetente_id IS NOT NULL AND m.remetente_id <> $1
              AND m.apagada_para_todos_em IS NULL
              AND m.criada_em > coalesce(greatest(cm.lida_ate, cm.oculta_em, cm.limpa_em), '-infinity')) nl ON true
        WHERE cm.usuario_id = $1 AND (cm.oculta_em IS NULL OR c.ultima_mensagem_em > cm.oculta_em)
        ORDER BY coalesce(c.ultima_mensagem_em, c.criado_em) DESC`, [req.usuario.id]));
    res.json({
      itens: rows.map(x => ({
        id: x.id, tipo: x.tipo, silenciada: x.silenciada, souAdmin: x.papel === 'admin', naoLidas: Number(x.nao_lidas),
        membros: Number(x.n_membros),
        nome: x.tipo === 'grupo' ? x.nome : x.outro_nome, fotoId: x.tipo === 'grupo' ? x.foto_id : x.outro_foto,
        outro: x.tipo === 'direta' && x.outro_id ? { id: x.outro_id, nome: x.outro_nome, fotoId: x.outro_foto, online: !!x.outro_online } : null,
        elo: x.elo,
        ultimaMensagem: x.ult_id ? {
          id: Number(x.ult_id), tipo: x.ult_tipo, remetenteId: x.ult_remetente, criadaEm: x.ult_em, apagada: !!x.ult_apagada,
          previa: x.ult_apagada ? 'Mensagem apagada' : (x.ult_tipo === 'texto' || x.ult_tipo === 'sistema' ? x.ult_conteudo : TEXTO_DO_TIPO[x.ult_tipo]),
        } : null,
        atualizadaEm: x.ultima_mensagem_em ?? x.criado_em,
      })),
    });
  });

  r.post('/conversas/diretas', login, async (req, res) => {
    const { outroId } = validar(z.object({ outroId: uuid }), req.body);
    if (outroId === req.usuario.id) throw invalido('mesma_pessoa', 'Não dá para conversar com você mesmo.');
    const id = await comoEu(req, async (c) => {
      // só com quem tem (ou teve) elo: evita mensagem de desconhecido
      const [a, b] = [req.usuario.id, outroId].sort();
      if (!(await c.query(`SELECT 1 FROM elos WHERE usuario_a = $1 AND usuario_b = $2`, [a, b])).rowCount) {
        throw proibido('Vocês precisam de um elo para conversar.');
      }
      return conversaDireta(c, req.usuario.id, outroId);
    });
    res.status(201).json({ conversaId: id });
  });

  r.get('/conversas/:id', login, async (req, res) => {
    const id = idDaRota(req);
    const dados = await comoEu(req, async (c) => {
      const eu = await membro(c, id, req.usuario.id);
      const conversa = (await c.query(`SELECT c.*, m.nome AS materia FROM conversas c LEFT JOIN materias m ON m.id = c.materia_id WHERE c.id = $1`, [id])).rows[0];
      const membros = (await c.query(
        `SELECT u.id, u.nome_completo, u.foto_id, cm.papel, cm.lida_ate, cm.entrou_em,
                (u.online AND u.mostrar_status_online AND u.ultimo_ping > now() - interval '150 seconds') AS online
           FROM conversa_membros cm JOIN usuarios u ON u.id = cm.usuario_id
          WHERE cm.conversa_id = $1 ORDER BY cm.entrou_em`, [id])).rows;
      const banidos = eu.papel === 'admin'
        ? (await c.query(`SELECT u.id, u.nome_completo FROM conversa_banidos b JOIN usuarios u ON u.id = b.usuario_id WHERE b.conversa_id = $1`, [id])).rows
        : [];
      return { eu, conversa, membros, banidos };
    });
    res.json({
      conversa: {
        id, tipo: dados.conversa.tipo, nome: dados.conversa.nome, descricao: dados.conversa.descricao,
        fotoId: dados.conversa.foto_id, materia: dados.conversa.materia, criadoPor: dados.conversa.criado_por,
      },
      eu: { papel: dados.eu.papel, silenciada: dados.eu.silenciada, lidaAte: dados.eu.lida_ate },
      membros: dados.membros.map(m => ({ id: m.id, nome: m.nome_completo, fotoId: m.foto_id, papel: m.papel, lidaAte: m.lida_ate, online: !!m.online })),
      banidos: dados.banidos.map(b => ({ id: b.id, nome: b.nome_completo })),
    });
  });

  r.get('/conversas/:id/mensagens', login, async (req, res) => {
    const id = idDaRota(req);
    const q = validar(z.object({ antes: z.coerce.number().int().positive().optional(), limite: limite(50, 100) }), req.query);
    const rows = await comoEu(req, async (c) => {
      const eu = await membro(c, id, req.usuario.id);
      const corte = [eu.oculta_em, eu.limpa_em].filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0] ?? null;
      return (await c.query(
        `${SELECT_MSG}
          WHERE m.conversa_id = $2 AND ($3::bigint IS NULL OR m.id < $3)
            AND ($4::timestamptz IS NULL OR m.criada_em > $4)
            AND NOT EXISTS (SELECT 1 FROM mensagens_ocultas mo WHERE mo.mensagem_id = m.id AND mo.usuario_id = $1)
          ORDER BY m.id DESC LIMIT $5`, [req.usuario.id, id, q.antes ?? null, corte, q.limite])).rows;
    });
    const itens = rows.reverse().map(formatarMensagem);   // mais antiga primeiro
    res.json({ itens, maisAntigas: rows.length === q.limite ? itens[0].id : null });
  });

  r.post('/conversas/:id/mensagens', login, async (req, res) => {
    const id = idDaRota(req);
    const d = validar(esquemaMensagem, req.body);
    if (d.tipo === 'texto' && !d.conteudo) throw invalido('mensagem_vazia', 'Escreva a mensagem.');
    if (d.tipo !== 'texto' && !d.arquivoId) throw invalido('falta_arquivo', 'Envie o arquivo antes.');

    const mensagem = await comoEu(req, async (c) => {
      await membro(c, id, req.usuario.id);
      if (d.arquivoId) {
        const a = (await c.query(`SELECT mime FROM arquivos WHERE id = $1 AND dono_id = $2`, [d.arquivoId, req.usuario.id])).rows[0];
        if (!a || !MIME_DO_TIPO[d.tipo].test(a.mime)) throw invalido('arquivo_invalido', 'Arquivo inválido para este tipo de mensagem.');
      }
      if (d.citacaoId && !(await c.query(`SELECT 1 FROM mensagens WHERE id = $1 AND conversa_id = $2`, [d.citacaoId, id])).rowCount) {
        throw invalido('citacao_invalida', 'A mensagem respondida não é desta conversa.');
      }
      const { id: mid } = (await c.query(
        `INSERT INTO mensagens (conversa_id, remetente_id, tipo, conteudo, arquivo_id, citacao_id, encaminhada)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [id, req.usuario.id, d.tipo, d.tipo === 'texto' ? d.conteudo : (d.conteudo || null), d.arquivoId ?? null, d.citacaoId ?? null, d.encaminhada])).rows[0];
      // quem envia já "leu" até aqui
      await c.query(`UPDATE conversa_membros SET lida_ate = now() WHERE conversa_id = $1 AND usuario_id = $2`, [id, req.usuario.id]);
      return formatarMensagem((await c.query(`${SELECT_MSG} WHERE m.id = $2`, [req.usuario.id, mid])).rows[0]);
    });

    res.status(201).json({ mensagem });
    // depois de responder: tempo real e push (não atrasam quem enviou)
    tempoReal.paraConversa(id, { tipo: 'mensagem', mensagem: { ...mensagem, favorita: false } }).catch(e => console.error('tempo real:', e.message));
    await notificarMensagem({ db, enviarPush }, id, req.usuario.id).catch(e => console.error('push de mensagem:', e.message));
  });

  r.post('/conversas/:id/lida', login, async (req, res) => {
    const id = idDaRota(req);
    const lidaAte = await comoEu(req, async (c) => {
      await membro(c, id, req.usuario.id);
      return (await c.query(`UPDATE conversa_membros SET lida_ate = now() WHERE conversa_id = $1 AND usuario_id = $2 RETURNING lida_ate`,
        [id, req.usuario.id])).rows[0].lida_ate;
    });
    tempoReal.paraConversa(id, { tipo: 'lida', usuarioId: req.usuario.id, lidaAte }, req.usuario.id).catch(() => {});
    res.json({ lidaAte });
  });

  const marcarCorte = (coluna) => async (req, res) => {
    const id = idDaRota(req);
    await comoEu(req, async (c) => {
      await membro(c, id, req.usuario.id);
      await c.query(`UPDATE conversa_membros SET ${coluna} = now() WHERE conversa_id = $1 AND usuario_id = $2`, [id, req.usuario.id]);
      await c.query(`SELECT faxinar_conversa($1)`, [id]);     // se todos já esconderam, apaga de vez
    });
    res.status(204).end();
  };
  r.post('/conversas/:id/limpar', login, marcarCorte('limpa_em'));
  r.delete('/conversas/:id', login, marcarCorte('oculta_em'));

  r.put('/conversas/:id/silenciar', login, async (req, res) => {
    const id = idDaRota(req);
    const { silenciada } = validar(z.object({ silenciada: z.boolean() }), req.body);
    await comoEu(req, async (c) => {
      await membro(c, id, req.usuario.id);
      await c.query(`UPDATE conversa_membros SET silenciada = $3 WHERE conversa_id = $1 AND usuario_id = $2`, [id, req.usuario.id, silenciada]);
    });
    res.json({ silenciada });
  });

  // ── mensagem individual ──
  const idMensagem = (req) => {
    const n = Number(req.params.id);
    if (!Number.isSafeInteger(n) || n <= 0) throw naoEncontrado();
    return n;
  };

  r.patch('/mensagens/:id', login, async (req, res) => {
    const id = idMensagem(req);
    const { conteudo } = validar(z.object({ conteudo: z.string().trim().min(1, 'Escreva a mensagem.').max(4000) }), req.body);
    const m = await comoEu(req, async (c) => {
      const atual = await mensagemVisivel(c, id, req.usuario.id);
      if (atual.remetente_id !== req.usuario.id || atual.tipo !== 'texto' || atual.apagada_para_todos_em) {
        throw proibido('Só dá para editar as suas mensagens de texto.');
      }
      await c.query(`UPDATE mensagens SET conteudo = $2, editada_em = now() WHERE id = $1`, [id, conteudo]);
      return formatarMensagem(await mensagemVisivel(c, id, req.usuario.id));
    });
    tempoReal.paraConversa(m.conversaId, { tipo: 'mensagem_editada', mensagem: { ...m, favorita: false } }).catch(() => {});
    res.json({ mensagem: m });
  });

  r.delete('/mensagens/:id', login, async (req, res) => {
    const id = idMensagem(req);
    const paraTodos = req.query.para === 'todos';
    const conversaId = await comoEu(req, async (c) => {
      const atual = await mensagemVisivel(c, id, req.usuario.id);
      if (!paraTodos) {
        await c.query(`INSERT INTO mensagens_ocultas (mensagem_id, usuario_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, req.usuario.id]);
        return null;
      }
      const prazo = (await c.query(`SELECT criada_em > now() - make_interval(mins => $2) AS ok FROM mensagens WHERE id = $1`,
        [id, JANELA_APAGAR_PARA_TODOS_MIN])).rows[0].ok;
      if (atual.remetente_id !== req.usuario.id) throw proibido('Só quem enviou apaga para todos.');
      if (atual.apagada_para_todos_em) return atual.conversa_id;
      if (!prazo) throw proibido(`Só dá para apagar para todos até ${JANELA_APAGAR_PARA_TODOS_MIN} minutos depois de enviar.`);
      await c.query(`UPDATE mensagens SET apagada_para_todos_em = now(), conteudo = NULL, arquivo_id = NULL WHERE id = $1`, [id]);
      return atual.conversa_id;
    });
    if (conversaId) tempoReal.paraConversa(conversaId, { tipo: 'mensagem_apagada', mensagemId: id }).catch(() => {});
    res.status(204).end();
  });

  r.put('/mensagens/:id/favorita', login, async (req, res) => {
    const id = idMensagem(req);
    await comoEu(req, async (c) => {
      await mensagemVisivel(c, id, req.usuario.id);
      await c.query(`INSERT INTO mensagens_favoritas (usuario_id, mensagem_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [req.usuario.id, id]);
    });
    res.status(204).end();
  });
  r.delete('/mensagens/:id/favorita', login, async (req, res) => {
    const id = idMensagem(req);
    await comoEu(req, c => c.query(`DELETE FROM mensagens_favoritas WHERE usuario_id = $1 AND mensagem_id = $2`, [req.usuario.id, id]));
    res.status(204).end();
  });
  r.get('/eu/favoritas', login, async (req, res) => {
    const { rows } = await comoEu(req, c => c.query(
      `${SELECT_MSG} JOIN mensagens_favoritas f2 ON f2.mensagem_id = m.id AND f2.usuario_id = $1
        WHERE m.apagada_para_todos_em IS NULL ORDER BY f2.criada_em DESC LIMIT 200`, [req.usuario.id]));
    res.json({ itens: rows.map(formatarMensagem) });
  });

  r.post('/mensagens/:id/denunciar', login, async (req, res) => {
    const id = idMensagem(req);
    const { motivo } = validar(z.object({ motivo: z.enum(MOTIVOS_DENUNCIA) }), req.body);
    await comoEu(req, async (c) => {
      const m = await mensagemVisivel(c, id, req.usuario.id);
      if (!m.remetente_id || m.remetente_id === req.usuario.id) throw invalido('nao_denunciavel', 'Esta mensagem não pode ser denunciada.');
      try {
        // guarda uma CÓPIA do texto: o administrador analisa sem ler a conversa
        await c.query(
          `INSERT INTO denuncias (mensagem_id, conversa_id, denunciante_id, autor_id, motivo, conteudo_copia)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [id, m.conversa_id, req.usuario.id, m.remetente_id, motivo, m.apagada_para_todos_em ? null : (m.conteudo ?? TEXTO_DO_TIPO[m.tipo])]);
      } catch (e) {
        if (e.code === '23505') throw conflito('ja_denunciada', 'Você já denunciou esta mensagem.');
        throw e;
      }
    });
    res.status(201).json({ mensagem: 'Denúncia enviada. Obrigado por avisar.' });
  });

  return r;
}
