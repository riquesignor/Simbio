import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { criarAmbiente } from './ambiente.js';
import { criarAlunoAtivo } from './ajudantes.js';
import { permitePush } from '../src/push/enviar.js';

let amb;
before(async () => { amb = await criarAmbiente(); });
after(async () => { await amb.fechar(); });
beforeEach(() => { amb.envios.length = 0; amb.responderPush((tokens) => tokens.map(() => ({ ok: true }))); });

let n = 0;
const tokenFalso = () => `fcm-token-de-teste-${++n}-${'x'.repeat(30)}`;
const registrar = (pessoa, token, plataforma = 'android') =>
  amb.http('PUT', '/eu/dispositivo', { token: pessoa.token, corpo: { token, plataforma } });
const aparelhosDe = async (pessoa) =>
  (await amb.comoDono(pg => pg.query(`SELECT token FROM dispositivos_push WHERE usuario_id = $1 ORDER BY token`, [pessoa.id]))).rows.map(r => r.token);

describe('Registrar aparelho (PUT/DELETE /eu/dispositivo)', () => {
  it('exige login e valida o corpo', async () => {
    assert.equal((await amb.http('PUT', '/eu/dispositivo', { corpo: { token: tokenFalso() } })).status, 401);
    const ana = await criarAlunoAtivo(amb);
    assert.equal((await amb.http('PUT', '/eu/dispositivo', { token: ana.token, corpo: { token: 'curto' } })).status, 400);
    assert.equal((await amb.http('PUT', '/eu/dispositivo', { token: ana.token, corpo: { token: tokenFalso(), plataforma: 'windows' } })).status, 400);
  });

  it('registra, não duplica e passa o aparelho para quem entrou por último', async () => {
    const ana = await criarAlunoAtivo(amb);
    const beto = await criarAlunoAtivo(amb);
    const t = tokenFalso();
    assert.equal((await registrar(ana, t)).status, 204);
    assert.equal((await registrar(ana, t)).status, 204);
    assert.deepEqual(await aparelhosDe(ana), [t]);
    await registrar(beto, t);                       // outra pessoa entra no mesmo celular
    assert.deepEqual(await aparelhosDe(ana), []);
    assert.deepEqual(await aparelhosDe(beto), [t]);
  });

  it('só remove o aparelho da PRÓPRIA pessoa', async () => {
    const ana = await criarAlunoAtivo(amb);
    const beto = await criarAlunoAtivo(amb);
    const t = tokenFalso();
    await registrar(ana, t);
    await amb.http('DELETE', '/eu/dispositivo', { token: beto.token, corpo: { token: t } });
    assert.deepEqual(await aparelhosDe(ana), [t], 'Beto não pode apagar o aparelho da Ana');
    await amb.http('DELETE', '/eu/dispositivo', { token: ana.token, corpo: { token: t } });
    assert.deepEqual(await aparelhosDe(ana), []);
  });
});

describe('enviarPush (regras de quem recebe)', () => {
  it('manda para TODOS os aparelhos da pessoa, com a tag e os dados', async () => {
    const ana = await criarAlunoAtivo(amb);
    const [t1, t2] = [tokenFalso(), tokenFalso()];
    await registrar(ana, t1); await registrar(ana, t2, 'ios');
    const r = await amb.enviarPush({ usuarioId: ana.id, tipo: 'mensagem', titulo: 'Beto', corpo: 'oi', dados: { conversaId: 'abc' }, tag: 'chat_abc' });
    assert.equal(r.enviados, 2);
    assert.equal(amb.envios.length, 1);
    assert.deepEqual([...amb.envios[0].tokens].sort(), [t1, t2].sort());
    assert.equal(amb.envios[0].msg.tag, 'chat_abc');
    assert.deepEqual(amb.envios[0].msg.dados, { conversaId: 'abc', tipo: 'mensagem' });
  });

  it('respeita as preferências: desligou mensagens, não recebe mensagem', async () => {
    const ana = await criarAlunoAtivo(amb);
    await registrar(ana, tokenFalso());
    await amb.comoDono(pg => pg.query(`UPDATE usuario_preferencias SET notif_mensagens = false WHERE usuario_id = $1`, [ana.id]));
    const bloqueado = await amb.enviarPush({ usuarioId: ana.id, tipo: 'mensagem', titulo: 'x', corpo: 'y' });
    assert.equal(bloqueado.motivo, 'preferencias');
    assert.equal(amb.envios.length, 0);
    const outro = await amb.enviarPush({ usuarioId: ana.id, tipo: 'novo_post', titulo: 'x', corpo: 'y' });
    assert.equal(outro.enviados, 1, 'as outras categorias continuam ligadas');
  });

  it('"notificações gerais" desligadas bloqueia tudo, menos aviso da própria conta', async () => {
    const ana = await criarAlunoAtivo(amb);
    await registrar(ana, tokenFalso());
    await amb.comoDono(pg => pg.query(`UPDATE usuario_preferencias SET notif_geral = false WHERE usuario_id = $1`, [ana.id]));
    assert.equal((await amb.enviarPush({ usuarioId: ana.id, tipo: 'evento_admin', titulo: 'x', corpo: 'y' })).motivo, 'preferencias');
    assert.equal((await amb.enviarPush({ usuarioId: ana.id, tipo: 'conta_suspensa', titulo: 'x', corpo: 'y' })).enviados, 1);
  });

  it('sem aparelho cadastrado não envia (e não dá erro)', async () => {
    const ana = await criarAlunoAtivo(amb);
    const r = await amb.enviarPush({ usuarioId: ana.id, tipo: 'mensagem', titulo: 'x', corpo: 'y' });
    assert.equal(r.motivo, 'sem_aparelho');
  });

  it('apaga o token que o FCM diz não existir, mas NÃO apaga por erro passageiro', async () => {
    const ana = await criarAlunoAtivo(amb);
    const [morto, instavel, bom] = [tokenFalso(), tokenFalso(), tokenFalso()];
    for (const t of [morto, instavel, bom]) await registrar(ana, t);
    amb.responderPush((tokens) => tokens.map(t =>
      t === morto ? { ok: false, codigo: 'messaging/registration-token-not-registered' }
      : t === instavel ? { ok: false, codigo: 'messaging/internal-error' }
      : { ok: true }));
    const r = await amb.enviarPush({ usuarioId: ana.id, tipo: 'mensagem', titulo: 'x', corpo: 'y' });
    assert.deepEqual({ enviados: r.enviados, falhas: r.falhas, removidos: r.removidos }, { enviados: 1, falhas: 2, removidos: 1 });
    assert.deepEqual(await aparelhosDe(ana), [bom, instavel].sort());
  });

  it('permitePush: sem linha de preferências, tudo liga', () => {
    assert.equal(permitePush(undefined, 'mensagem'), true);
    assert.equal(permitePush({ notif_geral: true, notif_match: false }, 'solicitacao_match'), false);
    assert.equal(permitePush({ notif_geral: true, notif_match: false }, 'mensagem'), true);
  });
});
