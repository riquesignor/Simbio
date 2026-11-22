import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { criarAmbiente } from './ambiente.js';
import { criarAlunoAtivo } from './ajudantes.js';

let amb;
before(async () => { amb = await criarAmbiente(); });
after(async () => { await amb.fechar(); });

const pedir = (p, metodo, rota, corpo) => amb.http(metodo, rota, { token: p.token, corpo });
const darSementes = (p, n) => amb.comoDono(pg => pg.query(`SELECT registrar_movimento($1, 'ajuste_admin', 0, $2)`, [p.id, n]));
const darXp = (p, n) => amb.comoDono(pg => pg.query(`SELECT registrar_movimento($1, 'ajuste_admin', $2, 0)`, [p.id, n]));

describe('Perfil', () => {
  it('edita os próprios dados, mas IGNORA xp/tipo/status enviados', async () => {
    const ana = await criarAlunoAtivo(amb);
    const r = await pedir(ana, 'PATCH', '/eu', { bio: 'Gosto de física', papel: 'ensinar', xp_total: 9999, tipo: 'Administrador', status: 'ativo' });
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.json.usuario.bio, 'Gosto de física');
    const u = (await amb.comoDono(pg => pg.query(`SELECT xp_total, tipo, papel_comunidade FROM usuarios WHERE id = $1`, [ana.id]))).rows[0];
    assert.deepEqual(u, { xp_total: 0, tipo: 'Aluno', papel_comunidade: 'ensinar' });
  });

  it('matérias: aceita só as que existem e troca a lista inteira', async () => {
    const ana = await criarAlunoAtivo(amb);
    assert.equal((await pedir(ana, 'PUT', '/eu/materias', { ensina: ['Física', 'química'], aprende: ['Inglês'] })).status, 200);
    assert.equal((await pedir(ana, 'PUT', '/eu/materias', { ensina: ['Astrologia'], aprende: [] })).status, 400);
    const p = (await pedir(ana, 'GET', `/usuarios/${ana.id}`)).json.usuario;
    assert.deepEqual(p.ensina, ['Física', 'Química']);
    assert.deepEqual(p.aprende, ['Inglês']);
  });

  it('visibilidade: Privado mostra só o básico; Apenas Contatos libera para quem tem elo', async () => {
    const ana = await criarAlunoAtivo(amb);
    const beto = await criarAlunoAtivo(amb);
    const caio = await criarAlunoAtivo(amb);
    await pedir(ana, 'PATCH', '/eu', { bio: 'segredo', visibilidade: 'Privado' });
    const privado = (await pedir(beto, 'GET', `/usuarios/${ana.id}`)).json.usuario;
    assert.equal(privado.restrito, true);
    assert.equal(privado.bio, undefined);
    assert.ok(privado.nome && privado.nivel, 'nome e nível continuam visíveis');

    await pedir(ana, 'PATCH', '/eu', { visibilidade: 'Apenas Contatos' });
    await amb.comoDono(pg => pg.query(`INSERT INTO elos (usuario_a, usuario_b, aluno_id) VALUES ($1, $2, $3)`,
      [...[ana.id, beto.id].sort(), beto.id]));
    assert.equal((await pedir(beto, 'GET', `/usuarios/${ana.id}`)).json.usuario.bio, 'segredo', 'quem tem elo vê');
    assert.equal((await pedir(caio, 'GET', `/usuarios/${ana.id}`)).json.usuario.restrito, true, 'quem não tem, não vê');
  });

  it('preferências de notificação: lê e altera', async () => {
    const ana = await criarAlunoAtivo(amb);
    assert.equal((await pedir(ana, 'GET', '/eu/preferencias')).json.preferencias.mensagens, true);
    const r = await pedir(ana, 'PATCH', '/eu/preferencias', { mensagens: false, serieFiltro: '2º' });
    assert.equal(r.json.preferencias.mensagens, false);
    assert.equal(r.json.preferencias.serieFiltro, '2º');
  });

  it('perfil de quem não existe ou id inválido dá 404', async () => {
    const ana = await criarAlunoAtivo(amb);
    assert.equal((await pedir(ana, 'GET', '/usuarios/00000000-0000-0000-0000-000000000000')).status, 404);
    assert.equal((await pedir(ana, 'GET', '/usuarios/abc')).status, 404);
  });
});

describe('Check-in diário', () => {
  it('dá XP uma vez por dia e conta a sequência', async () => {
    const ana = await criarAlunoAtivo(amb);
    const r1 = await pedir(ana, 'POST', '/eu/checkin');
    assert.deepEqual([r1.json.ganhou, r1.json.xp, r1.json.moedas, r1.json.streak], [true, 10, 10, 1]);
    const r2 = await pedir(ana, 'POST', '/eu/checkin');
    assert.equal(r2.json.ganhou, false, 'segundo check-in no mesmo dia não vale');
    // simula que o último foi ontem: a sequência sobe
    await amb.comoDono(pg => pg.query(
      `UPDATE usuarios SET ultimo_checkin_dia = (now() AT TIME ZONE 'America/Sao_Paulo')::date - 1 WHERE id = $1`, [ana.id]));
    const r3 = await pedir(ana, 'POST', '/eu/checkin');
    assert.deepEqual([r3.json.ganhou, r3.json.streak], [true, 2]);
    const xp = (await pedir(ana, 'GET', '/eu/xp')).json;
    assert.equal(xp.xp, 20);
    assert.equal(xp.checkinFeitoHoje, true);
    assert.equal(xp.historico.length, 2, 'cada ganho fica no histórico');
  });

  it('avisa quando sobe de nível', async () => {
    const ana = await criarAlunoAtivo(amb);
    await darXp(ana, 70);                         // Coruja Bronze vai até 74
    const r = await pedir(ana, 'POST', '/eu/checkin');
    assert.equal(r.json.levelUp?.nomeSubfase, 'Prata');
  });
});

describe('Loja', () => {
  it('compra desconta Sementes; sem saldo, já tem e item bloqueado são recusados', async () => {
    const ana = await criarAlunoAtivo(amb);
    assert.equal((await pedir(ana, 'POST', '/loja/chapeu_bone/comprar')).status, 402, 'sem saldo');
    await darSementes(ana, 100);
    const ok = await pedir(ana, 'POST', '/loja/chapeu_bone/comprar');
    assert.equal(ok.status, 200);
    assert.equal(ok.json.moedas, 85);
    assert.equal((await pedir(ana, 'POST', '/loja/chapeu_bone/comprar')).status, 409, 'já tem');
    assert.equal((await pedir(ana, 'POST', '/loja/chapeu_coroa/comprar')).status, 403, 'coroa exige Tubarão');
    assert.equal((await pedir(ana, 'POST', '/loja/nao_existe/comprar')).status, 404);
    const loja = (await pedir(ana, 'GET', '/loja')).json;
    assert.equal(loja.itens.find(i => i.id === 'chapeu_bone').possui, true);
    assert.equal(loja.itens.find(i => i.id === 'chapeu_coroa').bloqueado, true);
  });

  it('equipa só o que comprou e só no lugar certo', async () => {
    const ana = await criarAlunoAtivo(amb);
    await darSementes(ana, 100);
    await pedir(ana, 'POST', '/loja/acs_oculos/comprar');
    assert.equal((await pedir(ana, 'PUT', '/eu/equipados', { ancora: 'cabeca', cosmeticoId: 'acs_oculos' })).status, 400, 'óculos não vai na cabeça');
    assert.equal((await pedir(ana, 'PUT', '/eu/equipados', { ancora: 'cabeca', cosmeticoId: 'chapeu_cartola' })).status, 400, 'não comprou');
    const r = await pedir(ana, 'PUT', '/eu/equipados', { ancora: 'olhos', cosmeticoId: 'acs_oculos' });
    assert.deepEqual(r.json.equipados, { olhos: 'acs_oculos' });
    const tirar = await pedir(ana, 'PUT', '/eu/equipados', { ancora: 'olhos', cosmeticoId: null });
    assert.deepEqual(tirar.json.equipados, {});
  });
});

describe('Ranking', () => {
  it('ordena por XP, pagina e esconde quem é Privado', async () => {
    const forte = await criarAlunoAtivo(amb);
    const escondido = await criarAlunoAtivo(amb);
    await darXp(forte, 5000);
    await darXp(escondido, 9000);
    await pedir(escondido, 'PATCH', '/eu', { visibilidade: 'Privado' });

    const r = (await pedir(forte, 'GET', '/ranking?tamanho=2')).json;
    assert.equal(r.itens[0].id, forte.id, 'quem tem mais XP e é público vem primeiro');
    assert.ok(!r.itens.some(i => i.id === escondido.id), 'privado não aparece');
    assert.equal(r.itens.length, 2);
    assert.equal(r.minhaPosicao, 1);
    assert.equal(r.itens[0].nivel.nomeAnimal, 'Leopardo');
    assert.equal((await pedir(escondido, 'GET', '/ranking')).json.minhaPosicao, null);
  });
});

describe('Busca de pessoas', () => {
  it('acha pelo trecho do nome, sem eu mesmo, e exige 2 letras', async () => {
    const ana = await criarAlunoAtivo(amb, { nome: 'Anabela Buscada Silva' });
    const beto = await criarAlunoAtivo(amb);
    const r = (await amb.http('GET', '/usuarios?busca=buscada', { token: beto.token })).json.itens;
    assert.deepEqual(r.map(u => u.id), [ana.id]);
    assert.deepEqual(Object.keys(r[0]).sort(), ['fotoId', 'id', 'nome'], 'só o básico');
    assert.equal((await amb.http('GET', '/usuarios?busca=buscada', { token: ana.token })).json.itens.length, 0);
    assert.equal((await amb.http('GET', '/usuarios?busca=a', { token: beto.token })).json.itens.length, 0);
    assert.equal((await amb.http('GET', '/usuarios?busca=%25', { token: beto.token })).json.itens.length, 0, '% não vira coringa');
  });
});

describe('Ranking por papel', () => {
  it('a aba Mentores só mostra quem ensina', async () => {
    const mentor = await criarAlunoAtivo(amb);
    const aprendiz = await criarAlunoAtivo(amb);
    await amb.http('PATCH', '/eu', { token: mentor.token, corpo: { papel: 'ensinar' } });
    const ids = (await amb.http('GET', '/ranking?papel=ensinar&tamanho=50', { token: aprendiz.token })).json.itens.map(u => u.id);
    assert.ok(ids.includes(mentor.id));
    assert.ok(!ids.includes(aprendiz.id));
  });
});
