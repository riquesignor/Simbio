import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { criarAmbiente } from './ambiente.js';
import { criarAlunoAtivo, tornar } from './ajudantes.js';

let amb;
before(async () => { amb = await criarAmbiente(); });
after(async () => { await amb.fechar(); });
beforeEach(() => { amb.envios.length = 0; });

const pedir = (p, metodo, rota, corpo) => amb.http(metodo, rota, { token: p.token, corpo });
const comAparelho = async (p) => { await pedir(p, 'PUT', '/eu/dispositivo', { token: `fcm-${p.id}-${'x'.repeat(20)}` }); return p; };
const pushesPara = (p) => amb.envios.filter(e => e.tokens[0] === `fcm-${p.id}-${'x'.repeat(20)}`).map(e => e.msg);

describe('Resumos', () => {
  it('privado só o autor vê; público todos veem', async () => {
    const ana = await criarAlunoAtivo(amb);
    const beto = await criarAlunoAtivo(amb);
    const pub = (await pedir(ana, 'POST', '/resumos', { titulo: 'Leis de Newton', corpo: 'F = m·a', materia: 'Física' })).json.resumo;
    const priv = (await pedir(ana, 'POST', '/resumos', { titulo: 'Rascunho', privado: true })).json.resumo;
    assert.equal(pub.materia, 'Física');
    const deBeto = (await pedir(beto, 'GET', `/resumos?autor=${ana.id}`)).json.itens.map(r => r.id);
    assert.deepEqual(deBeto, [pub.id]);
    assert.equal((await pedir(beto, 'GET', `/resumos/${priv.id}`)).status, 404);
    assert.equal((await pedir(ana, 'GET', `/resumos/${priv.id}`)).status, 200);
  });

  it('só o autor edita; o administrador pode apagar', async () => {
    const ana = await criarAlunoAtivo(amb);
    const beto = await criarAlunoAtivo(amb);
    const admin = await tornar(amb, await criarAlunoAtivo(amb), 'Administrador');
    const r = (await pedir(ana, 'POST', '/resumos', { titulo: 'Original' })).json.resumo;
    assert.equal((await pedir(beto, 'PATCH', `/resumos/${r.id}`, { titulo: 'Hackeado' })).status, 403);
    assert.equal((await pedir(beto, 'DELETE', `/resumos/${r.id}`)).status, 404, 'o banco não deixa outro aluno apagar');
    assert.equal((await pedir(ana, 'PATCH', `/resumos/${r.id}`, { titulo: 'Editado' })).json.resumo.titulo, 'Editado');
    assert.equal((await pedir(admin, 'DELETE', `/resumos/${r.id}`)).status, 204);
  });

  it('curtir, avaliar (autor não pode) e push para o autor', async () => {
    const ana = await comAparelho(await criarAlunoAtivo(amb));
    const beto = await criarAlunoAtivo(amb);
    const r = (await pedir(ana, 'POST', '/resumos', { titulo: 'Química orgânica' })).json.resumo;
    const curtido = (await pedir(beto, 'PUT', `/resumos/${r.id}/reacao`, { tipo: 'curtir' })).json.resumo;
    assert.deepEqual([curtido.curtidas, curtido.minhaReacao], [1, 'curtir']);
    const trocado = (await pedir(beto, 'PUT', `/resumos/${r.id}/reacao`, { tipo: 'descurtir' })).json.resumo;
    assert.deepEqual([trocado.curtidas, trocado.descurtidas], [0, 1], 'uma reação por pessoa');
    assert.equal((await pedir(beto, 'PUT', `/resumos/${r.id}/avaliacao`, { nota: 4 })).json.resumo.avaliacaoMedia, 4);
    assert.equal((await pedir(ana, 'PUT', `/resumos/${r.id}/avaliacao`, { nota: 5 })).status, 400, 'autor não se avalia');
    assert.equal((await pedir(ana, 'PUT', `/resumos/${r.id}/reacao`, { tipo: 'curtir' })).status, 400);
    assert.ok(pushesPara(ana).some(m => m.titulo === 'Seu resumo foi curtido'));
  });

  it('comentários: avisa o autor, só quem escreveu edita, e não vaza de resumo privado', async () => {
    const ana = await comAparelho(await criarAlunoAtivo(amb));
    const beto = await criarAlunoAtivo(amb);
    const r = (await pedir(ana, 'POST', '/resumos', { titulo: 'Biologia' })).json.resumo;
    const c = (await pedir(beto, 'POST', `/resumos/${r.id}/comentarios`, { texto: 'Muito bom!' })).json.comentario;
    assert.ok(pushesPara(ana).some(m => m.corpo === 'Muito bom!'));
    assert.equal((await pedir(ana, 'PATCH', `/comentarios/${c.id}`, { texto: 'alterado' })).status, 403);
    assert.equal((await pedir(beto, 'PATCH', `/comentarios/${c.id}`, { texto: 'Excelente!' })).json.comentario.texto, 'Excelente!');
    assert.equal((await pedir(ana, 'GET', `/resumos/${r.id}/comentarios`)).json.itens.length, 1);
    const priv = (await pedir(ana, 'POST', '/resumos', { titulo: 'Privado', privado: true })).json.resumo;
    assert.equal((await pedir(beto, 'POST', `/resumos/${priv.id}/comentarios`, { texto: 'oi' })).status, 404);
    assert.equal((await pedir(beto, 'GET', `/resumos/${priv.id}/comentarios`)).status, 404);
  });
});

describe('Agenda', () => {
  it('só administrador cria evento; a série certa recebe aviso e enxerga', async () => {
    const admin = await tornar(amb, await criarAlunoAtivo(amb), 'Administrador');
    const primeiro = await comAparelho(await criarAlunoAtivo(amb, { serie: '1' }));
    const segundo = await comAparelho(await criarAlunoAtivo(amb, { serie: '2' }));
    const evento = { tipo: 'Prova', titulo: 'Prova de Física', data: '2031-05-10', series: ['1º'] };
    assert.equal((await pedir(primeiro, 'POST', '/agenda/eventos', evento)).status, 403);
    const criado = await pedir(admin, 'POST', '/agenda/eventos', evento);
    assert.equal(criado.status, 201, criado.texto);
    assert.equal(criado.json.evento.data, '2031-05-10', 'a data volta igual, sem mudar de dia');
    assert.ok(pushesPara(primeiro).some(m => m.titulo === 'Prova: Prova de Física'));
    assert.ok(!pushesPara(segundo).length, 'o 2º ano não é avisado');
    assert.ok((await pedir(primeiro, 'GET', '/agenda/eventos')).json.itens.some(e => e.titulo === 'Prova de Física'));
    assert.ok(!(await pedir(segundo, 'GET', '/agenda/eventos')).json.itens.some(e => e.titulo === 'Prova de Física'));
    // editar só o título não apaga as séries
    const ed = await pedir(admin, 'PATCH', `/agenda/eventos/${criado.json.evento.id}`, { titulo: 'Prova de Física II' });
    assert.deepEqual(ed.json.evento.series, ['1º']);
  });

  it('lembretes pessoais: só o dono vê, edita e apaga', async () => {
    const ana = await criarAlunoAtivo(amb);
    const beto = await criarAlunoAtivo(amb);
    const l = (await pedir(ana, 'POST', '/agenda/lembretes', { titulo: 'Estudar', data: '2031-01-02' })).json.lembrete;
    assert.equal(l.data, '2031-01-02');
    assert.equal((await pedir(beto, 'GET', '/agenda/lembretes')).json.itens.length, 0);
    assert.equal((await pedir(beto, 'PATCH', `/agenda/lembretes/${l.id}`, { titulo: 'x' })).status, 404);
    assert.equal((await pedir(beto, 'DELETE', `/agenda/lembretes/${l.id}`)).status, 404);
    assert.equal((await pedir(ana, 'PATCH', `/agenda/lembretes/${l.id}`, { titulo: 'Estudar muito' })).json.lembrete.titulo, 'Estudar muito');
    assert.equal((await pedir(ana, 'DELETE', `/agenda/lembretes/${l.id}`)).status, 204);
  });

  it('avisos dispensados ficam salvos', async () => {
    const ana = await criarAlunoAtivo(amb);
    await pedir(ana, 'PUT', '/eu/notificacoes-vistas/prova-123');
    assert.deepEqual((await pedir(ana, 'GET', '/eu/notificacoes-vistas')).json.chaves, ['prova-123']);
  });
});

describe('Posts do mural', () => {
  it('aluno não publica; equipe publica e todos são avisados', async () => {
    const aluno = await comAparelho(await criarAlunoAtivo(amb));
    const gremista = await tornar(amb, await criarAlunoAtivo(amb), 'Gremista');
    const post = { categoria: 'avisos', titulo: 'Festa junina', tags: ['evento'] };
    assert.equal((await pedir(aluno, 'POST', '/posts', post)).status, 403);
    const r = await pedir(gremista, 'POST', '/posts', post);
    assert.equal(r.status, 201, r.texto);
    assert.deepEqual(r.json.post.tags, ['evento']);
    assert.ok(pushesPara(aluno).some(m => m.corpo === 'Festa junina'));
  });

  it('ocultar em lote some para alunos mas a equipe ainda vê; leitura conta 1 vez', async () => {
    const aluno = await criarAlunoAtivo(amb);
    const admin = await tornar(amb, await criarAlunoAtivo(amb), 'Administrador');
    const p = (await pedir(admin, 'POST', '/posts', { categoria: 'destaque', titulo: 'Olimpíada' })).json.post;
    await pedir(aluno, 'POST', `/posts/${p.id}/visualizacao`);
    await pedir(aluno, 'POST', `/posts/${p.id}/visualizacao`);
    assert.equal((await pedir(aluno, 'GET', '/posts')).json.itens.find(x => x.id === p.id).visualizacoes, 1);
    assert.equal((await pedir(aluno, 'POST', '/posts/lote', { ids: [p.id], acao: 'ocultar' })).status, 403);
    assert.equal((await pedir(admin, 'POST', '/posts/lote', { ids: [p.id], acao: 'ocultar' })).json.afetados, 1);
    assert.ok(!(await pedir(aluno, 'GET', '/posts')).json.itens.some(x => x.id === p.id));
    assert.ok((await pedir(admin, 'GET', '/posts?todas=1')).json.itens.some(x => x.id === p.id && x.oculto));
    assert.ok(!(await pedir(aluno, 'GET', '/posts?todas=1')).json.itens.some(x => x.id === p.id), 'aluno não vê oculto nem pedindo');
  });
});
