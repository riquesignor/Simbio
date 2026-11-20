import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { criarAmbiente } from './ambiente.js';
import { criarAlunoAtivo } from './ajudantes.js';

let amb;
before(async () => { amb = await criarAmbiente(); });
after(async () => { await amb.fechar(); });
beforeEach(() => { amb.envios.length = 0; });

const rota = '/tarefas/diarias';
const executar = (segredo) => amb.http('POST', rota, { cabecalhos: segredo ? { 'x-cron-secret': segredo } : {} });

// "hoje" no Brasil + N dias, calculado no próprio banco (igual à tarefa)
const emDias = (n) => `((now() AT TIME ZONE 'America/Sao_Paulo')::date + ${n})`;
const registrar = (pessoa, token) =>
  amb.http('PUT', '/eu/dispositivo', { token: pessoa.token, corpo: { token, plataforma: 'android' } });

describe('Proteção da rota de tarefas', () => {
  it('recusa sem segredo e com segredo errado (401)', async () => {
    assert.equal((await executar()).status, 401);
    assert.equal((await executar('segredo-errado-com-o-tamanho-qualquer-0000')).status, 401);
    assert.equal(amb.envios.length, 0);
  });

  it('aceita o segredo certo', async () => {
    const r = await executar(amb.cfg.CRON_SECRET);
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json).sort(), ['decaimento', 'lembretes']);
    assert.deepEqual(Object.keys(r.json.lembretes).sort(), ['enviados', 'eventos', 'falhas', 'lembretes']);
  });
});

describe('Lembretes diários', () => {
  it('avisa a série certa, só nas datas 3/1/0 dias, e cada lembrete só ao dono', async () => {
    const primeiroAno = await criarAlunoAtivo(amb, { serie: '1' });
    const segundoAno = await criarAlunoAtivo(amb, { serie: '2' });
    await registrar(primeiroAno, `fcm-1ano-${'x'.repeat(30)}`);
    await registrar(segundoAno, `fcm-2ano-${'x'.repeat(30)}`);

    const ids = await amb.comoDono(async (pg) => {
      const q = async (sql, p) => (await pg.query(sql, p)).rows[0].id;
      const prova3 = await q(`INSERT INTO eventos_admin (tipo, titulo, data, series) VALUES ('Prova', 'Prova de Física', ${emDias(3)}, ARRAY['1º']) RETURNING id`);
      const feriado0 = await q(`INSERT INTO eventos_admin (tipo, titulo, data, series) VALUES ('Feriado', 'Feriado da escola', ${emDias(0)}, ARRAY[]::text[]) RETURNING id`);
      await q(`INSERT INTO eventos_admin (tipo, titulo, data, series) VALUES ('Prova', 'Prova longe', ${emDias(5)}, ARRAY['1º']) RETURNING id`);
      await q(`INSERT INTO eventos_admin (tipo, titulo, data, series) VALUES ('Prova', 'Prova do 2º ano', ${emDias(1)}, ARRAY['2º']) RETURNING id`);
      const lembrete = await q(`INSERT INTO lembretes (usuario_id, data, titulo) VALUES ($1, ${emDias(1)}, 'Entregar o trabalho') RETURNING id`, [primeiroAno.id]);
      return { prova3, feriado0, lembrete };
    });

    const r = await executar(amb.cfg.CRON_SECRET);
    assert.equal(r.status, 200, r.texto);

    const doPrimeiro = amb.envios.filter(e => e.tokens[0].startsWith('fcm-1ano-')).map(e => e.msg);
    const doSegundo = amb.envios.filter(e => e.tokens[0].startsWith('fcm-2ano-')).map(e => e.msg);

    const titulos1 = doPrimeiro.map(m => m.titulo).sort();
    assert.deepEqual(titulos1, ['Entregar o trabalho', 'Feriado da escola', 'Prova de Física']);
    assert.deepEqual(doSegundo.map(m => m.titulo).sort(), ['Feriado da escola', 'Prova do 2º ano'],
      'o 2º ano recebe o feriado (sem série = todos) e a prova DELE, nunca a do 1º ano nem o lembrete pessoal');

    const prova = doPrimeiro.find(m => m.titulo === 'Prova de Física');
    assert.equal(prova.corpo, 'Faltam 3 dias');
    assert.equal(prova.tag, `agenda_${ids.prova3}`, 'tag fixa: o aviso de amanhã substitui o de hoje no celular');
    assert.equal(doPrimeiro.find(m => m.titulo === 'Feriado da escola').corpo, 'É hoje');
    assert.equal(doPrimeiro.find(m => m.titulo === 'Entregar o trabalho').corpo, 'É amanhã');
    assert.ok(!titulos1.includes('Prova longe'), 'faltando 5 dias ainda não avisa');
  });

  it('um erro do push em uma pessoa não derruba os avisos das outras', async () => {
    const ana = await criarAlunoAtivo(amb, { serie: '3' });
    const beto = await criarAlunoAtivo(amb, { serie: '3' });
    await registrar(ana, `fcm-ana-${'x'.repeat(30)}`);
    await registrar(beto, `fcm-beto-${'x'.repeat(30)}`);
    await amb.comoDono(pg => pg.query(`INSERT INTO eventos_admin (tipo, titulo, data, series) VALUES ('Aviso', 'Aviso do 3º ano', ${emDias(0)}, ARRAY['3º'])`));

    amb.responderPush((tokens) => { if (tokens[0].startsWith('fcm-ana-')) throw new Error('FCM fora do ar'); return tokens.map(() => ({ ok: true })); });
    const r = await executar(amb.cfg.CRON_SECRET);
    assert.equal(r.status, 200);
    assert.ok(r.json.lembretes.falhas >= 1, 'a falha da Ana precisa ser contada');
    const doBeto = amb.envios.filter(e => e.tokens[0].startsWith('fcm-beto-')).map(e => e.msg.titulo);
    assert.ok(doBeto.includes('Aviso do 3º ano'), 'o Beto ainda foi avisado, apesar do erro com a Ana');
  });
});
