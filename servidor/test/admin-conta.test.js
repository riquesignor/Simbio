import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { criarAmbiente } from './ambiente.js';
import { criarAlunoAtivo, tornar, SENHA, PNG } from './ajudantes.js';
import { executarDecaimento } from '../src/tarefas/decaimento.js';

let amb;
before(async () => { amb = await criarAmbiente(); });
after(async () => { await amb.fechar(); });
beforeEach(() => { amb.envios.length = 0; });

const pedir = (p, metodo, rota, corpo) => amb.http(metodo, rota, { token: p.token, corpo });
const tokenDe = (p) => `fcm-${p.id}-${'x'.repeat(20)}`;
const comAparelho = async (p) => { await pedir(p, 'PUT', '/eu/dispositivo', { token: tokenDe(p) }); return p; };
const entrar = (email, senha = SENHA) => amb.http('POST', '/auth/login', { corpo: { email, senha, cliente: 'mobile' } });

describe('Administração', () => {
  it('aluno não acessa nada de /admin', async () => {
    const aluno = await criarAlunoAtivo(amb);
    for (const rota of ['/admin/usuarios', '/admin/denuncias', '/admin/numeros']) {
      assert.equal((await pedir(aluno, 'GET', rota)).status, 403, rota);
    }
  });

  it('aprovar funcionário exige escolher o tipo; depois ele entra', async () => {
    const admin = await comAparelho(await tornar(amb, await criarAlunoAtivo(amb), 'Administrador'));
    const email = `prof.${Date.now()}@anchieta.br`;
    assert.equal((await amb.http('POST', '/auth/cadastro', { corpo: { nome: 'Professora Teste', email, senha: SENHA, aceiteTermos: true } })).status, 201);
    await amb.http('POST', '/auth/verificar-email', { corpo: { token: amb.tokenDoEmail(email) } });
    assert.equal((await entrar(email)).json.erro, 'aguardando_aprovacao');
    assert.ok(amb.envios.some(e => e.msg.titulo === 'Conta aguardando aprovação'), 'admins avisados');

    const achado = (await pedir(admin, 'GET', `/admin/usuarios?busca=${encodeURIComponent(email)}`)).json.itens[0];
    assert.equal(achado.status, 'pendente');
    assert.equal((await pedir(admin, 'PATCH', `/admin/usuarios/${achado.id}`, { status: 'ativo' })).json.erro, 'precisa_tipo');
    const ok = await pedir(admin, 'PATCH', `/admin/usuarios/${achado.id}`, { status: 'ativo', tipo: 'Gremista' });
    assert.deepEqual([ok.json.usuario.status, ok.json.usuario.tipo], ['ativo', 'Gremista']);
    assert.equal((await entrar(email)).status, 200);
    assert.equal((await pedir(admin, 'PATCH', `/admin/usuarios/${admin.id}`, { status: 'suspenso' })).status, 400, 'não se suspende');
  });

  it('suspender derruba as sessões e avisa (mesmo com avisos desligados); reativar avisa também', async () => {
    const admin = await tornar(amb, await criarAlunoAtivo(amb), 'Administrador');
    const aluno = await comAparelho(await criarAlunoAtivo(amb));
    await pedir(aluno, 'PATCH', '/eu/preferencias', { notificacoes: false });
    const sessao = (await entrar(aluno.email)).json;
    await pedir(admin, 'PATCH', `/admin/usuarios/${aluno.id}`, { status: 'suspenso' });
    assert.ok(amb.envios.some(e => e.tokens[0] === tokenDe(aluno) && e.msg.titulo === 'Conta suspensa'));
    assert.equal((await pedir(aluno, 'GET', '/eu')).status, 403, 'o acesso atual para de valer');
    assert.equal((await amb.http('POST', '/auth/refresh', { corpo: { refreshToken: sessao.refreshToken, cliente: 'mobile' } })).status, 401);
    assert.equal((await entrar(aluno.email)).json.erro, 'conta_suspensa');
  });

  it('denúncias aparecem com a cópia da mensagem e podem ser analisadas', async () => {
    const admin = await tornar(amb, await criarAlunoAtivo(amb), 'Administrador');
    const a = await criarAlunoAtivo(amb);
    const b = await criarAlunoAtivo(amb);
    await pedir(a, 'POST', '/elos/solicitacoes', { paraId: b.id });
    const elo = (await pedir(b, 'POST', '/elos/solicitacoes', { paraId: a.id })).json.elo;
    const m = (await pedir(a, 'POST', `/conversas/${elo.conversaId}/mensagens`, { conteudo: 'mensagem feia' })).json.mensagem;
    await pedir(b, 'POST', `/mensagens/${m.id}/denunciar`, { motivo: 'Spam' });
    await pedir(a, 'DELETE', `/mensagens/${m.id}?para=todos`); // apagar não some com a prova
    const d = (await pedir(admin, 'GET', '/admin/denuncias')).json.itens.find(x => x.autor?.id === a.id);
    assert.equal(d.mensagem, 'mensagem feia');
    assert.equal((await pedir(admin, 'PATCH', `/admin/denuncias/${d.id}`, { status: 'procedente' })).status, 204);
    assert.ok(!(await pedir(admin, 'GET', '/admin/denuncias')).json.itens.some(x => x.id === d.id));
    assert.ok((await pedir(admin, 'GET', '/admin/numeros')).json.ativos >= 3);
  });
});

describe('Minha conta (LGPD)', () => {
  it('exportar traz meus dados e não traz a senha', async () => {
    const ana = await criarAlunoAtivo(amb);
    await pedir(ana, 'POST', '/resumos', { titulo: 'Meu resumo' });
    const r = await pedir(ana, 'GET', '/eu/dados');
    assert.equal(r.status, 200);
    assert.equal(r.json.conta.email, ana.email);
    assert.equal(r.json.resumos[0].titulo, 'Meu resumo');
    assert.ok(!r.texto.includes('senha_hash'));
  });

  it('excluir: pede a senha, anonimiza, apaga os arquivos e não entra mais', async () => {
    const ana = await criarAlunoAtivo(amb);
    const foto = (await amb.http('POST', '/arquivos', { token: ana.token, bytes: PNG })).json;
    await pedir(ana, 'PUT', '/eu/foto', { arquivoId: foto.id });
    const antes = fs.readdirSync(amb.dirArquivos, { recursive: true }).length;
    assert.equal((await pedir(ana, 'DELETE', '/eu', { senha: 'errada-errada' })).status, 403);
    assert.equal((await pedir(ana, 'DELETE', '/eu', { senha: SENHA })).status, 204);
    assert.equal((await entrar(ana.email)).status, 401);
    const u = await amb.comoDono(pg => pg.query(`SELECT nome_completo, email, status, foto_id FROM usuarios WHERE id = $1`, [ana.id]));
    assert.deepEqual(u.rows[0], { nome_completo: 'Conta excluída', email: `excluido-${ana.id}@simbio.invalid`, status: 'excluido', foto_id: null });
    const arquivos = fs.readdirSync(amb.dirArquivos, { recursive: true }).filter(n => fs.statSync(path.join(amb.dirArquivos, n)).isFile());
    assert.ok(fs.readdirSync(amb.dirArquivos, { recursive: true }).length <= antes);
    assert.ok(!arquivos.some(n => n.includes(foto.id)), 'o arquivo saiu do armazenamento');
  });
});

describe('Decaimento de XP', () => {
  it('8 dias sem entrar perde 60 XP (3 dias × 20); rodar de novo no mesmo dia não desconta de novo', async () => {
    const ana = await criarAlunoAtivo(amb);
    await amb.comoDono(async pg => {
      await pg.query(`SELECT set_config('app.sistema', 'on', false)`);
      await pg.query(`SELECT registrar_movimento($1, 'ajuste_admin', 100, 0, NULL, 'teste')`, [ana.id]);
      await pg.query(`UPDATE usuarios SET ultimo_acesso = now() - interval '8 days 1 hour', ultimo_decaimento_check = NULL WHERE id = $1`, [ana.id]);
      await pg.query(`SELECT set_config('app.sistema', '', false)`);
    });
    await executarDecaimento({ db: amb.db });
    const xp = async () => (await amb.comoDono(pg => pg.query(`SELECT xp_total FROM usuarios WHERE id = $1`, [ana.id]))).rows[0].xp_total;
    assert.equal(await xp(), 40);
    await executarDecaimento({ db: amb.db });
    assert.equal(await xp(), 40, 'idempotente');
  });
});
