import fs from 'node:fs/promises';
import path from 'node:path';

// Driver de arquivos em disco local (desenvolvimento).
//
// Para a produção, crie outro driver (S3 ou compatível) com ESTES MESMOS 3 métodos:
//   salvar(chave, buffer) · ler(chave) → Buffer | null · apagar(chave)
// e escolha qual usar em armazenamento/index.js. O resto da API não muda.
//
// A `chave` é sempre gerada pelo servidor (UUID). Nunca vem do cliente.
const CHAVE_VALIDA = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function criarArmazenamentoEmDisco(dir) {
  const raiz = path.resolve(dir);

  const caminhoDe = (chave) => {
    if (!CHAVE_VALIDA.test(chave)) throw new Error('Chave de arquivo inválida');
    // subpastas pelos 2 primeiros caracteres evitam uma pasta com milhares de arquivos
    return path.join(raiz, chave.slice(0, 2), chave);
  };

  return {
    nome: 'disco',
    async salvar(chave, buffer) {
      const destino = caminhoDe(chave);
      await fs.mkdir(path.dirname(destino), { recursive: true });
      await fs.writeFile(destino, buffer, { flag: 'wx' });   // wx: nunca sobrescreve
    },
    async ler(chave) {
      try { return await fs.readFile(caminhoDe(chave)); }
      catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    },
    async apagar(chave) {
      try { await fs.unlink(caminhoDe(chave)); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    },
  };
}
