import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { exigirLogin } from './auth.js';
import { validarArquivo, limparNomeOriginal, LIMITE_BYTES } from './armazenamento/tipos.js';

// Upload e download de arquivos (fotos, anexos). O arquivo em si fica no armazenamento
// (disco hoje; S3 ou similar depois); no banco só ficam os metadados (tabela `arquivos`).
//
//   POST /arquivos      corpo = os bytes do arquivo (ex.: fetch com body: blob)
//                       cabeçalho opcional X-Nome-Original
//                       → { id, mime, tamanho }. Depois ligue o id ao que for preciso
//                         (foto de perfil: PUT /eu/foto). Outras ligações entram com cada recurso.
//   GET  /arquivos/:id  só quem pode ver recebe (regra em PODE_VER)
//   PUT  /eu/foto       define ou remove a foto de perfil

const MENSAGENS = {
  arquivo_vazio: 'Nenhum arquivo foi enviado.',
  arquivo_grande_demais: 'Arquivo grande demais (máximo 25 MB).',
  imagem_grande_demais: 'Imagem grande demais (máximo 5 MB).',
  tipo_nao_permitido: 'Tipo de arquivo não permitido. Use imagem (JPG, PNG, WebP), PDF, DOCX ou vídeo MP4.',
};

// Quem pode ver o arquivo $1 sendo o usuário $2. Roda com o usuário logado no banco,
// então o RLS já esconde conversas, mensagens e resumos alheios.
// Ao criar um recurso novo que usa arquivo, acrescente a regra dele aqui.
const PODE_VER = `
  SELECT a.mime, a.nome_original, a.caminho FROM arquivos a
  WHERE a.id = $1 AND (
       a.dono_id = $2
    OR EXISTS (SELECT 1 FROM usuarios u WHERE u.foto_id = a.id AND u.status = 'ativo' AND u.excluido_em IS NULL)
    OR EXISTS (SELECT 1 FROM conversas c WHERE c.foto_id = a.id)
    OR EXISTS (SELECT 1 FROM mensagens m WHERE m.arquivo_id = a.id)
    OR EXISTS (SELECT 1 FROM resumos r WHERE r.arquivo_id = a.id)
    OR EXISTS (SELECT 1 FROM posts p WHERE NOT p.oculto AND p.capa_id = a.id)
    OR EXISTS (SELECT 1 FROM post_anexos pa JOIN posts p ON p.id = pa.post_id WHERE NOT p.oculto AND pa.arquivo_id = a.id)
  )`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function criarRotasArquivos({ db, cfg, armazenamento, limites }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });
  const loginParaBaixar = exigirLogin({ db, cfg, aceitarNaUrl: true });
  const limiteUpload = rateLimit({
    windowMs: limites.upload.windowMs, limit: limites.upload.max, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => req.usuario.id,
    validate: { keyGeneratorIpFallback: false },
    handler: (_req, res) => res.status(429).json({ erro: 'muitos_envios', mensagem: 'Muitos envios. Aguarde um instante.' }),
  });

  // O login vem ANTES de ler o corpo: quem não está logado não consegue nem mandar 25 MB
  r.post('/arquivos', login, limiteUpload, express.raw({ type: () => true, limit: Math.ceil(LIMITE_BYTES * 1.37) + 16 }), async (req, res) => {
    // Corpo = os bytes. Ou, com Content-Type application/x-simbio-base64, o texto em base64
    // (é o que o seletor de imagens do app entrega, e funciona igual no celular e no navegador).
    let bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (req.is('application/x-simbio-base64')) bytes = Buffer.from(bytes.toString('ascii').replace(/^data:[^,]*,/, ''), 'base64');
    const v = validarArquivo(bytes);
    if (v.erro) {
      return res.status(v.erro.endsWith('grande_demais') ? 413 : 400).json({ erro: v.erro, mensagem: MENSAGENS[v.erro] });
    }

    const id = randomUUID();                       // o nome no armazenamento é só este UUID
    await armazenamento.salvar(id, bytes);
    try {
      await db.query(
        `INSERT INTO arquivos (id, dono_id, nome_original, mime, tamanho, sha256, caminho)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, req.usuario.id, limparNomeOriginal(req.get('x-nome-original')), v.mime, bytes.length,
         createHash('sha256').update(bytes).digest('hex'), id]);   // caminho = o próprio UUID
    } catch (e) {
      await armazenamento.apagar(id).catch(() => {});   // não deixa arquivo órfão no armazenamento
      throw e;
    }
    res.status(201).json({ id, mime: v.mime, tamanho: bytes.length });
  });

  r.get('/arquivos/:id', loginParaBaixar, async (req, res) => {
    const naoEncontrado = () => res.status(404).json({ erro: 'nao_encontrado' });   // 404 também quando não pode ver
    if (!UUID.test(req.params.id)) return naoEncontrado();

    const arquivo = await db.transacao(
      async (c) => (await c.query(PODE_VER, [req.params.id, req.usuario.id])).rows[0],
      { usuarioId: req.usuario.id });
    if (!arquivo) return naoEncontrado();

    const bytes = await armazenamento.ler(arquivo.caminho);
    if (!bytes) return naoEncontrado();

    res.set({
      'Content-Type': arquivo.mime,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=3600',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    // imagens aparecem na tela; documentos e vídeos baixam
    if (arquivo.mime.startsWith('image/')) res.set('Content-Disposition', 'inline');
    else res.attachment(arquivo.nome_original ?? 'arquivo');
    res.send(bytes);
  });

  r.put('/eu/foto', login, async (req, res) => {
    const p = z.object({ arquivoId: z.union([z.string().regex(UUID), z.null()]) }).safeParse(req.body ?? {});
    if (!p.success) return res.status(400).json({ erro: 'dados_invalidos' });

    if (p.data.arquivoId) {
      const meu = (await db.query(
        `SELECT mime FROM arquivos WHERE id = $1 AND dono_id = $2`, [p.data.arquivoId, req.usuario.id])).rows[0];
      if (!meu) return res.status(404).json({ erro: 'nao_encontrado' });
      if (!meu.mime.startsWith('image/')) return res.status(400).json({ erro: 'precisa_ser_imagem', mensagem: 'A foto precisa ser uma imagem.' });
    }
    await db.query(`UPDATE usuarios SET foto_id = $2 WHERE id = $1`, [req.usuario.id, p.data.arquivoId]);
    res.json({ fotoId: p.data.arquivoId });
  });

  return r;
}
