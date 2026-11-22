import { requisitar } from './cliente';
import { qs, type PessoaResumo } from './perfil';

// Chat (conversas diretas e grupos). Substitui: 'chats', 'chats/{id}/messages', 'group_chats',
// 'group_invites' e todos os onSnapshot dessas telas. As novidades chegam por tempoReal.ts.

export type TipoMensagem = 'texto' | 'imagem' | 'video' | 'documento' | 'sistema';

export interface Mensagem {
  id: number; conversaId: string; remetenteId: string | null; tipo: TipoMensagem;
  conteudo: string | null; arquivoId: string | null; encaminhada: boolean; editadaEm: string | null;
  apagada: boolean; criadaEm: string; favorita: boolean;
  citacao: { id: number; tipo: TipoMensagem; remetenteId: string | null; conteudo: string | null } | null;
}

export interface ItemConversa {
  id: string; tipo: 'direta' | 'grupo'; nome: string | null; fotoId: string | null;
  silenciada: boolean; souAdmin: boolean; naoLidas: number; membros: number;
  outro: (PessoaResumo & { online: boolean }) | null;        // só em conversa direta
  elo: { id: string; finalizado: boolean; souAluno: boolean } | null;
  ultimaMensagem: { id: number; tipo: TipoMensagem; remetenteId: string | null; criadaEm: string; apagada: boolean; previa: string | null } | null;
  atualizadaEm: string;
}

export interface DetalheConversa {
  conversa: { id: string; tipo: 'direta' | 'grupo'; nome: string | null; descricao: string | null; fotoId: string | null; materia: string | null; criadoPor: string | null };
  eu: { papel: 'membro' | 'admin'; silenciada: boolean; lidaAte: string | null };
  membros: (PessoaResumo & { papel: 'membro' | 'admin'; lidaAte: string | null; online: boolean })[];
  banidos: { id: string; nome: string }[];        // só admin vê
}

export interface NovaMensagem {
  tipo?: Exclude<TipoMensagem, 'sistema'>;
  conteudo?: string;
  arquivoId?: string;          // de enviarArquivo() (arquivos.ts); obrigatório se tipo ≠ texto
  citacaoId?: number;          // "responder" a uma mensagem da mesma conversa
  encaminhada?: boolean;
}

export const MOTIVOS_DENUNCIA = ['Ofensa ou assédio', 'Conteúdo impróprio', 'Spam', 'Cola ou fraude em atividade', 'Outro'] as const;
export const MAX_MEMBROS_GRUPO = 8;

// ── conversas ──
export const listarConversas = () => requisitar<{ itens: ItemConversa[] }>('GET', '/conversas').then(r => r.itens);
export const abrirConversaDireta = (outroId: string) =>          // precisa ter (ou ter tido) elo
  requisitar<{ conversaId: string }>('POST', '/conversas/diretas', { corpo: { outroId } }).then(r => r.conversaId);
export const verConversa = (id: string) => requisitar<DetalheConversa>('GET', `/conversas/${id}`);

// mais antigas primeiro; para carregar mais, passe `antes: maisAntigas`
export const listarMensagens = (conversaId: string, op: { antes?: number; limite?: number } = {}) =>
  requisitar<{ itens: Mensagem[]; maisAntigas: number | null }>('GET', `/conversas/${conversaId}/mensagens${qs(op)}`);
export const enviarMensagem = (conversaId: string, m: NovaMensagem) =>
  requisitar<{ mensagem: Mensagem }>('POST', `/conversas/${conversaId}/mensagens`, { corpo: m }).then(r => r.mensagem);
export const marcarLida = (conversaId: string) =>
  requisitar<{ lidaAte: string }>('POST', `/conversas/${conversaId}/lida`);
export const limparConversa = (conversaId: string) => requisitar<void>('POST', `/conversas/${conversaId}/limpar`);    // só para mim
export const ocultarConversa = (conversaId: string) => requisitar<void>('DELETE', `/conversas/${conversaId}`);        // some da lista até chegar mensagem nova
export const silenciarConversa = (conversaId: string, silenciada: boolean) =>
  requisitar<{ silenciada: boolean }>('PUT', `/conversas/${conversaId}/silenciar`, { corpo: { silenciada } });

// ── mensagens ──
export const editarMensagem = (id: number, conteudo: string) =>
  requisitar<{ mensagem: Mensagem }>('PATCH', `/mensagens/${id}`, { corpo: { conteudo } }).then(r => r.mensagem);
// 'todos' só o autor e até 30 min depois de enviar
export const apagarMensagem = (id: number, para: 'mim' | 'todos') => requisitar<void>('DELETE', `/mensagens/${id}?para=${para}`);
export const favoritar = (id: number, sim: boolean) => requisitar<void>(sim ? 'PUT' : 'DELETE', `/mensagens/${id}/favorita`);
export const minhasFavoritas = () => requisitar<{ itens: Mensagem[] }>('GET', '/eu/favoritas').then(r => r.itens);
export const denunciarMensagem = (id: number, motivo: (typeof MOTIVOS_DENUNCIA)[number]) =>
  requisitar<{ mensagem: string }>('POST', `/mensagens/${id}/denunciar`, { corpo: { motivo } });

// ── grupos ──
export interface ConviteGrupo { id: string; grupoId: string; grupo: string; de: string; criadoEm: string }

export const criarGrupo = (d: { nome: string; descricao?: string | null; materia?: string | null; convidados?: string[]; membros?: string[] /* quem tem elo comigo: entra direto */ }) =>
  requisitar<{ grupoId: string; convitesEnviados: number; adicionados: number }>('POST', '/grupos', { corpo: d });
export const editarGrupo = (id: string, d: { nome?: string; descricao?: string | null; materia?: string | null; fotoId?: string | null }) =>
  requisitar<void>('PATCH', `/grupos/${id}`, { corpo: d });
export const convidarParaGrupo = (id: string, paraIds: string[], membros: string[] = []) =>   // elos (membros) entram direto; 409 se passar de 8
  requisitar<{ convitesEnviados: number; adicionados: number }>('POST', `/grupos/${id}/convites`, { corpo: { paraIds, membros } });
export const meusConvites = () => requisitar<{ itens: ConviteGrupo[] }>('GET', '/eu/convites').then(r => r.itens);
export const responderConvite = (id: string, aceitar: boolean) =>
  requisitar<{ aceito: boolean; grupoId: string | null }>('POST', `/convites/${id}/responder`, { corpo: { aceitar } });
export const sairDoGrupo = (id: string) => requisitar<void>('POST', `/grupos/${id}/sair`);
export const removerDoGrupo = (id: string, usuarioId: string, banir = false) =>
  requisitar<void>('POST', `/grupos/${id}/membros/${usuarioId}/remover`, { corpo: { banir } });
export const promoverAdmin = (id: string, usuarioId: string) => requisitar<void>('POST', `/grupos/${id}/membros/${usuarioId}/promover`);
export const desbanir = (id: string, usuarioId: string) => requisitar<void>('DELETE', `/grupos/${id}/banidos/${usuarioId}`);
