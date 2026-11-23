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
// Hospedagem compartilhada (cPanel) costuma não ter as extensões citext e pgcrypto:
//  - gen_random_uuid() já vem embutida no PostgreSQL 13+; abaixo dele, criamos uma igual.
//  - citext vira text, com a regra de que e-mail é sempre gravado em minúsculas
//    (a API já normaliza; o CHECK garante) e matéria única sem diferenciar maiúsculas.
const semExtensoes = (conteudo) => conteudo
  .replace(/^CREATE EXTENSION IF NOT EXISTS (pgcrypto|citext);.*$/gm, '-- (extensão $1 removida: não existe nesta hospedagem)')
  .replace(/\bcitext\b/g, 'text')
  // PostgreSQL 10: gatilho com "EXECUTE PROCEDURE" (o "EXECUTE FUNCTION" só existe do 11 em diante;
  // o jeito antigo funciona em todas as versões)
  .replace(/EXECUTE FUNCTION/g, 'EXECUTE PROCEDURE');

sql += `
-- gen_random_uuid(): o PostgreSQL 13+ já tem (pg_catalog, que vem antes no caminho de busca e é a usada).
-- Esta cópia em public só entra em ação em versão mais antiga. Sem blocos aninhados (o phpPgAdmin não entende).
CREATE OR REPLACE FUNCTION public.gen_random_uuid() RETURNS uuid LANGUAGE sql VOLATILE AS $$
  SELECT (lpad(to_hex((random()*4294967295)::bigint), 8, '0') || '-' ||
          lpad(to_hex((random()*65535)::int), 4, '0') || '-4' ||
          lpad(to_hex((random()*4095)::int), 3, '0') || '-' ||
          to_hex(8 + (random()*3)::int) || lpad(to_hex((random()*4095)::int), 3, '0') || '-' ||
          lpad(to_hex((random()*281474976710655)::bigint), 12, '0'))::uuid
$$;
`;

for (const nome of arquivos) {
  const conteudo = fs.readFileSync(path.join(pasta, nome), 'utf8');
  const hash = crypto.createHash('sha256').update(conteudo).digest('hex');   // hash do ORIGINAL (igual ao migrar.js)
  sql += `\n-- ─────────────── ${nome} ───────────────\n${semExtensoes(conteudo)}\n`;
  if (nome === '001_base.sql') {
    sql += `
-- Sem citext: e-mail sempre em minúsculas; matéria e e-mail do responsável sem diferenciar maiúsculas
ALTER TABLE usuarios ADD CONSTRAINT usuarios_email_minusculo CHECK (email = lower(email));
CREATE UNIQUE INDEX materias_nome_sem_caixa ON materias (lower(nome));
`;
  }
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
