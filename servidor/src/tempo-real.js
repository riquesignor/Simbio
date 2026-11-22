import { WebSocketServer } from 'ws';
import { usuarioDoAcesso } from './seguranca.js';

// Tempo real (WebSocket) em /tempo-real. Substitui as "escutas ao vivo" do Firestore.
//
// Como o app conecta:
//   1) abre  ws(s)://API/tempo-real
//   2) manda { "tipo": "auth", "token": "<accessToken>" } em até 5 s (senão a conexão cai)
//   3) recebe { "tipo": "pronto" } e, depois, os eventos:
//        mensagem · mensagem_editada · mensagem_apagada · lida · digitando ·
//        conversas (algo mudou na lista: elo novo, grupo, convite) · elo_finalizado
//   O app pode mandar { "tipo": "digitando", "conversaId" } e { "tipo": "ping" }.
//
// O servidor só envia evento de conversa para quem é MEMBRO dela (consulta o banco).

const PRAZO_AUTH_MS = 5000;
const BATIMENTO_MS = 30_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function criarTempoReal({ db, cfg }) {
  const conexoes = new Map();            // usuarioId -> Set<WebSocket>
  let wss = null;
  let batimento = null;

  const enviar = (ws, evento) => { if (ws.readyState === 1) ws.send(JSON.stringify(evento)); };

  function emitir(usuarioIds, evento) {
    for (const id of new Set(usuarioIds)) for (const ws of conexoes.get(id) ?? []) enviar(ws, evento);
  }

  const membrosDe = async (conversaId) =>
    (await db.transacao(c => c.query(`SELECT usuario_id FROM conversa_membros WHERE conversa_id = $1`, [conversaId]), { sistema: true }))
      .rows.map(r => r.usuario_id);

  async function paraConversa(conversaId, evento, excetoId = null) {
    if (!wss) return;
    const membros = (await membrosDe(conversaId)).filter(id => id !== excetoId);
    emitir(membros, { ...evento, conversaId });
  }

  async function presenca(usuarioId, online) {
    await db.query(`UPDATE usuarios SET online = $2, ultimo_ping = now() WHERE id = $1`, [usuarioId, online]).catch(() => {});
  }

  function anexar(servidorHttp) {
    wss = new WebSocketServer({ server: servidorHttp, path: '/tempo-real', maxPayload: 4096 });

    wss.on('connection', (ws) => {
      ws.vivo = true;
      ws.on('pong', () => { ws.vivo = true; });
      const prazo = setTimeout(() => ws.close(4001, 'auth'), PRAZO_AUTH_MS);

      ws.on('message', async (bruto) => {
        let msg;
        try { msg = JSON.parse(bruto.toString()); } catch { return ws.close(4000, 'json'); }

        if (!ws.usuarioId) {
          if (msg?.tipo !== 'auth' || typeof msg.token !== 'string') return ws.close(4001, 'auth');
          const id = await usuarioDoAcesso(cfg, msg.token);
          const ativo = id && (await db.query(`SELECT 1 FROM usuarios WHERE id = $1 AND status = 'ativo' AND excluido_em IS NULL`, [id])).rowCount;
          if (!ativo) return ws.close(4001, 'auth');
          clearTimeout(prazo);
          ws.usuarioId = id;
          if (!conexoes.has(id)) conexoes.set(id, new Set());
          conexoes.get(id).add(ws);
          await presenca(id, true);
          return enviar(ws, { tipo: 'pronto' });
        }

        if (msg?.tipo === 'ping') { presenca(ws.usuarioId, true); return enviar(ws, { tipo: 'pong' }); }   // mantém "online"
        if (msg?.tipo === 'digitando' && UUID.test(String(msg.conversaId))) {
          const membros = await membrosDe(msg.conversaId).catch(() => []);
          if (membros.includes(ws.usuarioId)) {            // só membro avisa que está digitando
            emitir(membros.filter(id => id !== ws.usuarioId), { tipo: 'digitando', conversaId: msg.conversaId, usuarioId: ws.usuarioId });
          }
        }
      });

      ws.on('close', () => {
        clearTimeout(prazo);
        const id = ws.usuarioId;
        if (!id) return;
        const set = conexoes.get(id);
        set?.delete(ws);
        if (set && set.size === 0) { conexoes.delete(id); presenca(id, false); }
      });
    });

    // derruba conexões mortas (celular que perdeu sinal sem avisar)
    batimento = setInterval(() => {
      for (const ws of wss.clients) {
        if (!ws.vivo) { ws.terminate(); continue; }
        ws.vivo = false;
        ws.ping();
      }
    }, BATIMENTO_MS);
    batimento.unref?.();
  }

  function fechar() {
    clearInterval(batimento);
    for (const ws of wss?.clients ?? []) ws.terminate();
    wss?.close();
  }

  return { anexar, emitir, paraConversa, fechar, conectados: (id) => conexoes.get(id)?.size ?? 0 };
}
