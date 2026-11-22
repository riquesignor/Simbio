import {
  enviarMensagem, editarMensagem, apagarMensagem, sairDoGrupo as sairApi, editarGrupo, convidarParaGrupo,
  removerDoGrupo, promoverAdmin as promoverApi, desbanir, enviarBase64, verConversa, urlArquivo,
  MAX_MEMBROS_GRUPO,
} from '../api';
import { msDe, carimbo } from '../utils/conversas';

// ══════════════════════════════════════════════════════════════════════
// Grupos de estudo (até 8 pessoas) — agora pela API. Quem pode o quê
// (admin, banidos, vagas, último admin saindo) quem garante é o servidor;
// aqui ficam os nomes antigos das funções e o formato que a tela usa.
// ══════════════════════════════════════════════════════════════════════

export interface MembroInfo { nome: string; foto: string | null }

export interface Grupo {
  id: string;
  nome: string;
  materia?: string;
  descricao?: string;
  foto?: string | null;
  fotoId?: string | null;
  membros: string[];
  admins?: string[];
  banidos?: string[];
  nomesBanidos?: Record<string, string>;
  dadosMembros: Record<string, MembroInfo>;
  criadoPor: string;
  leitura?: Record<string, any>;     // quando cada membro leu (✓✓)
  silenciada?: boolean;
  ultimaMensagem?: string;
  quemEnviou?: string;
  data_postagem?: any;
}

export { MAX_MEMBROS_GRUPO };
export const MAX_DESCRICAO_GRUPO = 200;
export const JANELA_APAGAR_PARA_TODOS_MS = 30 * 60 * 1000;

// Monta o grupo a partir de GET /conversas/:id
export const carregarGrupo = async (grupoId: string): Promise<Grupo> => {
  const d = await verConversa(grupoId);
  return {
    id: grupoId,
    nome: d.conversa.nome ?? 'Grupo',
    materia: d.conversa.materia ?? undefined,
    descricao: d.conversa.descricao ?? undefined,
    foto: urlArquivo(d.conversa.fotoId),
    fotoId: d.conversa.fotoId,
    membros: d.membros.map(m => m.id),
    admins: d.membros.filter(m => m.papel === 'admin').map(m => m.id),
    banidos: d.banidos.map(b => b.id),
    nomesBanidos: Object.fromEntries(d.banidos.map(b => [b.id, b.nome])),
    dadosMembros: Object.fromEntries(d.membros.map(m => [m.id, { nome: m.nome, foto: urlArquivo(m.fotoId) }])),
    criadoPor: d.conversa.criadoPor ?? '',
    leitura: Object.fromEntries(d.membros.map(m => [m.id, carimbo(m.lidaAte)])),
    silenciada: d.eu.silenciada,
  };
};

export const adminsDoGrupo = (g: Pick<Grupo, 'admins' | 'criadoPor' | 'membros'>): string[] =>
  (g.admins ?? [g.criadoPor]).filter(uid => g.membros.includes(uid));

export const souAdminDoGrupo = (g: Grupo | null, uid?: string | null): boolean =>
  !!g && !!uid && adminsDoGrupo(g).includes(uid);

export const enviarMensagemGrupo = async (grupo: Grupo, _remetente: { uid: string; nome: string; foto: string | null }, conteudo: {
  tipo: 'texto' | 'imagem'; mensagem: string;
}) => {
  // o servidor grava, manda pelo tempo real e avisa por push (agrupado) quem não silenciou
  if (conteudo.tipo === 'imagem') {
    const arquivo = await enviarBase64(conteudo.mensagem, 'imagem.jpg');
    return enviarMensagem(grupo.id, { tipo: 'imagem', arquivoId: arquivo.id });
  }
  return enviarMensagem(grupo.id, { tipo: 'texto', conteudo: conteudo.mensagem });
};

// Se eu era o último admin, o servidor passa o cargo ao membro mais antigo.
export const sairDoGrupo = async (grupo: Grupo, _uid?: string, _nome?: string) => { await sairApi(grupo.id); };

// O servidor já garante que o grupo nunca fica sem admin.
export const repararAdminDoGrupo = async (_grupo: Grupo, _uid: string) => {};

export const atualizarInfoGrupo = async (grupo: Grupo, _autorUid: string, _autorNome: string, dados: {
  nome?: string; descricao?: string; foto?: string | null;
}) => {
  let fotoId: string | null | undefined;
  if (dados.foto === null) fotoId = null;
  else if (dados.foto) fotoId = /^https?:/.test(dados.foto) ? grupo.fotoId ?? undefined : (await enviarBase64(dados.foto, 'grupo.jpg')).id;
  await editarGrupo(grupo.id, {
    ...(dados.nome !== undefined ? { nome: dados.nome.trim() } : {}),
    ...(dados.descricao !== undefined ? { descricao: dados.descricao.trim() || null } : {}),
    ...(fotoId !== undefined ? { fotoId } : {}),
  });
};

// Elos do admin entram direto; quem não é elo recebe convite (o servidor decide).
export const adicionarMembros = async (grupo: Grupo, _autor: { uid: string; nome: string }, uids: string[]) => {
  await convidarParaGrupo(grupo.id, [], uids);
};

export const removerMembro = async (grupo: Grupo, _autor: { uid: string; nome: string }, alvoUid: string, banir: boolean) => {
  await removerDoGrupo(grupo.id, alvoUid, banir);
};

export const desbanirMembro = async (grupo: Grupo, alvoUid: string) => { await desbanir(grupo.id, alvoUid); };

export const promoverAdmin = async (grupo: Grupo, _autor: { uid: string; nome: string }, alvoUid: string) => {
  await promoverApi(grupo.id, alvoUid);
};

// ─ Mensagens: editar e apagar ─
export const podeApagarParaTodos = (msg: any, uid?: string | null, agora = Date.now()) =>
  !!uid && msg?.remetenteUid === uid && !msg?.apagadaParaTodos
  && agora - msDe(msg?.data_postagem, agora) < JANELA_APAGAR_PARA_TODOS_MS;

export const editarMensagemGrupo = async (mensagemId: string, texto: string) => {
  const t = texto.trim();
  if (!t) return;
  await editarMensagem(Number(mensagemId), t);
};

export const apagarMensagemParaMim = async (mensagemId: string, _uid?: string) => {
  await apagarMensagem(Number(mensagemId), 'mim');
};

export const apagarMensagemParaTodos = async (_grupo: Grupo, msg: any, uid: string, _eraUltima?: boolean) => {
  if (!podeApagarParaTodos(msg, uid)) throw new Error('O prazo de 30 minutos para apagar para todos já passou.');
  await apagarMensagem(Number(msg.id), 'todos');
};
