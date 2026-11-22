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

// Para o que o seletor de imagens entrega em base64 (escolherImagemBase64 / Video / Documento)
export const enviarBase64 = (base64: string, nomeOriginal?: string) =>
  requisitar<ArquivoEnviado>('POST', '/arquivos', {
    bytes: base64 as any,     // texto; o servidor decodifica
    cabecalhos: { 'Content-Type': 'application/x-simbio-base64', ...(nomeOriginal ? { 'X-Nome-Original': encodeURIComponent(nomeOriginal) } : {}) },
  });

export const definirFoto = (arquivoId: string | null) =>
  requisitar<{ fotoId: string | null }>('PUT', '/eu/foto', { corpo: { arquivoId } });

// Para <Image source={...} />. O arquivo exige login, então o token vai no cabeçalho.
// (No navegador, imagens protegidas pedem outra estratégia: baixe com requisitar() e use um Blob URL.)
export const fonteDoArquivo = (id: string | null | undefined) =>
  id ? { uri: `${API_URL}/arquivos/${id}`, headers: { Authorization: `Bearer ${sessao.acesso() ?? ''}` } } : undefined;

// URL pronta para <Image source={{ uri }} /> — funciona no celular e no navegador.
// Leva o token de acesso (15 min); gere de novo a cada render, não guarde a URL.
export const urlArquivo = (id: string | null | undefined): string | null =>
  id ? `${API_URL}/arquivos/${id}?token=${encodeURIComponent(sessao.acesso() ?? '')}` : null;
