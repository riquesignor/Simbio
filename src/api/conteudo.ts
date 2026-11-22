import { requisitar } from './cliente';
import { qs, type PessoaResumo } from './perfil';

// Resumos, Agenda (eventos da escola + lembretes) e o mural de Posts.
// Substitui: coleções 'resumos', 'comentarios', 'eventos_admin', 'lembretes', 'posts' do Firestore.

// ── resumos ──
export interface Resumo {
  id: string; titulo: string; corpo: string; ano: number | null; privado: boolean; materia: string | null;
  arquivoId: string | null; criadoEm: string; atualizadoEm: string; autor: PessoaResumo;
  avaliacaoMedia: number | null; avaliacoes: number; curtidas: number; descurtidas: number; comentarios: number;
  minhaReacao: 'curtir' | 'descurtir' | null; minhaNota: number | null;
}
export interface NovoResumo {
  titulo: string; corpo?: string; materia?: string | null; ano?: number | null; arquivoId?: string | null; privado?: boolean;
}
export interface Comentario { id: string; resumoId: string; texto: string; criadoEm: string; editadoEm: string | null; autor: PessoaResumo }

// paginação: passe `antes: proximo` da página anterior
export const listarResumos = (f: { materia?: string; autor?: string; antes?: string; limite?: number; ordem?: 'recentes' | 'populares' } = {}) =>
  requisitar<{ itens: Resumo[]; proximo: string | null }>('GET', `/resumos${qs(f)}`);
export const verResumo = (id: string) => requisitar<{ resumo: Resumo }>('GET', `/resumos/${id}`).then(r => r.resumo);
export const criarResumo = (d: NovoResumo) => requisitar<{ resumo: Resumo }>('POST', '/resumos', { corpo: d }).then(r => r.resumo);
export const editarResumo = (id: string, d: Partial<NovoResumo>) =>
  requisitar<{ resumo: Resumo }>('PATCH', `/resumos/${id}`, { corpo: d }).then(r => r.resumo);
export const apagarResumo = (id: string) => requisitar<void>('DELETE', `/resumos/${id}`);
export const reagirResumo = (id: string, tipo: 'curtir' | 'descurtir' | null) =>
  requisitar<{ resumo: Resumo }>('PUT', `/resumos/${id}/reacao`, { corpo: { tipo } }).then(r => r.resumo);
export const avaliarResumo = (id: string, nota: 1 | 2 | 3 | 4 | 5) =>
  requisitar<{ resumo: Resumo }>('PUT', `/resumos/${id}/avaliacao`, { corpo: { nota } }).then(r => r.resumo);
export const listarComentarios = (resumoId: string) =>
  requisitar<{ itens: Comentario[] }>('GET', `/resumos/${resumoId}/comentarios`).then(r => r.itens);
export const comentar = (resumoId: string, texto: string) =>
  requisitar<{ comentario: Comentario }>('POST', `/resumos/${resumoId}/comentarios`, { corpo: { texto } }).then(r => r.comentario);
export const editarComentario = (id: string, texto: string) =>
  requisitar<{ comentario: Comentario }>('PATCH', `/comentarios/${id}`, { corpo: { texto } }).then(r => r.comentario);
export const apagarComentario = (id: string) => requisitar<void>('DELETE', `/comentarios/${id}`);

// ── agenda ── (datas sempre 'AAAA-MM-DD')
export type TipoEvento = 'Prova' | 'Feriado' | 'Aviso' | 'Evento';
export interface Evento { id: string; tipo: TipoEvento; titulo: string; descricao: string | null; data: string; series: string[]; criadoEm: string }
export interface NovoEvento { tipo: TipoEvento; titulo: string; descricao?: string | null; data: string; series?: string[] /* [] = todas; ex.: ['1º'] */ }
export interface Lembrete { id: string; titulo: string; descricao: string | null; data: string; criadoEm: string }

export const listarEventos = (f: { de?: string; ate?: string } = {}) =>
  requisitar<{ itens: Evento[] }>('GET', `/agenda/eventos${qs(f)}`).then(r => r.itens);
export const criarEvento = (d: NovoEvento) =>          // só Administrador
  requisitar<{ evento: Evento }>('POST', '/agenda/eventos', { corpo: d }).then(r => r.evento);
export const editarEvento = (id: string, d: Partial<NovoEvento>) =>
  requisitar<{ evento: Evento }>('PATCH', `/agenda/eventos/${id}`, { corpo: d }).then(r => r.evento);
export const apagarEvento = (id: string) => requisitar<void>('DELETE', `/agenda/eventos/${id}`);

export const listarLembretes = () => requisitar<{ itens: Lembrete[] }>('GET', '/agenda/lembretes').then(r => r.itens);
export const criarLembrete = (d: { titulo: string; descricao?: string | null; data: string }) =>
  requisitar<{ lembrete: Lembrete }>('POST', '/agenda/lembretes', { corpo: d }).then(r => r.lembrete);
export const editarLembrete = (id: string, d: Partial<{ titulo: string; descricao: string | null; data: string }>) =>
  requisitar<{ lembrete: Lembrete }>('PATCH', `/agenda/lembretes/${id}`, { corpo: d }).then(r => r.lembrete);
export const apagarLembrete = (id: string) => requisitar<void>('DELETE', `/agenda/lembretes/${id}`);

// avisos da agenda que a pessoa já dispensou (antes: AsyncStorage/Firestore)
export const avisosDispensados = () =>
  requisitar<{ chaves: string[] }>('GET', '/eu/notificacoes-vistas').then(r => r.chaves);
export const dispensarAviso = (chave: string) => requisitar<void>('PUT', `/eu/notificacoes-vistas/${encodeURIComponent(chave)}`);

// ── mural (posts) ──
export type CategoriaPost = 'destaque' | 'oportunidades' | 'olimpiadas' | 'avisos' | 'passeios';
export interface Post {
  id: string; categoria: CategoriaPost; titulo: string; subtitulo: string | null; corpo: string; tags: string[];
  capaId: string | null; anexos: string[]; oculto: boolean; autor: string | null; publicadoEm: string;
  atualizadoEm: string; visualizacoes: number; lido: boolean;
}
export interface NovoPost {
  categoria: CategoriaPost; titulo: string; subtitulo?: string | null; corpo?: string; tags?: string[];
  capaId?: string | null; anexos?: string[];
}

// `todas: true` (só equipe) inclui os ocultos
export const listarPosts = (todas = false) =>
  requisitar<{ itens: Post[] }>('GET', `/posts${todas ? '?todas=1' : ''}`).then(r => r.itens);
export const publicarPost = (d: NovoPost) =>            // Administrador ou Gremista
  requisitar<{ post: Post }>('POST', '/posts', { corpo: d }).then(r => r.post);
export const editarPost = (id: string, d: Partial<NovoPost> & { oculto?: boolean }) =>
  requisitar<{ post: Post }>('PATCH', `/posts/${id}`, { corpo: d }).then(r => r.post);
export const apagarPost = (id: string) => requisitar<void>('DELETE', `/posts/${id}`);
export const postsEmLote = (ids: string[], acao: 'ocultar' | 'mostrar' | 'apagar') =>
  requisitar<{ afetados: number }>('POST', '/posts/lote', { corpo: { ids, acao } }).then(r => r.afetados);
export const marcarPostLido = (id: string) => requisitar<void>('POST', `/posts/${id}/visualizacao`);
