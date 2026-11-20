import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { timingSafeEqual } from 'node:crypto';
import { executarLembretes } from './lembretes.js';
import { executarDecaimento } from './decaimento.js';

// Rotas chamadas por um agendador (GitHub Actions, cron do servidor...), nunca pelo app.
// Protegidas por um segredo no cabeçalho X-Cron-Secret. Sem CRON_SECRET configurado, a
// rota nem existe (404).
//
//   POST /tarefas/diarias   lembretes da agenda + decaimento por inatividade (1x por dia)
const igual = (a, b) => {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
};

export function criarRotasTarefas({ db, cfg, enviarPush }) {
  const r = Router();
  const limite = rateLimit({
    windowMs: 60_000, limit: 10, standardHeaders: true, legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ erro: 'muitas_requisicoes' }),
  });

  const protegida = (req, res, next) => {
    if (!cfg.CRON_SECRET) return res.status(404).json({ erro: 'nao_encontrado' });
    if (!igual(req.get('x-cron-secret'), cfg.CRON_SECRET)) return res.status(401).json({ erro: 'nao_autorizado' });
    next();
  };

  r.post('/tarefas/diarias', limite, protegida, async (_req, res) => {
    const lembretes = await executarLembretes({ db, enviarPush });
    const decaimento = await executarDecaimento({ db });
    res.json({ lembretes, decaimento });
  });

  return r;
}
