import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { timingSafeEqual } from 'node:crypto';
import { executarLembretes } from './lembretes.js';

// Rotas chamadas por um agendador (GitHub Actions, cron do servidor...), nunca pelo app.
// Protegidas por um segredo no cabeçalho X-Cron-Secret. Sem CRON_SECRET configurado, a
// rota nem existe (404).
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

  r.post('/tarefas/lembretes-diarios', limite, async (req, res) => {
    if (!cfg.CRON_SECRET) return res.status(404).json({ erro: 'nao_encontrado' });
    if (!igual(req.get('x-cron-secret'), cfg.CRON_SECRET)) return res.status(401).json({ erro: 'nao_autorizado' });
    res.json(await executarLembretes({ db, enviarPush }));
  });

  return r;
}
