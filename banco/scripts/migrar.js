// Aplica as migrações de migrations/ em ordem, cada uma em sua própria transação.
// Uso: npm run migrar   (lê DATABASE_URL_MIGRACAO do .env — a conexão do DONO do banco)
//
// Guarda o que já rodou em `schema_migracoes` com o hash do arquivo: se alguém
// editar uma migração já aplicada, o script para e avisa (crie uma nova, ex. 004_...).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');

const PASTA = path.join(__dirname, '..', 'migrations');

async function main() {
  const url = process.env.DATABASE_URL_MIGRACAO;
  if (!url) throw new Error('Defina DATABASE_URL_MIGRACAO no .env (conexão do dono do banco).');

  const cliente = new Client({ connectionString: url });
  await cliente.connect();
  try {
    await cliente.query(`
      CREATE TABLE IF NOT EXISTS schema_migracoes (
        nome        text PRIMARY KEY,
        sha256      text NOT NULL,
        aplicada_em timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await cliente.query('SELECT nome, sha256 FROM schema_migracoes');
    const aplicadas = new Map(rows.map(r => [r.nome, r.sha256]));

    const arquivos = fs.readdirSync(PASTA).filter(n => /^\d{3}_.+\.sql$/.test(n)).sort();
    let novas = 0;
    for (const nome of arquivos) {
      const sql = fs.readFileSync(path.join(PASTA, nome), 'utf8');
      const hash = crypto.createHash('sha256').update(sql).digest('hex');
      if (aplicadas.has(nome)) {
        if (aplicadas.get(nome) !== hash) {
          throw new Error(`${nome} já foi aplicada e o arquivo mudou. Não edite migrações antigas: crie uma nova.`);
        }
        continue;
      }
      process.stdout.write(`Aplicando ${nome}... `);
      await cliente.query('BEGIN');
      try {
        await cliente.query(sql);
        await cliente.query('INSERT INTO schema_migracoes (nome, sha256) VALUES ($1, $2)', [nome, hash]);
        await cliente.query('COMMIT');
        console.log('ok');
        novas++;
      } catch (e) {
        await cliente.query('ROLLBACK');
        console.log('ERRO');
        throw new Error(`${nome}: ${e.message}`);
      }
    }
    console.log(novas ? `${novas} migração(ões) aplicada(s).` : 'Banco já está atualizado.');
  } finally {
    await cliente.end();
  }
}

main().catch(e => { console.error(e.message); process.exit(1); });
