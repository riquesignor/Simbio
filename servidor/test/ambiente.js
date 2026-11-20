import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { carregarConfig } from '../src/config.js';
import { criarDb } from '../src/db.js';
import { criarApp } from '../src/app.js';
import { criarArmazenamentoEmDisco } from '../src/armazenamento/disco.js';
import { criarEnviadorPush } from '../src/push/enviar.js';

const MIGRACOES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'banco', 'migrations');

// PGlite é um PostgreSQL de verdade rodando dentro do Node. Só tem UMA conexão,
// então um "pool" falso faz fila: uma transação por vez.
function criarPoolFalso(pg) {
  let cauda = Promise.resolve();
  const entrar = () => {
    let liberar;
    const anterior = cauda;
    cauda = new Promise(r => { liberar = r; });
    return anterior.then(() => liberar);
  };
  return {
    async connect() {
      const liberar = await entrar();
      return { query: (t, p) => pg.query(t, p), release: liberar };
    },
    async query(t, p) {
      const liberar = await entrar();
      try { return await pg.query(t, p); } finally { liberar(); }
    },
  };
}

export async function criarAmbiente({ limites } = {}) {
  const pg = await PGlite.create({ extensions: { citext, pgcrypto } });
  for (const nome of fs.readdirSync(MIGRACOES).filter(n => n.endsWith('.sql')).sort()) {
    await pg.exec(fs.readFileSync(path.join(MIGRACOES, nome), 'utf8'));
  }
  // A API roda como `simbio_app` (sujeita ao RLS), igual em produção
  await pg.exec('SET ROLE simbio_app');

  const cfg = carregarConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://nao-usado',
    JWT_SECRET: 'segredo-de-teste-com-mais-de-trinta-e-dois-caracteres',
    URL_PUBLICA: 'http://api.teste',
    ORIGENS_PERMITIDAS: 'https://app.teste',
    EMAIL_MODO: 'console',
    CRON_SECRET: 'segredo-das-tarefas-de-teste-com-mais-de-32-caracteres',
  });
  const db = criarDb(criarPoolFalso(pg));

  // arquivos num diretório temporário, apagado no fim
  const dirArquivos = fs.mkdtempSync(path.join(os.tmpdir(), 'simbio-arquivos-'));
  const armazenamento = criarArmazenamentoEmDisco(dirArquivos);

  // "mensageiro" falso: guarda o que seria enviado ao FCM. `responder` troca a resposta por teste.
  const envios = [];
  let responder = (tokens) => tokens.map(() => ({ ok: true }));
  const mensageiro = {
    nome: 'teste',
    async enviar(tokens, msg) { envios.push({ tokens, msg }); return responder(tokens, msg); },
  };
  const enviarPush = criarEnviadorPush({ db, mensageiro });

  const emails = [];
  const enviarEmail = async (m) => { emails.push(m); };
  const app = criarApp({
    cfg, db, enviarEmail, armazenamento, enviarPush,
    limites: limites ?? {
      global: { windowMs: 60_000, max: 10_000 },
      auth: { windowMs: 60_000, max: 10_000 },
      login: { windowMs: 60_000, max: 5 },
      upload: { windowMs: 60_000, max: 10_000 },
    },
  });
  const servidor = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${servidor.address().port}`;

  // chamada HTTP simples
  async function http(metodo, rota, { corpo, token, cookie, cabecalhos = {}, form, bytes } = {}) {
    const h = { ...cabecalhos };
    if (token) h.authorization = `Bearer ${token}`;
    if (cookie) h.cookie = cookie;
    let body;
    if (form) { h['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    else if (bytes !== undefined) { h['content-type'] ??= 'application/octet-stream'; body = bytes; }
    else if (corpo !== undefined) { h['content-type'] = 'application/json'; body = JSON.stringify(corpo); }
    const res = await fetch(base + rota, { method: metodo, headers: h, body, redirect: 'manual' });
    const texto = await res.text();
    let json = null;
    try { json = JSON.parse(texto); } catch { /* era HTML ou vazio */ }
    return { status: res.status, json, texto, cookies: res.headers.getSetCookie?.() ?? [], headers: res.headers };
  }

  // como o DONO do banco (para preparar/inspecionar dados, fora do RLS)
  async function comoDono(fn) {
    await pg.exec('RESET ROLE');
    try { return await fn(pg); } finally { await pg.exec('SET ROLE simbio_app'); }
  }

  // pega o token do último e-mail enviado a alguém
  const tokenDoEmail = (para) => {
    const m = [...emails].reverse().find(x => x.para === para);
    const achado = m?.texto.match(/token=([A-Za-z0-9_-]+)/);
    return achado?.[1] ?? null;
  };

  return {
    pg, cfg, http, emails, comoDono, tokenDoEmail, armazenamento, dirArquivos, enviarPush, envios,
    responderPush: (fn) => { responder = fn; },
    fechar: async () => {
      await new Promise(r => servidor.close(r));
      await pg.close();
      fs.rmSync(dirArquivos, { recursive: true, force: true });
    },
  };
}
