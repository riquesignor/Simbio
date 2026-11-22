import { API_URL } from './config';
import { sessao } from './sessao';
import { renovarSessao } from './cliente';
import type { Mensagem } from './conversas';

// Tempo real (substitui os onSnapshot do chat). UMA conexão para o app inteiro.
//
//   const parar = tempoReal.ouvir(ev => {
//     if (ev.tipo === 'mensagem' && ev.conversaId === conversaAberta) setMsgs(m => [...m, ev.mensagem]);
//   });
//   // ao sair da tela: parar()
//
// Chame tempoReal.conectar() depois do login e tempoReal.desconectar() no "sair".
// A conexão volta sozinha se cair (internet, servidor reiniciando, app em segundo plano).
// Ao reconectar, chega um { tipo: 'pronto' }: recarregue a tela aberta para pegar o que perdeu.

export type EventoTempoReal =
  | { tipo: 'pronto' } | { tipo: 'pong' }
  | { tipo: 'desconectado' }                                                      // "sair" da conta
  | { tipo: 'mensagem'; conversaId: string; mensagem: Mensagem }
  | { tipo: 'mensagem_editada'; conversaId: string; mensagem: Mensagem }
  | { tipo: 'mensagem_apagada'; conversaId: string; mensagemId: number }
  | { tipo: 'lida'; conversaId: string; usuarioId: string; lidaAte: string }       // ✓✓ azul
  | { tipo: 'digitando'; conversaId: string; usuarioId: string }
  | { tipo: 'conversas'; conversaId?: string }                                     // algo mudou na lista: recarregue
  | { tipo: 'elo_finalizado'; conversaId: string; eloId: string };

type Ouvinte = (ev: EventoTempoReal) => void;

const ouvintes = new Set<Ouvinte>();
let ws: WebSocket | null = null;
let ligado = false;
let tentativas = 0;
let relogio: ReturnType<typeof setTimeout> | null = null;
let batimento: ReturnType<typeof setInterval> | null = null;

const urlWs = () => API_URL.replace(/^http/, 'ws') + '/tempo-real';

function agendarReconexao() {
  if (!ligado || relogio) return;
  const espera = Math.min(30_000, 1000 * 2 ** tentativas++);   // 1s, 2s, 4s ... até 30s
  relogio = setTimeout(() => { relogio = null; abrir(); }, espera);
}

async function abrir() {
  if (!ligado || ws) return;
  // garante um token de acesso válido antes de conectar
  if (!sessao.acesso() && !(await renovarSessao())) return agendarReconexao();
  const sock = new WebSocket(urlWs());
  ws = sock;
  sock.onopen = () => sock.send(JSON.stringify({ tipo: 'auth', token: sessao.acesso() }));
  sock.onmessage = (e) => {
    let ev: EventoTempoReal;
    try { ev = JSON.parse(String(e.data)); } catch { return; }
    if (ev.tipo === 'pronto') tentativas = 0;
    ouvintes.forEach(o => { try { o(ev); } catch (erro) { console.warn('tempoReal:', erro); } });
  };
  sock.onclose = async (e) => {
    if (ws === sock) ws = null;
    if (batimento) { clearInterval(batimento); batimento = null; }
    if (e.code === 4001) await renovarSessao();      // token venceu: renova e tenta de novo
    agendarReconexao();
  };
  // ping do app a cada 25 s (algumas redes móveis derrubam conexão parada)
  batimento = setInterval(() => { if (sock.readyState === 1) sock.send('{"tipo":"ping"}'); }, 25_000);
}

export const tempoReal = {
  conectar() { ligado = true; tentativas = 0; abrir(); },
  desconectar() {
    ligado = false;
    if (relogio) { clearTimeout(relogio); relogio = null; }
    ws?.close(1000); ws = null;
    ouvintes.forEach(o => { try { o({ tipo: 'desconectado' }); } catch {} });
  },
  ouvir(fn: Ouvinte): () => void { ouvintes.add(fn); return () => { ouvintes.delete(fn); }; },
  // "fulano está digitando..." (mande no máximo a cada ~3 s enquanto a pessoa digita)
  digitando(conversaId: string) {
    if (ws?.readyState === 1) ws.send(JSON.stringify({ tipo: 'digitando', conversaId }));
  },
};
