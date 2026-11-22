import {
  listarResumos, criarResumo as criarResumoApi, editarResumo as editarResumoApi, apagarResumo as apagarResumoApi,
  reagirResumo as reagirApi, listarComentarios, comentar, editarComentario as editarComentarioApi,
  apagarComentario as apagarComentarioApi, enviarBase64, urlArquivo, type Resumo as ResumoApi, type Comentario as ComentarioApi,
} from '../api';
import { sessao } from '../api/sessao';
import { carimbo } from '../utils/conversas';

// ══════════════════════════════════════════════════════════════════════
// Feed de Resumos — agora pela API. As funções mantêm os nomes e o formato
// que a tela FeedResumos já usava (curtidas como lista, criadoEm com .toDate()).
// Privado, permissões e contadores quem garante é o servidor.
// ══════════════════════════════════════════════════════════════════════

export interface Resumo {
  id: string;
  autorUid: string;
  autorNome: string;
  autorFoto: string | null;
  materia: string;
  titulo: string;
  corpo: string;
  curtidas: string[];       // só serve para saber se EU curti (o total está em curtidasCount)
  curtidasCount: number;
  descurtidas?: string[];
  descurtidasCount?: number;
  comentariosCount?: number;
  arquivoNome?: string;
  arquivoBase64?: string;   // agora é a URL do anexo (abrirArquivoBase64 entende as duas coisas)
  arquivoTipo?: string;
  arquivoTamanho?: number;
  arquivoId?: string | null;
  criadoEm: any;
  privado?: boolean;
  avaliacaoMedia?: number | null;
  minhaNota?: number | null;
}

const legado = (r: ResumoApi): Resumo => {
  const eu = sessao.usuario() ?? '';
  return {
    id: r.id,
    autorUid: r.autor.id,
    autorNome: r.autor.nome,
    autorFoto: urlArquivo(r.autor.fotoId),
    materia: r.materia || 'Geral',
    titulo: r.titulo,
    corpo: r.corpo,
    curtidas: r.minhaReacao === 'curtir' ? [eu] : [],
    curtidasCount: r.curtidas,
    descurtidas: r.minhaReacao === 'descurtir' ? [eu] : [],
    descurtidasCount: r.descurtidas,
    comentariosCount: r.comentarios,
    arquivoId: r.arquivoId,
    arquivoBase64: urlArquivo(r.arquivoId) ?? undefined,
    arquivoNome: r.arquivoId ? `resumo-${r.titulo}`.slice(0, 60) : undefined,
    arquivoTipo: r.arquivoId ? 'pdf' : undefined,
    criadoEm: carimbo(r.criadoEm),
    privado: r.privado,
    avaliacaoMedia: r.avaliacaoMedia,
    minhaNota: r.minhaNota,
  };
};

// ── Criar ──
export interface AnexoResumo { nome: string; base64: string; tipo: string; tamanho: number }

export const criarResumo = async (dados: {
  autorUid?: string; autorNome?: string; autorFoto?: string | null;
  materia: string; titulo: string; corpo: string; anexo?: AnexoResumo | null;
}): Promise<boolean> => {
  try {
    if (!dados.titulo.trim() || !dados.corpo.trim()) return false;
    const arquivoId = dados.anexo ? (await enviarBase64(dados.anexo.base64, dados.anexo.nome)).id : null;
    await criarResumoApi({
      titulo: dados.titulo.trim(), corpo: dados.corpo.trim(),
      materia: dados.materia.trim() && dados.materia.trim() !== 'Geral' ? dados.materia.trim() : null,
      arquivoId,
    });
    return true;
  } catch (e) {
    console.error('Erro ao criar resumo:', e);
    return false;
  }
};

// ── Buscar (recentes ou mais curtidos); privados alheios o servidor já esconde ──
export const buscarResumos = async (
  ordenacao: 'recentes' | 'populares',
  max = 30,
  _uidAtual?: string | null,
): Promise<Resumo[]> => {
  try {
    return (await listarResumos({ ordem: ordenacao, limite: max })).itens.map(legado);
  } catch (e) {
    console.error('Erro ao buscar resumos:', e);
    return [];
  }
};

export const editarResumo = async (resumoId: string, dados: { materia: string; titulo: string; corpo: string }): Promise<boolean> => {
  try {
    if (!dados.titulo.trim() || !dados.corpo.trim()) return false;
    await editarResumoApi(resumoId, {
      titulo: dados.titulo.trim(), corpo: dados.corpo.trim(),
      materia: dados.materia.trim() && dados.materia.trim() !== 'Geral' ? dados.materia.trim() : null,
    });
    return true;
  } catch (e) {
    console.error('Erro ao editar resumo:', e);
    return false;
  }
};

export const apagarResumo = async (resumoId: string): Promise<boolean> => {
  try { await apagarResumoApi(resumoId); return true; }
  catch (e) { console.error('Erro ao apagar resumo:', e); return false; }
};

export const alternarPrivacidadeResumo = async (resumoId: string, privadoAtual: boolean): Promise<boolean> => {
  try { await editarResumoApi(resumoId, { privado: !privadoAtual }); return true; }
  catch (e) { console.error('Erro ao alterar privacidade do resumo:', e); return false; }
};

// ── Curtir / não curtir (uma exclui a outra; tocar de novo desfaz) ──
export type Reacao = 'curtir' | 'descurtir';

export const reagirResumo = async (resumoId: string, _uid: string, reacao: Reacao, atual?: Reacao | null): Promise<'adicionou' | 'removeu' | null> => {
  try {
    const desfazer = atual === reacao;
    await reagirApi(resumoId, desfazer ? null : reacao);
    return desfazer ? 'removeu' : 'adicionou';
  } catch (e) {
    console.error('Erro ao reagir ao resumo:', e);
    return null;
  }
};

export const alternarCurtidaResumo = async (resumoId: string, uid: string, jaCurtiu: boolean): Promise<boolean> =>
  (await reagirResumo(resumoId, uid, 'curtir', jaCurtiu ? 'curtir' : null)) !== null;

// ── Comentários ──
export interface Comentario {
  id: string;
  autorUid: string;
  autorNome: string;
  autorFoto: string | null;
  texto: string;
  criadoEm: any;
  editadoEm?: any;
}

const comentarioLegado = (c: ComentarioApi): Comentario => ({
  id: c.id, autorUid: c.autor.id, autorNome: c.autor.nome, autorFoto: urlArquivo(c.autor.fotoId),
  texto: c.texto, criadoEm: carimbo(c.criadoEm), editadoEm: carimbo(c.editadoEm),
});

// "Ouvir" = carrega agora e de novo a cada 15 s enquanto os comentários estão abertos.
// Devolve a função que para (igual ao onSnapshot de antes).
const recarregadores = new Map<string, () => void>();
export const ouvirComentarios = (resumoId: string, aoMudar: (lista: Comentario[]) => void) => {
  let ativo = true;
  const carregar = () => listarComentarios(resumoId)
    .then(l => { if (ativo) aoMudar(l.map(comentarioLegado)); })
    .catch(e => console.error('Erro ao carregar comentários:', e));
  carregar();
  recarregadores.set(resumoId, carregar);
  const id = setInterval(carregar, 15000);
  return () => { ativo = false; clearInterval(id); recarregadores.delete(resumoId); };
};
const recarregar = (resumoId: string) => recarregadores.get(resumoId)?.();

export const comentarResumo = async (resumoId: string, dados: {
  autorUid?: string; autorNome?: string; autorFoto?: string | null; texto: string;
}): Promise<boolean> => {
  try {
    const texto = dados.texto.trim();
    if (!texto) return false;
    await comentar(resumoId, texto.slice(0, 1000));
    recarregar(resumoId);
    return true;
  } catch (e) {
    console.error('Erro ao comentar:', e);
    return false;
  }
};

export const editarComentario = async (resumoId: string, comentarioId: string, texto: string): Promise<boolean> => {
  try {
    const t = texto.trim();
    if (!t) return false;
    await editarComentarioApi(comentarioId, t.slice(0, 1000));
    recarregar(resumoId);
    return true;
  } catch (e) {
    console.error('Erro ao editar comentário:', e);
    return false;
  }
};

export const apagarComentario = async (resumoId: string, comentarioId: string): Promise<boolean> => {
  try {
    await apagarComentarioApi(comentarioId);
    recarregar(resumoId);
    return true;
  } catch (e) {
    console.error('Erro ao apagar comentário:', e);
    return false;
  }
};
