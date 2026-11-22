import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { criarArmazenamentoSupabase } from '../src/armazenamento/supabase.js';

// Imita a API REST do Supabase Storage para testar o driver sem internet
let servidor, url;
const guardados = new Map();
const pedidos = [];
before(async () => {
  servidor = http.createServer((req, res) => {
    pedidos.push({ metodo: req.method, caminho: req.url, apikey: req.headers.apikey, auth: req.headers.authorization });
    if (req.headers.apikey !== 'sb_secret_chave_de_teste_123456') { res.writeHead(401); return res.end('{"message":"Invalid API key"}'); }
    const m = req.url.match(/^\/storage\/v1\/object\/arquivos\/(.+)$/);
    if (!m) { res.writeHead(400); return res.end(); }
    const chave = decodeURIComponent(m[1]);
    const partes = [];
    req.on('data', p => partes.push(p)).on('end', () => {
      if (req.method === 'POST') {
        if (guardados.has(chave)) { res.writeHead(400); return res.end('{"statusCode":"409","error":"Duplicate"}'); }
        guardados.set(chave, Buffer.concat(partes)); res.writeHead(200); return res.end('{"Key":"ok"}');
      }
      if (!guardados.has(chave)) { res.writeHead(400); return res.end('{"statusCode":"404","error":"not_found","message":"Object not found"}'); }
      if (req.method === 'GET') { res.writeHead(200); return res.end(guardados.get(chave)); }
      if (req.method === 'DELETE') { guardados.delete(chave); res.writeHead(200); return res.end('[]'); }
    });
  });
  await new Promise(r => servidor.listen(0, r));
  url = `http://127.0.0.1:${servidor.address().port}/`;
});
after(() => servidor.close());

describe('Armazenamento no Supabase Storage', () => {
  it('salva, lê e apaga; arquivo inexistente vira null', async () => {
    const a = criarArmazenamentoSupabase({ url, chave: 'sb_secret_chave_de_teste_123456', bucket: 'arquivos' });
    const id = randomUUID();
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    await a.salvar(id, bytes);
    assert.ok(guardados.has(`${id.slice(0, 2)}/${id}`), 'guardado na subpasta');
    assert.deepEqual(await a.ler(id), bytes);
    await a.apagar(id);
    assert.equal(await a.ler(id), null);
    await a.apagar(id);   // apagar de novo não dá erro
    assert.ok(pedidos.every(p => !p.auth), 'chave nova vai só no apikey');
  });

  it('não sobrescreve, recusa chave de arquivo estranha e mostra erro claro com chave errada', async () => {
    const a = criarArmazenamentoSupabase({ url, chave: 'sb_secret_chave_de_teste_123456', bucket: 'arquivos' });
    const id = randomUUID();
    await a.salvar(id, Buffer.from('a'));
    await assert.rejects(a.salvar(id, Buffer.from('b')), /salvar/);
    await assert.rejects(a.ler('../../etc/passwd'), /inválida/);
    const errada = criarArmazenamentoSupabase({ url, chave: 'sb_secret_outra_chave_qualquer', bucket: 'arquivos' });
    await assert.rejects(errada.ler(id), /401/);
    assert.throws(() => criarArmazenamentoSupabase({ url, bucket: 'arquivos' }), /SUPABASE_CHAVE/);
  });
});
