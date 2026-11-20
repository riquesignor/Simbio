import { requisitar } from './cliente';
import { API_URL } from './config';
import { sessao } from './sessao';

// Fotos e anexos. O servidor confere o tipo REAL pelos bytes (imagem até 5 MB, outros até 25 MB).

export interface ArquivoEnviado { id: string; mime: string; tamanho: number }

// `uri` vem do seletor de imagens/documentos (expo-image-picker, expo-document-picker)
export async function enviarArquivo(uri: string, nomeOriginal?: string): Promise<ArquivoEnviado> {
  const blob = await (await fetch(uri)).blob();
  return requisitar<ArquivoEnviado>('POST', '/arquivos', {
    bytes: blob,
    cabecalhos: { 'Content-Type': blob.type || 'application/octet-stream', ...(nomeOriginal ? { 'X-Nome-Original': nomeOriginal } : {}) },
  });
}

export const definirFoto = (arquivoId: string | null) =>
  requisitar<{ fotoId: string | null }>('PUT', '/eu/foto', { corpo: { arquivoId } });

// Para <Image source={...} />. O arquivo exige login, então o token vai no cabeçalho.
// (No navegador, imagens protegidas pedem outra estratégia: baixe com requisitar() e use um Blob URL.)
export const fonteDoArquivo = (id: string | null | undefined) =>
  id ? { uri: `${API_URL}/arquivos/${id}`, headers: { Authorization: `Bearer ${sessao.acesso() ?? ''}` } } : undefined;
