import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { criarAmbiente } from './ambiente.js';
import { criarAlunoAtivo, PNG } from './ajudantes.js';

let amb;
before(async () => { amb = await criarAmbiente(); });
after(async () => { await amb.fechar(); });
beforeEach(() => { amb.envios.length = 0; });

const pedir = (p, metodo, rota, corpo) => amb.http(metodo, rota, { token: p.token, corpo });
const tokenDe = (p) => `fcm-${p.id}-${'x'.repeat(20)}`;
const comAparelho = async (p) => { await pedir(p, 'PUT', '/eu/dispositivo', { token: tokenDe(p) }); return p; };
const pushesPara = (p) => amb.envios.filter(e => e.tokens[0] === tokenDe(p)).map(e => e.msg);

// professor (ensina Física) e aluno com um elo pronto
async function parComElo() {
  const prof = await comAparelho(await criarAlunoAtivo(amb));
  const aluno = await comAparelho(await criarAlunoAtivo(amb));
  await pedir(prof, 'PUT', '/eu/materias', { ensina: ['Física'], aprende: [] });
  const s = (await pedir(aluno, 'POST', '/elos/solicitacoes', { paraId: prof.id, materia: 'Física' })).json.solicitacaoId;
  const r = (await pedir(prof, 'POST', `/elos/solicitacoes/${s}/responder`, { aceitar: true })).json;
  return { prof, aluno, eloId: r.elo.eloId, conversaId: r.elo.conversaId };
}

describe('Elos', () => {
  it('descobrir mostra quem ensina a matéria e some depois de pedir', async () => {
    const prof = await criarAlunoAtivo(amb);
    const aluno = await criarAlunoAtivo(amb);
    await pedir(prof, 'PUT', '/eu/materias', { ensina: ['Química'], aprende: [] });
    const achou = (await pedir(aluno, 'GET', '/elos/descobrir?materias=Química')).json.itens;
    assert.ok(achou.some(u => u.id === prof.id && u.ensina.includes('Química')));
    assert.ok(!(await pedir(aluno, 'GET', '/elos/descobrir?materias=Inglês')).json.itens.some(u => u.id === prof.id));
    await pedir(aluno, 'POST', '/elos/solicitacoes', { paraId: prof.id });
    assert.ok(!(await pedir(aluno, 'GET', '/elos/descobrir')).json.itens.some(u => u.id === prof.id), 'com pedido pendente sai da lista');
    assert.equal((await pedir(aluno, 'POST', '/elos/solicitacoes', { paraId: prof.id })).status, 409, 'não duplica');
  });

  it('esconder do "descobrir" funciona', async () => {
    const prof = await criarAlunoAtivo(amb);
    const aluno = await criarAlunoAtivo(amb);
    await pedir(prof, 'PUT', '/eu/materias', { ensina: ['Inglês'], aprende: [] });
    await pedir(prof, 'PATCH', '/eu', { visivelMatch: false });
    assert.ok(!(await pedir(aluno, 'GET', '/elos/descobrir')).json.itens.some(u => u.id === prof.id));
  });

  it('recusar fecha TODAS as pendentes da pessoa e ela some por 15 dias', async () => {
    const prof = await criarAlunoAtivo(amb);
    const aluno = await criarAlunoAtivo(amb);
    await pedir(prof, 'PUT', '/eu/materias', { ensina: ['Física'], aprende: [] });
    const s = (await pedir(aluno, 'POST', '/elos/solicitacoes', { paraId: prof.id })).json.solicitacaoId;
    assert.equal((await pedir(aluno, 'POST', `/elos/solicitacoes/${s}/responder`, { aceitar: true })).status, 404, 'quem pediu não aceita o próprio pedido');
    await pedir(prof, 'POST', `/elos/solicitacoes/${s}/responder`, { aceitar: false });
    assert.equal((await pedir(prof, 'GET', '/elos/solicitacoes')).json.recebidas.length, 0);
    assert.ok(!(await pedir(aluno, 'GET', '/elos/descobrir')).json.itens.some(u => u.id === prof.id));
  });

  it('se a outra pessoa já tinha me chamado, pedir de volta vira elo direto', async () => {
    const a = await criarAlunoAtivo(amb);
    const b = await criarAlunoAtivo(amb);
    await pedir(a, 'POST', '/elos/solicitacoes', { paraId: b.id });
    const r = await pedir(b, 'POST', '/elos/solicitacoes', { paraId: a.id });
    assert.ok(r.json.elo?.eloId, 'virou elo');
    const elo = (await pedir(a, 'GET', '/elos')).json.itens[0];
    assert.equal(elo.souAluno, true, 'quem pediu primeiro é o aluno');
  });

  it('aceitar cria o elo, a conversa e avisa quem pediu', async () => {
    const { aluno, prof, conversaId } = await parComElo();
    assert.ok(pushesPara(aluno).some(m => m.titulo === 'Novo elo!'));
    const conversas = (await pedir(aluno, 'GET', '/conversas')).json.itens;
    const c = conversas.find(x => x.id === conversaId);
    assert.equal(c.outro.id, prof.id);
    assert.match(c.ultimaMensagem.previa, /criaram um elo/);
    assert.equal(c.elo.souAluno, true);
  });

  it('finalizar: só o aluno, regra das estrelas, XP dos dois e só uma vez', async () => {
    const { aluno, prof, eloId } = await parComElo();
    assert.equal((await pedir(prof, 'POST', `/elos/${eloId}/finalizar`, { entendeu: true, estrelas: 5 })).status, 403);
    assert.equal((await pedir(aluno, 'POST', `/elos/${eloId}/finalizar`, { entendeu: true, estrelas: 3 })).status, 400, 'resolveu = 4 ou 5');
    const r = await pedir(aluno, 'POST', `/elos/${eloId}/finalizar`, { entendeu: true, estrelas: 5, comentario: 'Explicou muito bem' });
    assert.equal(r.status, 200, r.texto);
    assert.deepEqual([r.json.aluno.xp, r.json.aluno.moedas], [30, 10]);
    assert.deepEqual(r.json.professorRecebeu, { xp: 60, moedas: 25 });
    const perfilProf = (await pedir(aluno, 'GET', `/usuarios/${prof.id}`)).json.usuario;
    assert.deepEqual([perfilProf.avaliacaoMedia, perfilProf.ajudas, perfilProf.xp], [5, 1, 60]);
    assert.equal((await pedir(aluno, 'POST', `/elos/${eloId}/finalizar`, { entendeu: true, estrelas: 5 })).status, 409);
  });

  it('não resolvido: aluno não ganha XP, professor ganha pela nota', async () => {
    const { aluno, eloId } = await parComElo();
    const r = (await pedir(aluno, 'POST', `/elos/${eloId}/finalizar`, { entendeu: false, estrelas: 2 })).json;
    assert.equal(r.aluno.xp, 0);
    assert.equal(r.aluno.motivo, 'nao_resolvido');
    assert.deepEqual(r.professorRecebeu, { xp: 12, moedas: 5 });
  });
});

describe('Chat', () => {
  it('só quem participa lê e escreve', async () => {
    const { aluno, conversaId } = await parComElo();
    const intruso = await criarAlunoAtivo(amb);
    assert.equal((await pedir(aluno, 'POST', `/conversas/${conversaId}/mensagens`, { conteudo: 'oi' })).status, 201);
    assert.equal((await pedir(intruso, 'GET', `/conversas/${conversaId}/mensagens`)).status, 404);
    assert.equal((await pedir(intruso, 'POST', `/conversas/${conversaId}/mensagens`, { conteudo: 'invadi' })).status, 404);
    assert.equal((await pedir(intruso, 'POST', '/conversas/diretas', { outroId: aluno.id })).status, 403, 'sem elo, sem conversa');
  });

  it('tempo real: a mensagem chega na hora e o "lida" volta para quem enviou (✓✓)', async () => {
    const { aluno, prof, conversaId } = await parComElo();
    const wsProf = await amb.conectarTempoReal(prof.token);
    const wsAluno = await amb.conectarTempoReal(aluno.token);
    await pedir(aluno, 'POST', `/conversas/${conversaId}/mensagens`, { conteudo: 'Pode me ajudar?' });
    const chegou = await wsProf.esperar(e => e.tipo === 'mensagem' && e.mensagem.conteudo === 'Pode me ajudar?');
    assert.ok(chegou, 'a mensagem chegou pelo WebSocket');
    assert.equal((await pedir(prof, 'GET', '/conversas')).json.itens.find(c => c.id === conversaId).naoLidas, 1);
    await pedir(prof, 'POST', `/conversas/${conversaId}/lida`);
    assert.ok(await wsAluno.esperar(e => e.tipo === 'lida' && e.usuarioId === prof.id), 'quem enviou sabe que foi lida');
    assert.equal((await pedir(prof, 'GET', '/conversas')).json.itens.find(c => c.id === conversaId).naoLidas, 0);
    wsProf.ws.send(JSON.stringify({ tipo: 'digitando', conversaId }));
    assert.ok(await wsAluno.esperar(e => e.tipo === 'digitando' && e.usuarioId === prof.id));
    wsProf.fechar(); wsAluno.fechar();
  });

  it('tempo real recusa token inválido', async () => {
    await assert.rejects(amb.conectarTempoReal('token-falso'), /fechou: 4001/);
  });

  it('push agrupado: várias mensagens viram UM aviso com a lista', async () => {
    const { aluno, prof, conversaId } = await parComElo();
    await pedir(aluno, 'POST', `/conversas/${conversaId}/mensagens`, { conteudo: 'oi' });
    await pedir(aluno, 'POST', `/conversas/${conversaId}/mensagens`, { conteudo: 'tá aí?' });
    const ultimo = pushesPara(prof).at(-1);
    assert.match(ultimo.titulo, / · 2 mensagens$/);
    assert.equal(ultimo.corpo, 'oi\ntá aí?');
    assert.equal(ultimo.tag, `chat_${conversaId}`, 'mesma tag: substitui o aviso anterior');
  });

  it('silenciar a conversa corta o push', async () => {
    const { aluno, prof, conversaId } = await parComElo();
    await pedir(prof, 'PUT', `/conversas/${conversaId}/silenciar`, { silenciada: true });
    amb.envios.length = 0;
    await pedir(aluno, 'POST', `/conversas/${conversaId}/mensagens`, { conteudo: 'oi' });
    assert.equal(pushesPara(prof).length, 0);
  });

  it('editar só o autor; apagar para todos só o autor; apagar para mim só esconde de mim', async () => {
    const { aluno, prof, conversaId } = await parComElo();
    const m = (await pedir(aluno, 'POST', `/conversas/${conversaId}/mensagens`, { conteudo: 'errado' })).json.mensagem;
    assert.equal((await pedir(prof, 'PATCH', `/mensagens/${m.id}`, { conteudo: 'x' })).status, 403);
    assert.ok((await pedir(aluno, 'PATCH', `/mensagens/${m.id}`, { conteudo: 'certo' })).json.mensagem.editadaEm);
    assert.equal((await pedir(prof, 'DELETE', `/mensagens/${m.id}?para=todos`)).status, 403);

    const m2 = (await pedir(aluno, 'POST', `/conversas/${conversaId}/mensagens`, { conteudo: 'só pra mim' })).json.mensagem;
    await pedir(prof, 'DELETE', `/mensagens/${m2.id}?para=mim`);
    assert.ok(!(await pedir(prof, 'GET', `/conversas/${conversaId}/mensagens`)).json.itens.some(x => x.id === m2.id));
    assert.ok((await pedir(aluno, 'GET', `/conversas/${conversaId}/mensagens`)).json.itens.some(x => x.id === m2.id));

    await pedir(aluno, 'DELETE', `/mensagens/${m.id}?para=todos`);
    const vista = (await pedir(prof, 'GET', `/conversas/${conversaId}/mensagens`)).json.itens.find(x => x.id === m.id);
    assert.deepEqual([vista.apagada, vista.conteudo], [true, null]);
  });

  it('responder (citação) e foto: a citação tem de ser da mesma conversa, o arquivo tem de ser seu', async () => {
    const { aluno, prof, conversaId } = await parComElo();
    const outra = await parComElo();
    const m = (await pedir(aluno, 'POST', `/conversas/${conversaId}/mensagens`, { conteudo: 'pergunta' })).json.mensagem;
    const resp = (await pedir(prof, 'POST', `/conversas/${conversaId}/mensagens`, { conteudo: 'resposta', citacaoId: m.id })).json.mensagem;
    assert.equal(resp.citacao.conteudo, 'pergunta');
    const deFora = (await pedir(outra.aluno, 'POST', `/conversas/${outra.conversaId}/mensagens`, { conteudo: 'x' })).json.mensagem;
    assert.equal((await pedir(prof, 'POST', `/conversas/${conversaId}/mensagens`, { conteudo: 'y', citacaoId: deFora.id })).status, 400);

    const foto = (await amb.http('POST', '/arquivos', { token: aluno.token, bytes: PNG })).json;
    assert.equal((await pedir(prof, 'POST', `/conversas/${conversaId}/mensagens`, { tipo: 'imagem', arquivoId: foto.id })).status, 400, 'arquivo de outra pessoa');
    const img = await pedir(aluno, 'POST', `/conversas/${conversaId}/mensagens`, { tipo: 'imagem', arquivoId: foto.id });
    assert.equal(img.status, 201);
    assert.equal((await amb.http('GET', `/arquivos/${foto.id}`, { token: prof.token })).status, 200, 'quem está na conversa baixa a foto');
  });

  it('limpar esconde o histórico só para mim; favoritas e denúncia', async () => {
    const { aluno, prof, conversaId } = await parComElo();
    const m = (await pedir(aluno, 'POST', `/conversas/${conversaId}/mensagens`, { conteudo: 'conteúdo ofensivo' })).json.mensagem;
    assert.equal((await pedir(prof, 'PUT', `/mensagens/${m.id}/favorita`)).status, 204);
    assert.equal((await pedir(prof, 'GET', '/eu/favoritas')).json.itens[0].id, m.id);
    assert.equal((await pedir(prof, 'POST', `/mensagens/${m.id}/denunciar`, { motivo: 'Ofensa ou assédio' })).status, 201);
    assert.equal((await pedir(prof, 'POST', `/mensagens/${m.id}/denunciar`, { motivo: 'Spam' })).status, 409, 'uma vez só');
    assert.equal((await pedir(aluno, 'POST', `/mensagens/${m.id}/denunciar`, { motivo: 'Spam' })).status, 400, 'não denuncia a própria');

    await pedir(prof, 'POST', `/conversas/${conversaId}/limpar`);
    assert.equal((await pedir(prof, 'GET', `/conversas/${conversaId}/mensagens`)).json.itens.length, 0);
    assert.ok((await pedir(aluno, 'GET', `/conversas/${conversaId}/mensagens`)).json.itens.length >= 1, 'o outro continua vendo');
  });
});

describe('Grupos', () => {
  it('cria, convida, aceita e conversa', async () => {
    const dono = await criarAlunoAtivo(amb);
    const convidado = await comAparelho(await criarAlunoAtivo(amb));
    const g = (await pedir(dono, 'POST', '/grupos', { nome: 'Física 1º A', materia: 'Física', convidados: [convidado.id] })).json;
    assert.equal(g.convitesEnviados, 1);
    assert.ok(pushesPara(convidado).some(m => m.titulo === 'Convite para grupo de estudo'));
    assert.equal((await pedir(convidado, 'GET', `/conversas/${g.grupoId}/mensagens`)).status, 404, 'antes de aceitar, não vê');
    const conv = (await pedir(convidado, 'GET', '/eu/convites')).json.itens[0];
    assert.equal(conv.grupo, 'Física 1º A');
    await pedir(convidado, 'POST', `/convites/${conv.id}/responder`, { aceitar: true });
    assert.equal((await pedir(convidado, 'POST', `/conversas/${g.grupoId}/mensagens`, { conteudo: 'cheguei' })).status, 201);
    const membros = (await pedir(dono, 'GET', `/conversas/${g.grupoId}`)).json.membros;
    assert.equal(membros.length, 2);
  });

  it('limite de 8 pessoas e só admin convida', async () => {
    const dono = await criarAlunoAtivo(amb);
    const pessoas = [];
    for (let i = 0; i < 8; i++) pessoas.push(await criarAlunoAtivo(amb));
    const g = (await pedir(dono, 'POST', '/grupos', { nome: 'Lotado', convidados: pessoas.slice(0, 7).map(p => p.id) })).json;
    assert.equal(g.convitesEnviados, 7);
    assert.equal((await pedir(dono, 'POST', `/grupos/${g.grupoId}/convites`, { paraIds: [pessoas[7].id] })).status, 409, 'oitavo convite estoura o limite');
    const conv = (await pedir(pessoas[0], 'GET', '/eu/convites')).json.itens[0];
    await pedir(pessoas[0], 'POST', `/convites/${conv.id}/responder`, { aceitar: true });
    assert.equal((await pedir(pessoas[0], 'POST', `/grupos/${g.grupoId}/convites`, { paraIds: [pessoas[7].id] })).status, 403, 'membro comum não convida');
  });

  it('banir tira do grupo e impede de voltar; último admin saindo promove alguém', async () => {
    const dono = await criarAlunoAtivo(amb);
    const a = await criarAlunoAtivo(amb);
    const b = await criarAlunoAtivo(amb);
    const g = (await pedir(dono, 'POST', '/grupos', { nome: 'Grupo', convidados: [a.id, b.id] })).json;
    for (const p of [a, b]) {
      const c = (await pedir(p, 'GET', '/eu/convites')).json.itens[0];
      await pedir(p, 'POST', `/convites/${c.id}/responder`, { aceitar: true });
    }
    assert.equal((await pedir(a, 'POST', `/grupos/${g.grupoId}/membros/${b.id}/remover`, { banir: true })).status, 403, 'só admin remove');
    await pedir(dono, 'POST', `/grupos/${g.grupoId}/membros/${b.id}/remover`, { banir: true });
    assert.equal((await pedir(b, 'GET', `/conversas/${g.grupoId}/mensagens`)).status, 404);
    assert.equal((await pedir(dono, 'POST', `/grupos/${g.grupoId}/convites`, { paraIds: [b.id] })).json.convitesEnviados, 0, 'banido não é convidado');

    await pedir(dono, 'POST', `/grupos/${g.grupoId}/sair`);
    const membros = (await pedir(a, 'GET', `/conversas/${g.grupoId}`)).json.membros;
    assert.deepEqual(membros.map(m => [m.id, m.papel]), [[a.id, 'admin']], 'quem sobrou virou admin');
  });

  it('quem tem elo comigo entra direto; quem não tem recebe convite', async () => {
    const { aluno: dono, prof: amigo } = await parComElo();
    const estranho = await criarAlunoAtivo(amb);
    const g = (await pedir(dono, 'POST', '/grupos', { nome: 'Direto', membros: [amigo.id, estranho.id] })).json;
    assert.deepEqual([g.adicionados, g.convitesEnviados], [1, 1]);
    assert.equal((await pedir(amigo, 'POST', `/conversas/${g.grupoId}/mensagens`, { conteudo: 'já estou aqui' })).status, 201);
    assert.equal((await pedir(estranho, 'GET', `/conversas/${g.grupoId}/mensagens`)).status, 404);
    assert.equal((await pedir(dono, 'GET', '/conversas')).json.itens.find(c => c.id === g.grupoId).membros, 2);
  });

  it('adicionar a um grupo que já existe: elo entra direto, os outros recebem convite', async () => {
    const { aluno: dono, prof: amigo } = await parComElo();
    const estranho = await criarAlunoAtivo(amb);
    const g = (await pedir(dono, 'POST', '/grupos', { nome: 'Depois' })).json;
    const r = (await pedir(dono, 'POST', `/grupos/${g.grupoId}/convites`, { membros: [amigo.id], paraIds: [estranho.id] })).json;
    assert.deepEqual([r.adicionados, r.convitesEnviados], [1, 1]);
    assert.equal((await pedir(amigo, 'GET', `/conversas/${g.grupoId}/mensagens`)).status, 200);
  });
});
