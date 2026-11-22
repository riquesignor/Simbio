import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { criarEnviadorDeEmail, separarRemetente } from '../src/email.js';

describe('E-mail pela API do Brevo', () => {
  it('separa nome e e-mail do remetente', () => {
    assert.deepEqual(separarRemetente('Simbio <contato@exemplo.com>'), { name: 'Simbio', email: 'contato@exemplo.com' });
    assert.deepEqual(separarRemetente('contato@exemplo.com'), { email: 'contato@exemplo.com' });
  });

  it('manda pela API HTTPS com a chave no cabeçalho', async () => {
    let pedido;
    const enviar = criarEnviadorDeEmail(
      { EMAIL_MODO: 'brevo', BREVO_API_KEY: 'xkeysib-chave-de-teste-123456', EMAIL_DE: 'Simbio <contato@exemplo.com>' },
      { fetch: async (url, op) => { pedido = { url, ...op, corpo: JSON.parse(op.body) }; return new Response('{"messageId":"1"}', { status: 201 }); } },
    );
    await enviar({ para: 'aluno@escolas.anchieta.br', assunto: 'Confirme', texto: 'link' });
    assert.equal(pedido.url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(pedido.headers['api-key'], 'xkeysib-chave-de-teste-123456');
    assert.deepEqual(pedido.corpo.sender, { name: 'Simbio', email: 'contato@exemplo.com' });
    assert.deepEqual(pedido.corpo.to, [{ email: 'aluno@escolas.anchieta.br' }]);
  });

  it('erro do Brevo vira exceção com o motivo', async () => {
    const enviar = criarEnviadorDeEmail(
      { EMAIL_MODO: 'brevo', BREVO_API_KEY: 'xkeysib-chave-de-teste-123456', EMAIL_DE: 'Simbio <contato@exemplo.com>' },
      { fetch: async () => new Response('{"code":"unauthorized","message":"Key not found"}', { status: 401 }) },
    );
    await assert.rejects(enviar({ para: 'a@b.com', assunto: 'x', texto: 'y' }), /401.*Key not found/);
  });
});
