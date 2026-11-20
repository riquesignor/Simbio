// Descobre o tipo REAL de um arquivo olhando os primeiros bytes (nunca a extensão
// nem o tipo que o cliente declarou). Só os formatos abaixo são aceitos; os mesmos
// valores estão na restrição `arquivos.mime` do banco.

export const LIMITE_BYTES = 25 * 1024 * 1024;     // 25 MB (igual ao CHECK do banco)
export const LIMITE_IMAGEM_BYTES = 5 * 1024 * 1024;

const ehImagem = (mime) => mime.startsWith('image/');
const igual = (buf, offset, texto) => buf.subarray(offset, offset + texto.length).toString('latin1') === texto;

export function detectarTipo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (igual(buf, 0, 'RIFF') && igual(buf, 8, 'WEBP')) return 'image/webp';
  if (igual(buf, 0, '%PDF-')) return 'application/pdf';
  if (igual(buf, 4, 'ftyp')) return 'video/mp4';
  // DOCX é um ZIP com uma pasta "word/". Um ZIP qualquer (ou um .exe renomeado) não passa.
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04
      && buf.subarray(0, Math.min(buf.length, 65536)).includes('word/')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  return null;
}

const EXTENSAO = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf',
  'video/mp4': 'mp4', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};
export const extensaoDe = (mime) => EXTENSAO[mime];

// Valida o conteúdo recebido. Devolve { mime } ou { erro }.
export function validarArquivo(buf) {
  if (!buf?.length) return { erro: 'arquivo_vazio' };
  if (buf.length > LIMITE_BYTES) return { erro: 'arquivo_grande_demais' };
  const mime = detectarTipo(buf);
  if (!mime) return { erro: 'tipo_nao_permitido' };
  if (ehImagem(mime) && buf.length > LIMITE_IMAGEM_BYTES) return { erro: 'imagem_grande_demais' };
  return { mime };
}

// Nome do arquivo enviado: só serve para mostrar de volta. Remove caminho e
// caracteres de controle e corta o tamanho. O arquivo em si é guardado por UUID.
export const limparNomeOriginal = (nome) => {
  const base = String(nome ?? '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return base ? base.slice(0, 200) : null;
};
