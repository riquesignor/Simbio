import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { criarAmbiente } from './ambiente.js';
import { criarAlunoAtivo, PNG, jpeg, pdf, mp4, webp, docx, zipQualquer, executavel } from './ajudantes.js';
import { detectarTipo, validarArquivo, limparNomeOriginal } from '../src/armazenamento/tipos.js';

let amb;
before(async () => { amb = await criarAmbiente(); });
after(async () => { await amb.fechar(); });

const enviar = (pessoa, bytes, nome) =>
  amb.http('POST', '/arquivos', { token: pessoa?.token, bytes, cabecalhos: nome ? { 'x-nome-original': nome } : {} });

describe('Tipo do arquivo (pelos bytes, não pela extensão)', () => {
  it('reconhece os formatos permitidos', () => {
    assert.equal(detectarTipo(PNG), 'image/png');
    assert.equal(detectarTipo(jpeg()), 'image/jpeg');
    assert.equal(detectarTipo(webp()), 'image/webp');
    assert.equal(detectarTipo(pdf()), 'application/pdf');
    assert.equal(detectarTipo(mp4()), 'video/mp4');
    assert.match(detectarTipo(docx()), /wordprocessingml/);
  });

  it('recusa executável, ZIP qualquer, vazio e lixo', () => {
    assert.equal(detectarTipo(executavel()), null);
    assert.equal(detectarTipo(zipQualquer()), null, 'um ZIP que não é DOCX não pode passar');
    assert.equal(validarArquivo(Buffer.alloc(0)).erro, 'arquivo_vazio');
    assert.equal(validarArquivo(Buffer.from('<script>alert(1)</script>')).erro, 'tipo_nao_permitido');
  });

  it('limita o tamanho (imagem 5 MB, qualquer arquivo 25 MB)', () => {
    assert.equal(validarArquivo(jpeg(6 * 1024 * 1024)).erro, 'imagem_grande_demais');
    assert.equal(validarArquivo(Buffer.concat([pdf(), Buffer.alloc(26 * 1024 * 1024)])).erro, 'arquivo_grande_demais');
  });

  it('limpa o nome original (sem caminho nem caracteres de controle)', () => {
    assert.equal(limparNomeOriginal('../../etc/passwd'), 'passwd');
    assert.equal(limparNomeOriginal('C:\\Users\\x\\foto.png'), 'foto.png');
    assert.equal(limparNomeOriginal('a\u0000b\nc.png'), 'abc.png');
    assert.equal(limparNomeOriginal('   '), null);
  });
});

describe('Enviar arquivo (POST /arquivos)', () => {
  it('exige login', async () => {
    assert.equal((await enviar(null, PNG)).status, 401);
  });

  it('guarda a imagem com nome UUID (não o nome enviado) e registra os metadados', async () => {
    const ana = await criarAlunoAtivo(amb);
    const r = await enviar(ana, PNG, '../../minha foto.png');
    assert.equal(r.status, 201, r.texto);
    assert.equal(r.json.mime, 'image/png');
    const noDisco = path.join(amb.dirArquivos, r.json.id.slice(0, 2), r.json.id);
    assert.ok(fs.existsSync(noDisco), 'o arquivo deveria estar no armazenamento, com o UUID como nome');
    const linha = (await amb.comoDono(pg => pg.query(`SELECT dono_id, nome_original, mime, tamanho, sha256 FROM arquivos WHERE id = $1`, [r.json.id]))).rows[0];
    assert.equal(linha.dono_id, ana.id);
    assert.equal(linha.nome_original, 'minha foto.png', 'o caminho do nome enviado precisa ser descartado');
    assert.equal(linha.tamanho, PNG.length);
    assert.match(linha.sha256, /^[0-9a-f]{64}$/);
  });

  it('recusa executável disfarçado de imagem, mesmo dizendo ser image/png', async () => {
    const ana = await criarAlunoAtivo(amb);
    const r = await amb.http('POST', '/arquivos', { token: ana.token, bytes: executavel(), cabecalhos: { 'content-type': 'image/png' } });
    assert.equal(r.status, 400);
    assert.equal(r.json.erro, 'tipo_nao_permitido');
  });

  it('recusa imagem grande (413) e arquivo vazio (400)', async () => {
    const ana = await criarAlunoAtivo(amb);
    assert.equal((await enviar(ana, jpeg(6 * 1024 * 1024))).status, 413);
    assert.equal((await enviar(ana, Buffer.alloc(0))).status, 400);
  });
});

describe('Baixar arquivo (GET /arquivos/:id)', () => {
  it('o dono baixa; outra pessoa NÃO (e recebe 404, sem revelar que existe)', async () => {
    const ana = await criarAlunoAtivo(amb);
    const beto = await criarAlunoAtivo(amb);
    const { json } = await enviar(ana, pdf(), 'trabalho.pdf');

    const dono = await amb.http('GET', `/arquivos/${json.id}`, { token: ana.token });
    assert.equal(dono.status, 200);
    assert.equal(dono.headers.get('content-type'), 'application/pdf');
    assert.match(dono.headers.get('content-disposition'), /attachment/);
    assert.equal(dono.headers.get('x-content-type-options'), 'nosniff');

    assert.equal((await amb.http('GET', `/arquivos/${json.id}`, { token: beto.token })).status, 404);
    assert.equal((await amb.http('GET', `/arquivos/${json.id}`)).status, 401);
  });

  it('imagem aparece na tela (inline) e não aceita id malformado nem caminho', async () => {
    const ana = await criarAlunoAtivo(amb);
    const { json } = await enviar(ana, PNG);
    const r = await amb.http('GET', `/arquivos/${json.id}`, { token: ana.token });
    assert.equal(r.headers.get('content-disposition'), 'inline');
    assert.equal((await amb.http('GET', '/arquivos/..%2F..%2Fsegredo', { token: ana.token })).status, 404);
    assert.equal((await amb.http('GET', '/arquivos/nao-e-um-uuid', { token: ana.token })).status, 404);
  });

  it('o armazenamento recusa chave com caminho (path traversal)', async () => {
    await assert.rejects(amb.armazenamento.ler('../../etc/passwd'), /Chave de arquivo inválida/);
    await assert.rejects(amb.armazenamento.salvar('..', Buffer.from('x')), /Chave de arquivo inválida/);
  });
});

describe('Foto de perfil (PUT /eu/foto)', () => {
  it('depois de definida, outros alunos veem; ao remover, deixam de ver', async () => {
    const ana = await criarAlunoAtivo(amb);
    const beto = await criarAlunoAtivo(amb);
    const { json } = await enviar(ana, PNG);
    assert.equal((await amb.http('GET', `/arquivos/${json.id}`, { token: beto.token })).status, 404, 'ainda é privado');

    const def = await amb.http('PUT', '/eu/foto', { token: ana.token, corpo: { arquivoId: json.id } });
    assert.equal(def.status, 200);
    assert.equal((await amb.http('GET', '/eu', { token: ana.token })).json.usuario.fotoId, json.id);
    assert.equal((await amb.http('GET', `/arquivos/${json.id}`, { token: beto.token })).status, 200);

    await amb.http('PUT', '/eu/foto', { token: ana.token, corpo: { arquivoId: null } });
    assert.equal((await amb.http('GET', `/arquivos/${json.id}`, { token: beto.token })).status, 404);
  });

  it('não aceita arquivo de outra pessoa nem PDF como foto', async () => {
    const ana = await criarAlunoAtivo(amb);
    const beto = await criarAlunoAtivo(amb);
    const dela = (await enviar(ana, PNG)).json.id;
    const doc = (await enviar(beto, pdf())).json.id;
    assert.equal((await amb.http('PUT', '/eu/foto', { token: beto.token, corpo: { arquivoId: dela } })).status, 404);
    const pdfComoFoto = await amb.http('PUT', '/eu/foto', { token: beto.token, corpo: { arquivoId: doc } });
    assert.equal(pdfComoFoto.status, 400);
  });
});

describe('Anexo de conversa respeita quem participa (RLS)', () => {
  it('só quem está na conversa baixa o anexo de uma mensagem', async () => {
    const ana = await criarAlunoAtivo(amb);
    const beto = await criarAlunoAtivo(amb);
    const caio = await criarAlunoAtivo(amb);
    const arquivoId = (await enviar(ana, jpeg())).json.id;

    await amb.comoDono(async (pg) => {
      const [a, b] = [ana.id, beto.id].sort();
      const c = (await pg.query(`INSERT INTO conversas (tipo, par_a, par_b) VALUES ('direta', $1, $2) RETURNING id`, [a, b])).rows[0].id;
      await pg.query(`INSERT INTO conversa_membros (conversa_id, usuario_id) VALUES ($1, $2), ($1, $3)`, [c, ana.id, beto.id]);
      await pg.query(`INSERT INTO mensagens (conversa_id, remetente_id, tipo, arquivo_id) VALUES ($1, $2, 'imagem', $3)`, [c, ana.id, arquivoId]);
    });

    assert.equal((await amb.http('GET', `/arquivos/${arquivoId}`, { token: beto.token })).status, 200, 'o outro participante vê');
    assert.equal((await amb.http('GET', `/arquivos/${arquivoId}`, { token: caio.token })).status, 404, 'quem está fora não vê');
  });
});

describe('Token na URL (para <Image> no navegador)', () => {
  it('vale só para baixar arquivo, nunca para as outras rotas', async () => {
    const ana = await criarAlunoAtivo(amb);
    const { id } = (await amb.http('POST', '/arquivos', { token: ana.token, bytes: PNG })).json;
    assert.equal((await amb.http('GET', `/arquivos/${id}?token=${ana.token}`)).status, 200);
    assert.equal((await amb.http('GET', `/arquivos/${id}?token=falso`)).status, 401);
    assert.equal((await amb.http('GET', `/eu?token=${ana.token}`)).status, 401, 'outras rotas ignoram');
  });
});

describe('Envio em base64 (seletor de imagens do app)', () => {
  it('aceita o texto base64 (com ou sem prefixo data:) e confere o tipo real', async () => {
    const ana = await criarAlunoAtivo(amb);
    const cab = { 'content-type': 'application/x-simbio-base64' };
    const r = await amb.http('POST', '/arquivos', { token: ana.token, cabecalhos: cab, bytes: PNG.toString('base64') });
    assert.equal(r.status, 201, r.texto);
    assert.equal(r.json.mime, 'image/png');
    const r2 = await amb.http('POST', '/arquivos', { token: ana.token, cabecalhos: cab, bytes: 'data:image/png;base64,' + PNG.toString('base64') });
    assert.equal(r2.status, 201);
    const exe = await amb.http('POST', '/arquivos', { token: ana.token, cabecalhos: cab, bytes: executavel().toString('base64') });
    assert.equal(exe.status, 400);
  });
});

describe('Upload pelo navegador (CORS)', () => {
  it('o preflight libera o cabeçalho com o nome do arquivo', async () => {
    const r = await amb.http('OPTIONS', '/arquivos', { cabecalhos: {
      origin: 'https://app.teste', 'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization,content-type,x-nome-original',
    } });
    assert.match(r.headers.get('access-control-allow-headers') ?? '', /x-nome-original/i);
  });
});
