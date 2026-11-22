import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { criarAmbiente } from './ambiente.js';

let amb;
before(async () => { amb = await criarAmbiente(); });
after(async () => { await amb.fechar(); });

const SENHA = 'senha-boa-123';
let contador = 0;
const novoAluno = (extra = {}) => {
  contador++;
  return { nome: `Aluno Teste ${contador}`, email: `aluno${contador}@escolas.anchieta.br`, senha: SENHA,
           ra: `RA${1000 + contador}`, serie: '1', curso: 'Regular', sala: 'A', aceiteTermos: true, ...extra };
};
// cadastra + confirma o e-mail (conta de aluno vira "ativo")
async function alunoAtivo(extra) {
  const dados = novoAluno(extra);
  const c = await amb.http('POST', '/auth/cadastro', { corpo: dados });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  const v = await amb.http('POST', '/auth/verificar-email', { corpo: { token: amb.tokenDoEmail(dados.email) } });
  assert.equal(v.status, 200, JSON.stringify(v.json));
  return dados;
}
const entrar = (d, cliente = 'mobile') => amb.http('POST', '/auth/login', { corpo: { email: d.email, senha: d.senha ?? SENHA, cliente } });

describe('Cadastro', () => {
  it('aceita aluno com e-mail da escola, guarda hash Argon2id e envia link', async () => {
    const d = novoAluno();
    const r = await amb.http('POST', '/auth/cadastro', { corpo: d });
    assert.equal(r.status, 201);
    const linha = (await amb.comoDono(pg => pg.query(`SELECT senha_hash, status, tipo FROM usuarios WHERE email = $1`, [d.email]))).rows[0];
    assert.match(linha.senha_hash, /^\$argon2id\$/);
    assert.ok(!linha.senha_hash.includes(d.senha));
    assert.equal(linha.status, 'pendente');
    assert.ok(amb.tokenDoEmail(d.email), 'e-mail com link não foi enviado');
  });

  it('recusa e-mail fora do domínio da escola', async () => {
    const r = await amb.http('POST', '/auth/cadastro', { corpo: novoAluno({ email: 'alguem@gmail.com' }) });
    assert.equal(r.status, 400);
    assert.equal(r.json.erro, 'email_nao_permitido');
  });

  it('recusa senha curta, falta de aceite e RA ausente', async () => {
    assert.equal((await amb.http('POST', '/auth/cadastro', { corpo: novoAluno({ senha: '1234567' }) })).status, 400);
    assert.equal((await amb.http('POST', '/auth/cadastro', { corpo: novoAluno({ aceiteTermos: false }) })).status, 400);
    const semRa = novoAluno(); delete semRa.ra;
    assert.equal((await amb.http('POST', '/auth/cadastro', { corpo: semRa })).status, 400);
  });

  it('IGNORA tipo/status/xp enviados pelo cliente (ninguém vira admin sozinho)', async () => {
    const d = novoAluno({ tipo: 'Administrador', status: 'ativo', xp_total: 99999, moedas_saldo: 500 });
    assert.equal((await amb.http('POST', '/auth/cadastro', { corpo: d })).status, 201);
    const u = (await amb.comoDono(pg => pg.query(`SELECT tipo, status, xp_total, moedas_saldo FROM usuarios WHERE email = $1`, [d.email]))).rows[0];
    assert.deepEqual(u, { tipo: 'Aluno', status: 'pendente', xp_total: 0, moedas_saldo: 0 });
  });

  it('não deixa cadastrar o mesmo e-mail (nem com maiúsculas) nem o mesmo RA', async () => {
    const d = await alunoAtivo();
    const r1 = await amb.http('POST', '/auth/cadastro', { corpo: novoAluno({ email: d.email.toUpperCase() }) });
    assert.equal(r1.status, 409);
    const r2 = await amb.http('POST', '/auth/cadastro', { corpo: novoAluno({ ra: d.ra }) });
    assert.equal(r2.status, 409);
  });

  it('registra o aceite dos termos (LGPD) e a auditoria', async () => {
    const d = novoAluno();
    await amb.http('POST', '/auth/cadastro', { corpo: d });
    const n = await amb.comoDono(async pg => ({
      aceites: (await pg.query(`SELECT count(*)::int n FROM consentimentos c JOIN usuarios u ON u.id = c.usuario_id WHERE u.email = $1`, [d.email])).rows[0].n,
      audit: (await pg.query(`SELECT count(*)::int n FROM auditoria a JOIN usuarios u ON u.id = a.usuario_id WHERE u.email = $1 AND a.acao = 'cadastro'`, [d.email])).rows[0].n,
    }));
    assert.deepEqual(n, { aceites: 2, audit: 1 });
  });
});

describe('Confirmação de e-mail', () => {
  it('login antes de confirmar o e-mail é recusado', async () => {
    const d = novoAluno();
    await amb.http('POST', '/auth/cadastro', { corpo: d });
    const r = await entrar(d);
    assert.equal(r.status, 403);
    assert.equal(r.json.erro, 'email_nao_verificado');
  });

  it('o link (GET) só mostra a página; quem confirma é o botão (POST)', async () => {
    const d = novoAluno();
    await amb.http('POST', '/auth/cadastro', { corpo: d });
    const token = amb.tokenDoEmail(d.email);
    const pagina = await amb.http('GET', `/auth/verificar-email?token=${token}`);
    assert.equal(pagina.status, 200);
    assert.match(pagina.texto, /<form method="post"/);
    assert.equal((await entrar(d)).status, 403, 'abrir o link não pode confirmar sozinho');
    const ok = await amb.http('POST', '/auth/verificar-email', { form: { token } });
    assert.equal(ok.status, 200);
    assert.match(ok.texto, /E-mail confirmado/);
    assert.equal((await entrar(d)).status, 200);
  });

  it('token é de uso único e a página escapa HTML do token', async () => {
    const d = novoAluno();
    await amb.http('POST', '/auth/cadastro', { corpo: d });
    const token = amb.tokenDoEmail(d.email);
    assert.equal((await amb.http('POST', '/auth/verificar-email', { corpo: { token } })).status, 200);
    assert.equal((await amb.http('POST', '/auth/verificar-email', { corpo: { token } })).status, 400);
    const xss = await amb.http('GET', `/auth/verificar-email?token=${encodeURIComponent('"><script>alert(1)</script>')}`);
    assert.ok(!xss.texto.includes('<script>alert(1)'), 'token apareceu sem escape no HTML');
  });

  it('e-mail de funcionário confirma mas fica aguardando aprovação do admin', async () => {
    const email = 'professora@anchieta.br';
    await amb.http('POST', '/auth/cadastro', { corpo: { nome: 'Professora Teste', email, senha: SENHA, aceiteTermos: true } });
    assert.equal((await amb.http('POST', '/auth/verificar-email', { corpo: { token: amb.tokenDoEmail(email) } })).status, 200);
    const r = await entrar({ email });
    assert.equal(r.status, 403);
    assert.equal(r.json.erro, 'aguardando_aprovacao');
  });
});

describe('Login e sessão', () => {
  it('mobile recebe accessToken + refreshToken; /eu devolve o perfil sem hash de senha', async () => {
    const d = await alunoAtivo();
    const r = await entrar(d, 'mobile');
    assert.equal(r.status, 200);
    assert.ok(r.json.accessToken && r.json.refreshToken);
    assert.equal(r.cookies.length, 0);
    const eu = await amb.http('GET', '/eu', { token: r.json.accessToken });
    assert.equal(eu.status, 200);
    assert.equal(eu.json.usuario.email, d.email);
    assert.equal(eu.json.usuario.tipo, 'Aluno');
    assert.ok(!eu.texto.includes('senha_hash') && !eu.texto.includes('argon2'));
  });

  it('web recebe o refresh token em cookie HttpOnly + SameSite=Strict (não no corpo)', async () => {
    const d = await alunoAtivo();
    const r = await entrar(d, 'web');
    assert.equal(r.status, 200);
    assert.equal(r.json.refreshToken, undefined);
    const cookie = r.cookies.find(c => c.startsWith('simbio_refresh='));
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
  });

  it('senha errada e e-mail inexistente dão a MESMA resposta', async () => {
    const d = await alunoAtivo();
    const errada = await amb.http('POST', '/auth/login', { corpo: { email: d.email, senha: 'outra-senha-xyz' } });
    const inexistente = await amb.http('POST', '/auth/login', { corpo: { email: 'ninguem@escolas.anchieta.br', senha: 'outra-senha-xyz' } });
    assert.equal(errada.status, 401);
    assert.deepEqual(errada.json, inexistente.json);
  });

  it('bloqueia depois de várias senhas erradas (429) e registra na auditoria', async () => {
    const d = await alunoAtivo();
    for (let i = 0; i < 5; i++) {
      assert.equal((await amb.http('POST', '/auth/login', { corpo: { email: d.email, senha: 'errada-errada' } })).status, 401);
    }
    assert.equal((await amb.http('POST', '/auth/login', { corpo: { email: d.email, senha: 'errada-errada' } })).status, 429);
    assert.equal((await entrar(d)).status, 429, 'nem a senha certa passa durante o bloqueio');
    const falhas = (await amb.comoDono(pg => pg.query(`SELECT count(*)::int n FROM auditoria a JOIN usuarios u ON u.id = a.usuario_id WHERE u.email = $1 AND a.acao = 'login_falha'`, [d.email]))).rows[0].n;
    assert.equal(falhas, 5);
    // outra conta não é afetada
    const outro = await alunoAtivo();
    assert.equal((await entrar(outro)).status, 200);
  });

  it('rotas protegidas recusam sem token, com token falso e com conta suspensa', async () => {
    assert.equal((await amb.http('GET', '/eu')).status, 401);
    assert.equal((await amb.http('GET', '/eu', { token: 'abc.def.ghi' })).status, 401);
    const d = await alunoAtivo();
    const { json } = await entrar(d);
    await amb.comoDono(pg => pg.query(`UPDATE usuarios SET status = 'suspenso' WHERE email = $1`, [d.email]));
    const eu = await amb.http('GET', '/eu', { token: json.accessToken });
    assert.equal(eu.status, 403, 'suspensão vale na hora, mesmo com token ainda válido');
  });
});

describe('Renovar e encerrar sessão', () => {
  it('refresh troca o token; reusar o antigo derruba TODAS as sessões', async () => {
    const d = await alunoAtivo();
    const { json: s1 } = await entrar(d);
    const r2 = await amb.http('POST', '/auth/refresh', { corpo: { refreshToken: s1.refreshToken, cliente: 'mobile' } });
    assert.equal(r2.status, 200);
    assert.notEqual(r2.json.refreshToken, s1.refreshToken);
    // alguém tenta usar o token antigo (roubado): tudo cai
    const reuso = await amb.http('POST', '/auth/refresh', { corpo: { refreshToken: s1.refreshToken, cliente: 'mobile' } });
    assert.equal(reuso.status, 401);
    const novoTambem = await amb.http('POST', '/auth/refresh', { corpo: { refreshToken: r2.json.refreshToken, cliente: 'mobile' } });
    assert.equal(novoTambem.status, 401, 'o token novo também precisa cair');
  });

  it('refresh por cookie só funciona com o cabeçalho anti-CSRF', async () => {
    const d = await alunoAtivo();
    const login = await entrar(d, 'web');
    const cookie = login.cookies.find(c => c.startsWith('simbio_refresh=')).split(';')[0];
    assert.equal((await amb.http('POST', '/auth/refresh', { cookie, corpo: {} })).status, 401);
    const ok = await amb.http('POST', '/auth/refresh', { cookie, corpo: {}, cabecalhos: { 'x-simbio-web': '1' } });
    assert.equal(ok.status, 200);
    assert.ok(ok.json.accessToken);
  });

  it('logout revoga a sessão', async () => {
    const d = await alunoAtivo();
    const { json } = await entrar(d);
    assert.equal((await amb.http('POST', '/auth/logout', { corpo: { refreshToken: json.refreshToken } })).status, 204);
    const r = await amb.http('POST', '/auth/refresh', { corpo: { refreshToken: json.refreshToken, cliente: 'mobile' } });
    assert.equal(r.status, 401);
  });
});

describe('Senha', () => {
  it('"esqueci a senha" responde igual exista ou não o e-mail e o link redefine uma vez só', async () => {
    const d = await alunoAtivo();
    const existe = await amb.http('POST', '/auth/esqueci-senha', { corpo: { email: d.email } });
    const naoExiste = await amb.http('POST', '/auth/esqueci-senha', { corpo: { email: 'fantasma@escolas.anchieta.br' } });
    assert.equal(existe.status, 202);
    assert.deepEqual(existe.json, naoExiste.json);
    assert.equal(amb.emails.filter(e => e.para === 'fantasma@escolas.anchieta.br').length, 0);

    const { json: antiga } = await entrar(d);
    const token = amb.tokenDoEmail(d.email);
    assert.equal((await amb.http('POST', '/auth/redefinir-senha', { corpo: { token, senha: 'senha-nova-456' } })).status, 200);
    assert.equal((await amb.http('POST', '/auth/redefinir-senha', { corpo: { token, senha: 'outra-senha-789' } })).status, 400, 'token só vale uma vez');
    assert.equal((await entrar(d)).status, 401, 'senha antiga não entra mais');
    assert.equal((await entrar({ ...d, senha: 'senha-nova-456' })).status, 200);
    const sessaoAntiga = await amb.http('POST', '/auth/refresh', { corpo: { refreshToken: antiga.refreshToken, cliente: 'mobile' } });
    assert.equal(sessaoAntiga.status, 401, 'trocar a senha derruba as sessões antigas');
  });

  it('redefinir recusa senha curta e token inventado', async () => {
    assert.equal((await amb.http('POST', '/auth/redefinir-senha', { corpo: { token: 'x'.repeat(43), senha: 'senha-nova-456' } })).status, 400);
    assert.equal((await amb.http('POST', '/auth/redefinir-senha', { corpo: { token: 'x'.repeat(43), senha: '123' } })).status, 400);
  });

  it('alterar senha exige a senha atual e derruba as outras sessões', async () => {
    const d = await alunoAtivo();
    const { json: s } = await entrar(d);
    const errada = await amb.http('POST', '/eu/alterar-senha', { token: s.accessToken, corpo: { senhaAtual: 'nao-e-essa', senhaNova: 'senha-nova-456' } });
    assert.equal(errada.status, 403);
    const ok = await amb.http('POST', '/eu/alterar-senha', { token: s.accessToken, corpo: { senhaAtual: SENHA, senhaNova: 'senha-nova-456' } });
    assert.equal(ok.status, 200);
    assert.equal((await entrar(d)).status, 401);
    assert.equal((await entrar({ ...d, senha: 'senha-nova-456' })).status, 200);
  });
});

describe('Cabeçalhos e limites', () => {
  it('manda cabeçalhos de segurança e não revela o framework', async () => {
    const res = await amb.http('GET', '/saude');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.ok(res.headers.get('content-security-policy'));
  });

  it('CORS só libera os sites da lista (e o mobile, que não manda Origin, passa)', async () => {
    const permitido = await amb.http('GET', '/saude', { cabecalhos: { origin: 'https://app.teste' } });
    const malvado = await amb.http('GET', '/saude', { cabecalhos: { origin: 'https://site-malvado.exemplo' } });
    const mobile = await amb.http('GET', '/saude');
    assert.equal(permitido.headers.get('access-control-allow-origin'), 'https://app.teste');
    assert.equal(permitido.headers.get('access-control-allow-credentials'), 'true');
    assert.equal(malvado.headers.get('access-control-allow-origin'), null, 'site de fora não pode ler a resposta');
    assert.equal(mobile.status, 200);
  });

  it('página de confirmação não pode ser embutida em outro site nem rodar scripts', async () => {
    const r = await amb.http('GET', '/auth/verificar-email?token=abc');
    const csp = r.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /script-src/);
  });

  it('JSON gigante é recusado (413) e rota inexistente dá 404', async () => {
    const grande = await amb.http('POST', '/auth/login', { corpo: { email: 'a@escolas.anchieta.br', senha: 'x'.repeat(150_000) } });
    assert.equal(grande.status, 413);
    assert.equal((await amb.http('GET', '/nao-existe')).status, 404);
  });
});

describe('Reenviar confirmação', () => {
  it('manda link novo, invalida o antigo e não revela quem tem conta', async () => {
    const email = `reenvio.${Date.now()}@escolas.anchieta.br`;
    await amb.http('POST', '/auth/cadastro', { corpo: { nome: 'Reenvio Teste', email, senha: 'senha-boa-123', ra: `RE${Date.now()}`.slice(0, 20), aceiteTermos: true } });
    const antigo = amb.tokenDoEmail(email);
    const r = await amb.http('POST', '/auth/reenviar-confirmacao', { corpo: { email } });
    const r2 = await amb.http('POST', '/auth/reenviar-confirmacao', { corpo: { email: 'ninguem@escolas.anchieta.br' } });
    assert.equal(r.status, 202);
    assert.deepEqual(r.json, r2.json, 'mesma resposta');
    const novo = amb.tokenDoEmail(email);
    assert.notEqual(novo, antigo);
    assert.equal((await amb.http('POST', '/auth/verificar-email', { corpo: { token: antigo } })).status, 400);
    assert.equal((await amb.http('POST', '/auth/verificar-email', { corpo: { token: novo } })).status, 200);
  });
});

describe('Cadastro com o e-mail fora do ar', () => {
  it('a conta é criada, responde 201 avisando, e o reenvio funciona depois', async () => {
    const quebrado = await criarAmbiente({ falharEmail: true });
    try {
      const email = `semmail.${Date.now()}@escolas.anchieta.br`;
      const r = await quebrado.http('POST', '/auth/cadastro', { corpo: { nome: 'Sem Email', email, senha: 'senha-boa-123', ra: `SM${Date.now()}`.slice(0, 20), aceiteTermos: true } });
      assert.equal(r.status, 201, r.texto);
      assert.equal(r.json.emailEnviado, false);
      assert.equal((await quebrado.http('POST', '/auth/reenviar-confirmacao', { corpo: { email } })).status, 202);
    } finally { await quebrado.fechar(); }
  });
});
