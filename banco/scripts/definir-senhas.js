// Liga o login dos papéis simbio_app (API) e simbio_leitura (relatórios) com as
// senhas do .env. Rode uma vez depois do `npm run migrar`, e de novo se trocar a senha.
// Uso: npm run senhas
// As senhas nunca são impressas nem gravadas em arquivo versionado.
const { Client } = require('pg');

const PAPEIS = [
  { papel: 'simbio_app', variavel: 'SENHA_SIMBIO_APP' },
  { papel: 'simbio_leitura', variavel: 'SENHA_SIMBIO_LEITURA' },
];

async function main() {
  const url = process.env.DATABASE_URL_MIGRACAO;
  if (!url) throw new Error('Defina DATABASE_URL_MIGRACAO no .env.');

  const cliente = new Client({ connectionString: url });
  await cliente.connect();
  try {
    for (const { papel, variavel } of PAPEIS) {
      const senha = process.env[variavel];
      if (!senha) { console.log(`${papel}: ${variavel} vazio, pulei.`); continue; }
      if (senha.length < 24) throw new Error(`${variavel} precisa ter pelo menos 24 caracteres.`);
      // ALTER ROLE não aceita parâmetro ($1): escapeLiteral evita injeção.
      await cliente.query(`ALTER ROLE ${papel} LOGIN PASSWORD ${cliente.escapeLiteral(senha)}`);
      console.log(`${papel}: login ativado.`);
    }
  } finally {
    await cliente.end();
  }
}

main().catch(e => { console.error(e.message); process.exit(1); });
