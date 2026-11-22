import { criarArmazenamentoEmDisco } from './disco.js';
import { criarArmazenamentoSupabase } from './supabase.js';

// Escolhe o driver pela configuração. Para adicionar S3 (ou outro):
//   1) crie armazenamento/s3.js com salvar/ler/apagar (veja disco.js)
//   2) acrescente 's3' em ARMAZENAMENTO_DRIVER (config.js) e um `case` aqui
export function criarArmazenamento(cfg) {
  switch (cfg.ARMAZENAMENTO_DRIVER) {
    case 'supabase':
      try {
        return criarArmazenamentoSupabase({ url: cfg.SUPABASE_URL, chave: cfg.SUPABASE_CHAVE, bucket: cfg.SUPABASE_BUCKET });
      } catch (e) {
        // configuração incompleta não derruba a API: avisa e usa o disco
        console.error(`⚠️ ${e.message} Usando o disco por enquanto (no Render grátis, os arquivos somem ao reiniciar).`);
        return criarArmazenamentoEmDisco(cfg.ARMAZENAMENTO_DIR);
      }
    case 'disco':
    default:
      return criarArmazenamentoEmDisco(cfg.ARMAZENAMENTO_DIR);
  }
}
