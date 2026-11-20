import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { criarRotasAuth, criarRotasEu } from './auth.js';
import { criarRotasArquivos } from './arquivos.js';
import { criarRotasDispositivos } from './dispositivos.js';
import { criarRotasTarefas } from './tarefas/rotas.js';

const LIMITES_PADRAO = {
  global: { windowMs: 60_000, max: 300 },        // por IP, todas as rotas
  auth: { windowMs: 60_000, max: 30 },           // rotas de /auth
  login: { windowMs: 15 * 60_000, max: 8 },      // falhas de login por IP + e-mail
  upload: { windowMs: 60_000, max: 20 },         // envios de arquivo por usuário
};

export function criarApp({ cfg, db, enviarEmail, armazenamento, enviarPush, limites = {} }) {
  const lim = { ...LIMITES_PADRAO, ...limites };
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', cfg.TRUST_PROXY);

  app.use(helmet({ hsts: cfg.producao }));
  app.use(cors({
    // Sem Origin (app mobile, curl) passa; no navegador só os sites da lista.
    origin: (origem, cb) => cb(null, !origem || cfg.origensPermitidas.includes(origem.replace(/\/$/, ''))),
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Simbio-Web'],
  }));

  app.use(rateLimit({
    windowMs: lim.global.windowMs, limit: lim.global.max, standardHeaders: true, legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ erro: 'muitas_requisicoes', mensagem: 'Muitas requisições. Aguarde um instante.' }),
  }));

  // Corpo pequeno de propósito (fotos e arquivos terão rota de upload própria)
  app.use(express.json({ limit: '20kb' }));
  app.use(express.urlencoded({ extended: false, limit: '5kb' }));
  app.use(cookieParser());

  app.get('/saude', async (_req, res) => {
    try { await db.query('SELECT 1'); res.json({ ok: true }); }
    catch { res.status(503).json({ ok: false }); }
  });

  app.use('/auth', criarRotasAuth({ db, cfg, enviarEmail, limites: lim }));
  app.use('/', criarRotasEu({ db, cfg }));
  app.use('/', criarRotasDispositivos({ db, cfg }));
  app.use('/', criarRotasArquivos({ db, cfg, armazenamento, limites: lim }));
  app.use('/', criarRotasTarefas({ db, cfg, enviarPush }));

  app.use((_req, res) => res.status(404).json({ erro: 'nao_encontrado' }));

  // Erros: detalhe só no log do servidor; o cliente recebe mensagem genérica
  // eslint-disable-next-line no-unused-vars
  app.use((e, req, res, _next) => {
    if (e?.type === 'entity.too.large') return res.status(413).json({ erro: 'corpo_grande_demais' });
    if (e?.type === 'entity.parse.failed') return res.status(400).json({ erro: 'json_invalido' });
    console.error(`Erro em ${req.method} ${req.path}:`, e);
    res.status(500).json({ erro: 'erro_interno', mensagem: 'Algo deu errado. Tente novamente.' });
  });

  return app;
}
