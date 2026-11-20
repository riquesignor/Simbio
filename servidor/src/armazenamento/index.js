import { criarArmazenamentoEmDisco } from './disco.js';

// Escolhe o driver pela configuração. Para adicionar S3 (ou outro):
//   1) crie armazenamento/s3.js com salvar/ler/apagar (veja disco.js)
//   2) acrescente 's3' em ARMAZENAMENTO_DRIVER (config.js) e um `case` aqui
export function criarArmazenamento(cfg) {
  switch (cfg.ARMAZENAMENTO_DRIVER) {
    case 'disco':
    default:
      return criarArmazenamentoEmDisco(cfg.ARMAZENAMENTO_DIR);
  }
}
