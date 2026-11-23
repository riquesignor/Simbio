// Gera banco/cpanel/instalar.sql: TODAS as migrações num arquivo só, para colar ou
// enviar no phpPgAdmin (hospedagem cPanel, onde não dá para rodar `npm run migrar`).
//
// Também registra cada migração em schema_migracoes com o mesmo hash que o
// scripts/migrar.js usa, então depois dá para continuar com `npm run migrar`
// (migrações novas) sem reaplicar as antigas.
//
// Uso: node scripts/gerar-instalar-cpanel.js
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const raiz = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pasta = path.join(raiz, 'migrations');
const arquivos = fs.readdirSync(pasta).filter(n => n.endsWith('.sql')).sort();

let sql = `-- ═══ Simbio · instalação do banco no cPanel (gerado por scripts/gerar-instalar-cpanel.js) ═══
-- ANTES de rodar: crie no cPanel os usuários simbio_app e simbio_leitura (Bancos de dados PostgreSQL).
-- Rode UMA vez, no banco simbio_simbio, pelo phpPgAdmin (aba SQL). Tudo ou nada: se der erro, nada fica pela metade.
BEGIN;

CREATE TABLE IF NOT EXISTS schema_migracoes (
  nome        text PRIMARY KEY,
  sha256      text NOT NULL,
  aplicada_em timestamptz NOT NULL DEFAULT now()
);
`;
for (const nome of arquivos) {
  const conteudo = fs.readFileSync(path.join(pasta, nome), 'utf8');
  const hash = crypto.createHash('sha256').update(conteudo).digest('hex');
  sql += `\n-- ─────────────── ${nome} ───────────────\n${conteudo}\n`;
  sql += `INSERT INTO schema_migracoes (nome, sha256) VALUES ('${nome}', '${hash}');\n`;
}
sql += `
COMMIT;

-- Conferência (deve listar as ${arquivos.length} migrações):
SELECT nome, aplicada_em FROM schema_migracoes ORDER BY nome;
`;

fs.mkdirSync(path.join(raiz, 'cpanel'), { recursive: true });
fs.writeFileSync(path.join(raiz, 'cpanel', 'instalar.sql'), sql);
console.log(`banco/cpanel/instalar.sql gerado com ${arquivos.length} migrações (${Math.round(sql.length / 1024)} KB)`);
