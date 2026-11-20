import pg from 'pg';

// Cria o acesso ao banco em cima de um "pool" (o do pg, ou um falso nos testes).
//
// transacao(fn, { usuarioId, sistema }) abre uma transação e diz ao banco QUEM está
// logado (set_config 'app.usuario_id'). A partir daí o Row Level Security do
// banco só devolve o que essa pessoa pode ver, mesmo que uma rota esqueça de checar.
// Dentro de `fn`, use SEMPRE o cliente recebido (c.query), nunca db.query: misturar
// os dois prende uma conexão esperando a outra.
export function criarDb(pool) {
  async function transacao(fn, { usuarioId = null, sistema = false } = {}) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      if (usuarioId) await c.query(`SELECT set_config('app.usuario_id', $1, true)`, [usuarioId]);
      if (sistema) await c.query(`SELECT set_config('app.sistema', 'on', true)`);
      const resultado = await fn(c);
      await c.query('COMMIT');
      return resultado;
    } catch (e) {
      try { await c.query('ROLLBACK'); } catch { /* conexão já caiu */ }
      throw e;
    } finally {
      c.release();
    }
  }
  return { transacao, query: (texto, params) => pool.query(texto, params), pool };
}

// Colunas do tipo DATE (ex.: data de um lembrete) chegam como texto 'AAAA-MM-DD'.
// Sem isso o driver as transforma em Date no fuso do SERVIDOR e o dia pode "andar" um.
pg.types.setTypeParser(1082, (v) => v);

export function criarPool(cfg) {
  const pool = new pg.Pool({
    connectionString: cfg.DATABASE_URL,
    max: cfg.DB_POOL_MAX,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  // Erro numa conexão ociosa não pode derrubar o servidor
  pool.on('error', (e) => console.error('Conexão ociosa com o banco falhou:', e.message));
  return pool;
}
