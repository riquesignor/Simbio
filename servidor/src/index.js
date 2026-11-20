import { carregarConfig } from './config.js';
import { criarDb, criarPool } from './db.js';
import { criarEnviadorDeEmail } from './email.js';
import { criarApp } from './app.js';

let cfg;
try { cfg = carregarConfig(); }
catch (e) { console.error(e.message); process.exit(1); }

const pool = criarPool(cfg);
const db = criarDb(pool);
const app = criarApp({ cfg, db, enviarEmail: criarEnviadorDeEmail(cfg) });

// Confere a conexão e o papel ANTES de aceitar requisições
try {
  const { rows } = await pool.query(`SELECT current_user AS papel, (SELECT count(*) FROM materias) AS materias`);
  if (rows[0].papel !== 'simbio_app') {
    console.warn(`Atenção: conectado como "${rows[0].papel}". A API deve usar o papel simbio_app.`);
  }
  console.log(`Banco ok (papel ${rows[0].papel}, ${rows[0].materias} matérias).`);
} catch (e) {
  console.error('Não consegui conectar ao banco:', e.message);
  process.exit(1);
}

const servidor = app.listen(cfg.PORT, () => console.log(`API do Simbio na porta ${cfg.PORT} (${cfg.NODE_ENV})`));

// Desligamento limpo (Render/Railway mandam SIGTERM ao reiniciar)
for (const sinal of ['SIGTERM', 'SIGINT']) {
  process.on(sinal, () => servidor.close(() => pool.end().then(() => process.exit(0))));
}
