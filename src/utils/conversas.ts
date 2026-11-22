import { marcarLida, ocultarConversa, limparConversa, urlArquivo, type ItemConversa } from '../api';

// ══════════════════════════════════════════════════════════════════════
// Leitura e ocultação de conversas — agora quem guarda é o servidor (API).
// As funções de leitura continuam com os mesmos nomes e recebem um objeto de
// conversa no formato antigo, montado por `conversaLegada()` a partir da API:
//   quemEnviou, data_postagem, ultimaMensagem, leitura.{uid}, matchFinalizado...
// ══════════════════════════════════════════════════════════════════════

// Data (Timestamp antigo, número, texto ISO ou Date) -> ms.
export const msDe = (t: any, padrao = 0): number => {
  if (!t) return padrao;
  if (typeof t === 'number') return t;
  if (typeof t === 'string') { const n = Date.parse(t); return Number.isNaN(n) ? padrao : n; }
  if (t instanceof Date) return t.getTime();
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  return padrao;
};

// Data no formato do Timestamp antigo, para as telas que fazem .toDate() / .seconds
export const carimbo = (t: any): any => {
  const ms = msDe(t);
  return ms ? { seconds: ms / 1000, toDate: () => new Date(ms), toMillis: () => ms } : null;
};

// Converte um item de listarConversas() para o formato que as telas usam.
// "Não lida" vem pronta do servidor (naoLidas), então `leitura` é montada para bater com ela.
export function conversaLegada(c: ItemConversa, meuUid: string): any {
  const ultima = c.ultimaMensagem;
  const quando = ultima ? msDe(ultima.criadaEm) : msDe(c.atualizadaEm);
  return {
    id: c.id,
    isGrupo: c.tipo === 'grupo',
    nome: c.nome,
    foto: urlArquivo(c.fotoId),
    membros: new Array(c.membros ?? 0).fill(null),   // a lista só usa a contagem
    fotoId: c.fotoId,
    silenciada: c.silenciada,
    souAdmin: c.souAdmin,
    naoLidas: c.naoLidas,
    outro: c.outro,
    ultimaMensagem: ultima?.previa ?? '',
    quemEnviou: ultima?.remetenteId ?? null,
    data_postagem: carimbo(quando),
    leitura: { [meuUid]: { seconds: c.naoLidas > 0 ? 0 : quando / 1000 + 1 } },
    matchFinalizado: !!c.elo?.finalizado,
    elo: c.elo,
  };
}

// Última mensagem é de outra pessoa e eu ainda não li.
export const conversaNaoLida = (conversa: any, uid?: string | null): boolean => {
  if (!conversa || !uid) return false;
  if (typeof conversa.naoLidas === 'number') return conversa.naoLidas > 0;
  if (!conversa.quemEnviou || conversa.quemEnviou === uid) return false;
  return msDe(conversa.data_postagem, Date.now()) > msDe(conversa.leitura?.[uid]);
};

// Uma mensagem minha foi lida pelo outro se ele leu depois que ela foi enviada.
export const mensagemLidaPor = (conversa: any, outroUid: string, dataMensagem: any): boolean =>
  msDe(conversa?.leitura?.[outroUid]) >= msDe(dataMensagem, Date.now());

// O servidor já não devolve as conversas que a pessoa apagou; isto cobre o marcador local.
export const ocultaParaMim = (conversa: any, uid?: string | null): boolean => {
  if (!conversa || !uid || !conversa.ocultaEm?.[uid]) return false;
  return msDe(conversa.data_postagem, Date.now()) <= msDe(conversa.ocultaEm[uid]);
};

// O servidor já corta o histórico limpo/apagado; mantido para as telas que ainda chamam.
export const corteDoHistorico = (_conversa: any, _uid?: string | null): number => 0;
export const previaLimpa = (_conversa: any, _uid?: string | null): boolean => false;

export const marcarComoLida = async (conversaId: string, _uid?: string) => {
  try { await marcarLida(conversaId); } catch (e) { console.log('Erro ao marcar conversa como lida:', e); }
};

// "Apagar conversa": some da minha lista e do meu histórico; volta se chegar mensagem nova.
export const apagarConversaParaMim = async (conversaId: string, _uid?: string): Promise<void> => {
  await ocultarConversa(conversaId);
};

// "Limpar conversa": esconde as mensagens até agora só pra mim; a conversa continua na lista.
export const limparConversaParaMim = async (conversaId: string, _uid?: string): Promise<void> => {
  await limparConversa(conversaId);
};
