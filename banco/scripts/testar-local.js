// Testa as migrações num PostgreSQL embutido (PGlite), sem precisar de servidor.
// Uso: npm test
// Aplica 001..003 e tenta "atacar" as regras: ler conversa alheia, dar XP para si,
// avaliar errado, equipar item não comprado etc. Tudo isso tem que FALHAR.
const fs = require('fs');
const path = require('path');

const PASTA = path.join(__dirname, '..', 'migrations');
let ok = 0, falhas = 0;

const passou = (nome) => { ok++; console.log(`  ✓ ${nome}`); };
const falhou = (nome, det) => { falhas++; console.log(`  ✗ ${nome}${det ? ` — ${det}` : ''}`); };

async function main() {
  const { PGlite } = await import('@electric-sql/pglite');
  const { citext } = await import('@electric-sql/pglite/contrib/citext');
  const { pgcrypto } = await import('@electric-sql/pglite/contrib/pgcrypto');
  const db = await PGlite.create({ extensions: { citext, pgcrypto } });

  // ── 1. migrações ──
  console.log('Migrações');
  for (const nome of fs.readdirSync(PASTA).filter(n => n.endsWith('.sql')).sort()) {
    try { await db.exec(fs.readFileSync(path.join(PASTA, nome), 'utf8')); passou(nome); }
    catch (e) { falhou(nome, e.message); throw new Error('Migração quebrada, parei.'); }
  }

  // ── dados de teste (como dono, sem RLS) ──
  const um = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const novoUsuario = async (email, nome, ra) =>
    (await um(`INSERT INTO usuarios (email, nome_completo, ra, status) VALUES ($1, $2, $3, 'ativo') RETURNING id`, [email, nome, ra])).id;
  const ana = await novoUsuario('ana@escolas.anchieta.br', 'Ana Souza', 'RA1');
  const beto = await novoUsuario('beto@escolas.anchieta.br', 'Beto Lima', 'RA2');
  const caio = await novoUsuario('caio@escolas.anchieta.br', 'Caio Melo', 'RA3');
  const [a, b] = [ana, beto].sort();
  const conversa = (await um(`INSERT INTO conversas (tipo, par_a, par_b) VALUES ('direta', $1, $2) RETURNING id`, [a, b])).id;
  await db.query(`INSERT INTO conversa_membros (conversa_id, usuario_id) VALUES ($1, $2), ($1, $3)`, [conversa, ana, beto]);
  await db.query(`INSERT INTO mensagens (conversa_id, remetente_id, conteudo) VALUES ($1, $2, 'oi Beto')`, [conversa, ana]);
  await db.query(`INSERT INTO resumos (autor_id, titulo, privado) VALUES ($1, 'Rascunho secreto', true), ($1, 'Resumo aberto', false)`, [ana]);

  // ── helpers: agir como a API (papel simbio_app) logada como alguém ──
  const comoApp = async (uid) => {
    await db.exec('RESET ROLE');
    await db.query(`SELECT set_config('app.usuario_id', $1, false), set_config('app.sistema', '', false)`, [uid || '']);
    await db.exec('SET ROLE simbio_app');
  };
  const deveFalhar = async (nome, fn) => {
    try { await fn(); falhou(nome, 'era para dar erro e passou'); }
    catch { passou(nome); }
  };
  const igual = (nome, real, esperado) =>
    real === esperado ? passou(nome) : falhou(nome, `esperado ${esperado}, veio ${real}`);
  const contar = async (sql, p = []) => Number((await um(sql, p)).n);

  // ── 2. conversas e mensagens ──
  console.log('Conversas e mensagens (RLS)');
  await comoApp(ana);
  igual('Ana lê a própria conversa', await contar('SELECT count(*) n FROM mensagens'), 1);
  await comoApp(caio);
  igual('Caio NÃO lê conversa de Ana e Beto', await contar('SELECT count(*) n FROM mensagens'), 0);
  await deveFalhar('Caio NÃO consegue mandar mensagem na conversa deles', () =>
    db.query(`INSERT INTO mensagens (conversa_id, remetente_id, conteudo) VALUES ($1, $2, 'intruso')`, [conversa, caio]));
  await comoApp(beto);
  await deveFalhar('Beto NÃO manda mensagem em nome da Ana', () =>
    db.query(`INSERT INTO mensagens (conversa_id, remetente_id, conteudo) VALUES ($1, $2, 'falsa')`, [conversa, ana]));
  await comoApp(null);
  igual('Sem usuário logado não vê nada', await contar('SELECT count(*) n FROM mensagens'), 0);

  // limpar conversa: só some de vez quando os dois limparam
  await comoApp(ana);
  await db.query(`UPDATE conversa_membros SET limpa_em = now() WHERE conversa_id = $1 AND usuario_id = $2`, [conversa, ana]);
  igual('Faxina não apaga enquanto só Ana limpou', (await um('SELECT faxinar_conversa($1) n', [conversa])).n, 0);
  await comoApp(beto);
  await db.query(`UPDATE conversa_membros SET limpa_em = now() WHERE conversa_id = $1 AND usuario_id = $2`, [conversa, beto]);
  igual('Faxina apaga quando os dois limparam', (await um('SELECT faxinar_conversa($1) n', [conversa])).n, 1);
  await comoApp(caio);
  await deveFalhar('Caio NÃO roda faxina em conversa alheia', () => db.query('SELECT faxinar_conversa($1)', [conversa]));

  // ── 3. gamificação ──
  console.log('Gamificação');
  await comoApp(ana);
  await deveFalhar('API NÃO altera XP direto na tabela', () =>
    db.query(`UPDATE usuarios SET xp_total = 99999 WHERE id = $1`, [ana]));
  const ganho = await um(`SELECT * FROM registrar_movimento($1, 'checkin', 10, 5)`, [ana]);
  igual('registrar_movimento soma XP', ganho.xp_total, 10);
  const queda = await um(`SELECT * FROM registrar_movimento($1, 'decaimento', -500, 0)`, [ana]);
  igual('Decaimento para no zero (não fica negativo)', queda.xp_total, 0);
  igual('Ledger registra só o que foi aplicado (-10)', queda.xp_aplicado, -10);
  await deveFalhar('Compra sem Sementes suficientes é recusada', () =>
    db.query(`SELECT * FROM registrar_movimento($1, 'compra', 0, -1000)`, [ana]));
  await deveFalhar('Ledger NÃO pode ser apagado', () => db.query('DELETE FROM movimentos_xp'));
  igual('Ledger tem as 2 linhas', await contar('SELECT count(*) n FROM movimentos_xp WHERE usuario_id = $1', [ana]), 2);

  // loja
  await db.exec('RESET ROLE');
  await deveFalhar('NÃO equipa item que não comprou', () =>
    db.query(`INSERT INTO usuario_equipados (usuario_id, ancora, cosmetico_id) VALUES ($1, 'cabeca', 'chapeu_bone')`, [ana]));
  await db.query(`INSERT INTO usuario_itens (usuario_id, cosmetico_id) VALUES ($1, 'acs_oculos')`, [ana]);
  await deveFalhar('NÃO equipa óculos no slot da cabeça', () =>
    db.query(`INSERT INTO usuario_equipados (usuario_id, ancora, cosmetico_id) VALUES ($1, 'cabeca', 'acs_oculos')`, [ana]));
  await db.query(`INSERT INTO usuario_equipados (usuario_id, ancora, cosmetico_id) VALUES ($1, 'olhos', 'acs_oculos')`, [ana]);
  passou('Equipa item comprado no slot certo');

  // ── 4. elos ──
  console.log('Elos e avaliação');
  const sol = (await um(`INSERT INTO match_solicitacoes (de_id, para_id) VALUES ($1, $2) RETURNING id`, [ana, beto])).id;
  await deveFalhar('NÃO cria 2ª solicitação pendente entre o mesmo par (direção inversa)', () =>
    db.query(`INSERT INTO match_solicitacoes (de_id, para_id) VALUES ($1, $2)`, [beto, ana]));
  const elo = (await um(`INSERT INTO elos (usuario_a, usuario_b, aluno_id, solicitacao_id) VALUES ($1, $2, $3, $4) RETURNING id`, [a, b, ana, sol])).id;
  await deveFalhar('NÃO cria 2º elo ativo para o mesmo par', () =>
    db.query(`INSERT INTO elos (usuario_a, usuario_b, aluno_id) VALUES ($1, $2, $3)`, [a, b, ana]));
  await comoApp(ana);
  await deveFalhar('"Entendeu" com 3 estrelas é recusado (regra 4–5)', () =>
    db.query(`INSERT INTO avaliacoes_professor (elo_id, aluno_id, professor_id, estrelas, entendeu) VALUES ($1, $2, $3, 3, true)`, [elo, ana, beto]));
  await db.query(`INSERT INTO avaliacoes_professor (elo_id, aluno_id, professor_id, estrelas, entendeu) VALUES ($1, $2, $3, 5, true)`, [elo, ana, beto]);
  passou('Avaliação válida (5 estrelas, entendeu)');
  await deveFalhar('NÃO avalia o mesmo elo duas vezes', () =>
    db.query(`INSERT INTO avaliacoes_professor (elo_id, aluno_id, professor_id, estrelas, entendeu) VALUES ($1, $2, $3, 4, true)`, [elo, ana, beto]));
  await comoApp(caio);
  igual('Caio NÃO vê o elo de Ana e Beto', await contar('SELECT count(*) n FROM elos'), 0);

  // ── 5. resumos e lembretes ──
  console.log('Resumos e lembretes');
  await comoApp(beto);
  igual('Beto vê só o resumo público da Ana', await contar('SELECT count(*) n FROM resumos'), 1);
  await comoApp(ana);
  igual('Ana vê os dois resumos dela', await contar('SELECT count(*) n FROM resumos'), 2);
  const resumo = (await um(`SELECT id FROM resumos WHERE NOT privado`)).id;
  await deveFalhar('Autora NÃO avalia o próprio resumo', () =>
    db.query(`INSERT INTO resumo_avaliacoes (resumo_id, usuario_id, nota) VALUES ($1, $2, 5)`, [resumo, ana]));
  await db.query(`INSERT INTO lembretes (usuario_id, data, titulo) VALUES ($1, current_date, 'Prova')`, [ana]);
  await comoApp(beto);
  igual('Beto NÃO vê lembrete da Ana', await contar('SELECT count(*) n FROM lembretes'), 0);
  await deveFalhar('Beto NÃO cria lembrete em nome da Ana', () =>
    db.query(`INSERT INTO lembretes (usuario_id, data, titulo) VALUES ($1, current_date, 'x')`, [ana]));

  // ── 6. tarefas do servidor e relatórios ──
  console.log('Tarefas do servidor e relatórios');
  await db.exec('RESET ROLE');
  await db.query(`SELECT set_config('app.usuario_id', '', false), set_config('app.sistema', 'on', false)`);
  await db.exec('SET ROLE simbio_app');
  igual('Cron (app.sistema) vê todos os lembretes', await contar('SELECT count(*) n FROM lembretes'), 1);
  await db.exec('RESET ROLE');
  await db.exec('SET ROLE simbio_leitura');
  await deveFalhar('Papel de relatório NÃO lê mensagens', () => db.query('SELECT count(*) FROM mensagens'));
  await deveFalhar('Papel de relatório NÃO lê hash de senha', () => db.query('SELECT senha_hash FROM usuarios'));
  igual('Papel de relatório lê o ranking', await contar(`SELECT count(*) n FROM usuarios WHERE status = 'ativo'`), 3);
  await db.exec('RESET ROLE');

  // ── 7. integridade de cadastro ──
  console.log('Cadastro');
  await deveFalhar('E-mail duplicado (maiúsculas) é recusado', () =>
    db.query(`INSERT INTO usuarios (email, nome_completo, ra) VALUES ('ANA@escolas.anchieta.br', 'Outra Ana', 'RA9')`));
  await deveFalhar('XP negativo é recusado', () =>
    db.query(`INSERT INTO usuarios (email, nome_completo, ra, xp_total) VALUES ('z@escolas.anchieta.br', 'Zé', 'RA8', -1)`));

  // ── 8. exclusão de conta (LGPD) ──
  console.log('Exclusão de conta');
  const saida = await novoUsuario('saida@escolas.anchieta.br', 'Pessoa Saindo', 'RA7');
  await db.query(`INSERT INTO auditoria (usuario_id, acao) VALUES ($1, 'login')`, [saida]);
  await db.query(`INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, 'h', now() + interval '1 day')`, [saida]);
  try {
    await db.query('DELETE FROM usuarios WHERE id = $1', [saida]);
    passou('Apagar quem tem histórico de auditoria funciona');
    igual('Linha de auditoria continua, sem dono', await contar(`SELECT count(*) n FROM auditoria WHERE usuario_id IS NULL AND acao = 'login'`), 1);
    igual('Sessões somem junto', await contar('SELECT count(*) n FROM sessoes WHERE usuario_id = $1', [saida]), 0);
  } catch (e) { falhou('Apagar quem tem histórico de auditoria funciona', e.message); }
  await deveFalhar('Auditoria continua imutável (não dá pra editar a ação)', () =>
    db.query(`UPDATE auditoria SET acao = 'adulterada'`));
  await deveFalhar('Quem tem XP no ledger NÃO é apagado de verdade (anonimiza)', () =>
    db.query('DELETE FROM usuarios WHERE id = $1', [ana]));

  await db.close();
  console.log(`\n${ok} passaram, ${falhas} falharam.`);
  if (falhas) process.exit(1);
}

main().catch(e => { console.error('\nERRO:', e.message); process.exit(1); });
