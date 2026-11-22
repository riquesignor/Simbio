import { z } from 'zod';

// Toda a configuração vem de variáveis de ambiente (nunca do código).
// Se algo obrigatório faltar ou for fraco, o servidor nem sobe.
const lista = (s) => s.split(',').map(x => x.trim().toLowerCase()).filter(Boolean);

const esquema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),

  // Conexão com o PostgreSQL. Use o papel `simbio_app` (nunca o dono do banco).
  DATABASE_URL: z.string().min(1, 'DATABASE_URL é obrigatória'),
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),

  // Segredo que assina os tokens de acesso (mínimo 32 caracteres, aleatório)
  JWT_SECRET: z.string().min(32, 'JWT_SECRET precisa ter pelo menos 32 caracteres'),

  // Sites autorizados a chamar a API pelo navegador (separados por vírgula).
  // O app mobile não usa isso (não manda Origin).
  ORIGENS_PERMITIDAS: z.string().default(''),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0), // 1 atrás do Render/Railway

  // Endereço público desta API (vai nos links dos e-mails)
  URL_PUBLICA: z.string().url().default('http://localhost:3000'),

  // Quem pode se cadastrar
  DOMINIOS_ALUNO: z.string().default('escolas.anchieta.br'),
  DOMINIOS_FUNCIONARIO: z.string().default('anchieta.br'),

  // E-mail: "console" só escreve no terminal (desenvolvimento); "smtp" ou "brevo" enviam de verdade.
  // "brevo" usa a API HTTPS do Brevo: é o que funciona no Render grátis (que bloqueia as portas SMTP).
  EMAIL_MODO: z.enum(['console', 'smtp', 'brevo']).default('console'),
  BREVO_API_KEY: z.string().min(20).optional(),
  EMAIL_DE: z.string().default('Simbio <nao-responda@simbio.local>'),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USUARIO: z.string().optional(),
  SMTP_SENHA: z.string().optional(),

  // Arquivos (fotos, anexos). "disco" serve para desenvolvimento; em produção troque
  // por um armazenamento na nuvem (S3 ou compatível) implementando a mesma interface.
  ARMAZENAMENTO_DRIVER: z.enum(['disco', 'supabase']).default('disco'),
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_CHAVE: z.string().min(20).optional(),       // service_role / secret (nunca a anon)
  SUPABASE_BUCKET: z.string().default('arquivos'),
  ARMAZENAMENTO_DIR: z.string().default('./dados-arquivos'),

  // Push (FCM). Sem as 3 variáveis o servidor só registra no log (desenvolvimento).
  FIREBASE_PROJECT_ID: z.string().optional(),
  FIREBASE_CLIENT_EMAIL: z.string().optional(),
  FIREBASE_PRIVATE_KEY: z.string().optional(),

  // Segredo das tarefas agendadas (lembretes). Sem ele a rota fica desligada.
  CRON_SECRET: z.string().min(32, 'CRON_SECRET precisa ter pelo menos 32 caracteres').optional(),
}).superRefine((c, ctx) => {
  if (c.NODE_ENV === 'production' && c.EMAIL_MODO === 'console') {
    ctx.addIssue({ code: 'custom', path: ['EMAIL_MODO'], message: 'Em produção use EMAIL_MODO=brevo (ou smtp)' });
  }
  if (c.EMAIL_MODO === 'brevo' && !c.BREVO_API_KEY) {
    ctx.addIssue({ code: 'custom', path: ['BREVO_API_KEY'], message: 'BREVO_API_KEY é obrigatória com EMAIL_MODO=brevo' });
  }
  if (c.EMAIL_MODO === 'smtp' && !(c.SMTP_HOST && c.SMTP_USUARIO && c.SMTP_SENHA)) {
    ctx.addIssue({ code: 'custom', path: ['SMTP_HOST'], message: 'SMTP_HOST, SMTP_USUARIO e SMTP_SENHA são obrigatórios com EMAIL_MODO=smtp' });
  }
});

export function carregarConfig(env = process.env) {
  const r = esquema.safeParse(env);
  if (!r.success) {
    const msg = r.error.issues.map(i => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Configuração inválida:\n${msg}`);
  }
  const c = r.data;
  return Object.freeze({
    ...c,
    producao: c.NODE_ENV === 'production',
    origensPermitidas: lista(c.ORIGENS_PERMITIDAS).map(o => o.replace(/\/$/, '')),
    dominiosAluno: lista(c.DOMINIOS_ALUNO),
    dominiosFuncionario: lista(c.DOMINIOS_FUNCIONARIO),
  });
}
