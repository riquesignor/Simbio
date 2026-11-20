import assert from 'node:assert/strict';

// Funções de apoio dos testes: criar uma conta já ativa e entrar.
export const SENHA = 'senha-boa-123';
let contador = 0;

export async function criarAlunoAtivo(amb, extra = {}) {
  contador++;
  const dados = {
    nome: `Pessoa Teste ${contador}`, email: `pessoa${contador}.${Date.now()}@escolas.anchieta.br`,
    senha: SENHA, ra: `RB${Date.now()}${contador}`.slice(0, 20), serie: '1', curso: 'Regular', sala: 'A',
    aceiteTermos: true, ...extra,
  };
  const c = await amb.http('POST', '/auth/cadastro', { corpo: dados });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  const v = await amb.http('POST', '/auth/verificar-email', { corpo: { token: amb.tokenDoEmail(dados.email) } });
  assert.equal(v.status, 200, JSON.stringify(v.json));
  const l = await amb.http('POST', '/auth/login', { corpo: { email: dados.email, senha: SENHA, cliente: 'mobile' } });
  assert.equal(l.status, 200, JSON.stringify(l.json));
  return { ...dados, id: l.json.usuario.id, token: l.json.accessToken };
}

// Muda o tipo de alguém direto no banco (como faria um administrador) e entra de novo
export async function tornar(amb, pessoa, tipo) {
  await amb.comoDono(pg => pg.query(`UPDATE usuarios SET tipo = $2 WHERE id = $1`, [pessoa.id, tipo]));
  return pessoa;
}

// Imagens/arquivos mínimos, com os bytes iniciais certos de cada formato
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
export const jpeg = (extra = 0) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.alloc(20 + extra)]);
export const pdf = () => Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
export const mp4 = () => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(20)]);
export const webp = () => Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(20)]);
export const docx = () => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(26), Buffer.from('word/document.xml'), Buffer.alloc(20)]);
export const zipQualquer = () => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(26), Buffer.from('arquivo.txt'), Buffer.alloc(20)]);
export const executavel = () => Buffer.concat([Buffer.from('MZ'), Buffer.alloc(60)]);
