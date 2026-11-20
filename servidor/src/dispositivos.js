import { Router } from 'express';
import { z } from 'zod';
import { exigirLogin } from './auth.js';

// O app registra o token do aparelho (FCM) depois de entrar, e remove ao sair.
// Um aparelho = um token. Se outra pessoa entra no mesmo celular, o token passa para ela.
const corpo = z.object({
  token: z.string().trim().min(20).max(4096),
  plataforma: z.enum(['android', 'ios', 'web']).default('android'),
});

export function criarRotasDispositivos({ db, cfg }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });

  r.put('/eu/dispositivo', login, async (req, res) => {
    const p = corpo.safeParse(req.body ?? {});
    if (!p.success) return res.status(400).json({ erro: 'dados_invalidos' });
    await db.query(
      `INSERT INTO dispositivos_push (usuario_id, token, plataforma) VALUES ($1, $2, $3)
       ON CONFLICT (token) DO UPDATE SET usuario_id = EXCLUDED.usuario_id,
         plataforma = EXCLUDED.plataforma, ultimo_uso_em = now()`,
      [req.usuario.id, p.data.token, p.data.plataforma]);
    res.status(204).end();
  });

  r.delete('/eu/dispositivo', login, async (req, res) => {
    const p = corpo.pick({ token: true }).safeParse(req.body ?? {});
    if (!p.success) return res.status(400).json({ erro: 'dados_invalidos' });
    // só remove o token da própria pessoa
    await db.query(`DELETE FROM dispositivos_push WHERE token = $1 AND usuario_id = $2`, [p.data.token, req.usuario.id]);
    res.status(204).end();
  });

  return r;
}
