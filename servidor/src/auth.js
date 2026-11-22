import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { isIP } from 'node:net';
import { z } from 'zod';
import {
  hashSenha, verificarSenha, gastarTempoDeVerificacao, novoToken, hashToken,
  assinarAcesso, usuarioDoAcesso, VALIDADE_ACESSO_SEG,
} from './seguranca.js';
import { paginaConfirmarEmail, paginaRedefinirSenha, paginaResultado } from './paginas.js';

const DIAS_SESSAO = 30;
const HORAS_VERIFICAR_EMAIL = 24;
const HORAS_REDEFINIR_SENHA = 1;
const VERSAO_TERMOS = 'v1';
const COOKIE = 'simbio_refresh';

// ── validação (Zod): só o que está aqui entra; o resto é ignorado ──
const email = z.string().trim().toLowerCase().max(254).pipe(z.email('E-mail inválido.'));
const senhaNova = z.string().min(8, 'A senha precisa ter pelo menos 8 caracteres.').max(128, 'Senha muito longa.');
const texto = (max) => z.string().trim().max(max).optional().transform(v => v || undefined);

const esquemas = {
  cadastro: z.object({
    nome: z.string().trim().min(2, 'Informe seu nome.').max(120),
    email,
    senha: senhaNova,
    ra: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{3,20}$/, 'RA inválido.').optional(),
    serie: texto(10), curso: texto(40), sala: texto(10),
    papel: z.enum(['aprender', 'ensinar']).default('aprender'),
    aceiteTermos: z.literal(true, { error: 'É preciso aceitar os termos e a política de privacidade.' }),
  }),
  login: z.object({
    email,
    senha: z.string().min(1).max(128),
    cliente: z.enum(['web', 'mobile']).default('web'),
  }),
  token: z.object({ token: z.string().min(20).max(200) }),
  esqueci: z.object({ email }),
  redefinir: z.object({ token: z.string().min(20).max(200), senha: senhaNova }),
  alterar: z.object({ senhaAtual: z.string().min(1).max(128), senhaNova }),
  refresh: z.object({
    refreshToken: z.string().min(20).max(200).optional(),
    cliente: z.enum(['web', 'mobile']).default('web'),
  }),
};

function validar(esquema, dados) {
  const r = esquema.safeParse(dados ?? {});
  if (r.success) return { dados: r.data };
  return {
    erro: {
      erro: 'dados_invalidos',
      campos: r.error.issues.map(i => ({ campo: i.path.join('.') || 'corpo', mensagem: i.message })),
    },
  };
}

const ipDe = (req) => (req.ip && isIP(req.ip) ? req.ip : null);

async function auditar(c, usuarioId, acao, req, detalhes = {}) {
  await c.query(
    `INSERT INTO auditoria (usuario_id, acao, detalhes, ip) VALUES ($1, $2, $3::jsonb, $4)`,
    [usuarioId, acao, JSON.stringify(detalhes), ipDe(req)],
  );
}

// O que o próprio usuário pode ver de si (nunca hash de senha, nunca campos internos)
const perfil = (u) => ({
  id: u.id,
  email: u.email,
  nome: u.nome_completo,
  ra: u.ra,
  serie: u.serie, curso: u.curso, sala: u.sala,
  tipo: u.tipo,
  papel: u.papel_comunidade,
  status: u.status,
  bio: u.bio,
  xp: u.xp_total,
  moedas: u.moedas_saldo,
  streakDias: u.streak_dias,
  visibilidade: u.visibilidade,
  emailVerificado: !!u.email_verificado_em,
  fotoId: u.foto_id ?? null,        // baixe em GET /arquivos/:fotoId
  visivelMatch: u.visivel_match ?? true,
  mostrarStatusOnline: u.mostrar_status_online ?? true,
});

const COLUNAS_PERFIL = `id, email, email_verificado_em, nome_completo, ra, serie, curso, sala, tipo,
  papel_comunidade, status, bio, xp_total, moedas_saldo, streak_dias, visibilidade, foto_id,
  visivel_match, mostrar_status_online`;

// Conta de aluno ativa ao confirmar o e-mail. Conta de funcionário fica
// pendente até um administrador aprovar (ninguém vira admin sozinho).
const ehDominio = (emailDoUsuario, dominios) => dominios.some(d => emailDoUsuario.endsWith(`@${d}`));

export function criarRotasAuth({ db, cfg, enviarEmail, enviarPush = async () => {}, limites }) {
  const r = Router();

  // ── limites de tentativas ──
  const resposta429 = (_req, res) => res.status(429).json({ erro: 'muitas_tentativas', mensagem: 'Muitas tentativas. Aguarde alguns minutos.' });
  const limiteAuth = rateLimit({ windowMs: limites.auth.windowMs, limit: limites.auth.max, standardHeaders: true, legacyHeaders: false, handler: resposta429 });
  const limiteLogin = rateLimit({
    windowMs: limites.login.windowMs, limit: limites.login.max, skipSuccessfulRequests: true,
    standardHeaders: true, legacyHeaders: false, handler: resposta429,
    // por IP + e-mail: quem erra a senha de uma conta não trava as outras
    keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? '')}|${String(req.body?.email ?? '').toLowerCase().slice(0, 254)}`,
  });
  r.use(limiteAuth);

  // ── sessão (refresh token) ──
  async function abrirSessao(c, usuarioId, req) {
    const token = novoToken();
    await c.query(
      `INSERT INTO sessoes (usuario_id, token_hash, expira_em, ip, user_agent)
       VALUES ($1, $2, now() + make_interval(days => $3), $4, $5)`,
      [usuarioId, hashToken(token), DIAS_SESSAO, ipDe(req), String(req.get('user-agent') ?? '').slice(0, 300) || null],
    );
    return token;
  }

  // Web: o refresh token vai num cookie que o JavaScript não lê. Mobile: vai no corpo.
  // Cookie da sessão no navegador. Em produção a API (onrender.com) e o site ficam em domínios
  // diferentes, então precisa de SameSite=None + Secure (+ Partitioned, que os navegadores exigem
  // para cookie de outro site). Continua protegido: o /auth/refresh só aceita o cookie junto com o
  // cabeçalho X-Simbio-Web, que o navegador só deixa mandar para os sites liberados no CORS.
  const opcoesCookie = () => cfg.producao
    ? { httpOnly: true, secure: true, sameSite: 'none', partitioned: true, path: '/auth' }
    : { httpOnly: true, secure: false, sameSite: 'strict', path: '/auth' };

  async function responderSessao(res, usuario, refreshToken, cliente, status = 200) {
    const accessToken = await assinarAcesso(cfg, usuario.id);
    const corpo = { accessToken, expiraEmSegundos: VALIDADE_ACESSO_SEG, usuario: perfil(usuario) };
    if (cliente === 'mobile') {
      corpo.refreshToken = refreshToken;
    } else {
      res.cookie(COOKIE, refreshToken, {
        ...opcoesCookie(), maxAge: DIAS_SESSAO * 864e5,
      });
    }
    res.status(status).json(corpo);
  }

  // Refresh pelo cookie exige um cabeçalho que outro site não consegue enviar (anti-CSRF)
  const refreshDaRequisicao = (req, corpo) => {
    if (corpo.refreshToken) return { token: corpo.refreshToken, doCookie: false };
    const c = req.cookies?.[COOKIE];
    if (c && req.get('x-simbio-web') === '1') return { token: c, doCookie: true };
    return { token: null, doCookie: false };
  };

  const revogarTodas = (c, usuarioId) =>
    c.query(`UPDATE sessoes SET revogada_em = now() WHERE usuario_id = $1 AND revogada_em IS NULL`, [usuarioId]);

  async function ativarSePuder(c, usuario) {
    // aluno confirma e-mail → ativo; funcionário continua pendente (aprovação manual)
    if (usuario.status === 'pendente' && ehDominio(usuario.email, cfg.dominiosAluno)) {
      await c.query(`UPDATE usuarios SET status = 'ativo' WHERE id = $1`, [usuario.id]);
      return true;
    }
    return false;
  }

  async function enviarLinkConfirmacao(usuario, token) {
    await enviarEmail({
      para: usuario.email,
      assunto: 'Confirme seu e-mail no Simbio',
      texto: `Olá, ${usuario.nome_completo.split(' ')[0]}!\n\nConfirme seu e-mail para ativar sua conta (o link vale ${HORAS_VERIFICAR_EMAIL} horas):\n${cfg.URL_PUBLICA}/auth/verificar-email?token=${token}\n\nSe não foi você, ignore esta mensagem.`,
    });
  }

  // ── CADASTRO ──
  r.post('/cadastro', async (req, res) => {
    const { dados, erro } = validar(esquemas.cadastro, req.body);
    if (erro) return res.status(400).json(erro);

    const aluno = ehDominio(dados.email, cfg.dominiosAluno);
    const funcionario = ehDominio(dados.email, cfg.dominiosFuncionario);
    if (!aluno && !funcionario) {
      return res.status(400).json({ erro: 'email_nao_permitido', mensagem: 'Use seu e-mail institucional da escola.' });
    }
    if (aluno && !dados.ra) {
      return res.status(400).json({ erro: 'dados_invalidos', campos: [{ campo: 'ra', mensagem: 'Informe seu RA.' }] });
    }

    const senha_hash = await hashSenha(dados.senha);
    const token = novoToken();
    try {
      const usuario = await db.transacao(async (c) => {
        // tipo e status vêm SEMPRE do servidor, nunca do que o app mandou
        const { rows } = await c.query(
          `INSERT INTO usuarios (email, senha_hash, nome_completo, ra, serie, curso, sala, papel_comunidade, tipo, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'Aluno', 'pendente')
           RETURNING ${COLUNAS_PERFIL}`,
          [dados.email, senha_hash, dados.nome, aluno ? dados.ra : null, dados.serie ?? null, dados.curso ?? null, dados.sala ?? null, dados.papel],
        );
        const u = rows[0];
        await c.query(`INSERT INTO usuario_preferencias (usuario_id) VALUES ($1)`, [u.id]);
        for (const documento of ['termos', 'privacidade']) {
          await c.query(`INSERT INTO consentimentos (usuario_id, documento, versao, ip) VALUES ($1, $2, $3, $4)`,
            [u.id, documento, VERSAO_TERMOS, ipDe(req)]);
        }
        await c.query(
          `INSERT INTO tokens_verificacao (usuario_id, finalidade, token_hash, expira_em)
           VALUES ($1, 'verificar_email', $2, now() + make_interval(hours => $3))`,
          [u.id, hashToken(token), HORAS_VERIFICAR_EMAIL],
        );
        await auditar(c, u.id, 'cadastro', req, { dominio: aluno ? 'aluno' : 'funcionario' });
        return u;
      });
      try {
        await enviarLinkConfirmacao(usuario, token);
      } catch (e) {
        // A conta já foi gravada: não devolve erro (a pessoa ficaria presa em "e-mail já cadastrado").
        // Ela pede outro link pelo login ("Reenviar e-mail de confirmação").
        console.error('Falha ao enviar e-mail de confirmação:', e.message);
        return res.status(201).json({ mensagem: 'Conta criada, mas o e-mail de confirmação não saiu. Na tela de login, toque em "Reenviar e-mail de confirmação".', emailEnviado: false });
      }
      return res.status(201).json({ mensagem: 'Conta criada. Enviamos um link de confirmação para o seu e-mail.', emailEnviado: true });
    } catch (e) {
      if (e.code === '23505') { // violação de UNIQUE (e-mail ou RA)
        const campo = String(e.constraint ?? '').includes('ra') ? 'RA' : 'E-mail';
        return res.status(409).json({ erro: 'ja_cadastrado', mensagem: `${campo} já cadastrado.` });
      }
      throw e;
    }
  });

  // ── CONFIRMAR E-MAIL ──
  r.get('/verificar-email', (req, res) => {
    const token = String(req.query.token ?? '');
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    res.type('html').send(paginaConfirmarEmail(token));
  });

  r.post('/verificar-email', async (req, res) => {
    const doFormulario = !!req.is('application/x-www-form-urlencoded');
    const { dados, erro } = validar(esquemas.token, req.body);
    const falhar = (status, json, msg) => {
      if (!doFormulario) return res.status(status).json(json);
      res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'");
      return res.status(status).type('html').send(paginaResultado(false, 'Link inválido', msg));
    };
    if (erro) return falhar(400, erro, 'Este link não é válido.');

    const resultado = await db.transacao(async (c) => {
      const t = await c.query(
        `SELECT id, usuario_id FROM tokens_verificacao
         WHERE token_hash = $1 AND finalidade = 'verificar_email' AND usado_em IS NULL AND expira_em > now()
         FOR UPDATE`, [hashToken(dados.token)]);
      if (!t.rows[0]) return null;
      await c.query(`UPDATE tokens_verificacao SET usado_em = now() WHERE id = $1`, [t.rows[0].id]);
      const u = (await c.query(`SELECT ${COLUNAS_PERFIL} FROM usuarios WHERE id = $1`, [t.rows[0].usuario_id])).rows[0];
      await c.query(`UPDATE usuarios SET email_verificado_em = coalesce(email_verificado_em, now()) WHERE id = $1`, [u.id]);
      const ativou = await ativarSePuder(c, u);
      await auditar(c, u.id, 'email_verificado', req, { ativou });
      return { ativou, nome: u.nome_completo, aguardando: !ativou && u.status === 'pendente' };
    });
    if (!resultado) return falhar(400, { erro: 'token_invalido', mensagem: 'Link inválido ou expirado.' }, 'Este link expirou ou já foi usado.');

    // conta de funcionário confirmou o e-mail: avisa os administradores para aprovar
    if (resultado.aguardando) {
      const admins = (await db.query(`SELECT id FROM usuarios WHERE tipo = 'Administrador' AND status = 'ativo' AND excluido_em IS NULL`)).rows;
      for (const a of admins) {
        await enviarPush({ usuarioId: a.id, tipo: 'admin_nova_conta', titulo: 'Conta aguardando aprovação',
          corpo: `${resultado.nome} confirmou o e-mail e aguarda aprovação.`, tag: 'admin_nova_conta' }).catch(() => {});
      }
    }

    const mensagem = resultado.ativou
      ? 'E-mail confirmado. Sua conta está ativa.'
      : 'E-mail confirmado. Sua conta aguarda a aprovação de um administrador.';
    if (!doFormulario) return res.json({ mensagem, ativa: resultado.ativou });
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'");
    res.type('html').send(paginaResultado(true, 'E-mail confirmado', mensagem));
  });

  // ── LOGIN ──
  r.post('/login', limiteLogin, async (req, res) => {
    const { dados, erro } = validar(esquemas.login, req.body);
    if (erro) return res.status(400).json(erro);

    const credenciaisInvalidas = () => res.status(401).json({ erro: 'credenciais_invalidas', mensagem: 'E-mail ou senha incorretos.' });

    const achado = (await db.query(
      `SELECT ${COLUNAS_PERFIL}, senha_hash FROM usuarios WHERE email = $1 AND excluido_em IS NULL`, [dados.email])).rows[0];

    if (!achado?.senha_hash) {
      await gastarTempoDeVerificacao(dados.senha);
      await db.transacao(c => auditar(c, null, 'login_falha', req, { motivo: 'usuario_inexistente' }));
      return credenciaisInvalidas();
    }
    if (!(await verificarSenha(achado.senha_hash, dados.senha))) {
      await db.transacao(c => auditar(c, achado.id, 'login_falha', req, { motivo: 'senha' }));
      return credenciaisInvalidas();
    }

    // Senha certa: agora sim dizemos por que a conta não entra
    if (!achado.email_verificado_em) {
      return res.status(403).json({ erro: 'email_nao_verificado', mensagem: 'Confirme seu e-mail antes de entrar. Veja a caixa de entrada.' });
    }
    if (achado.status === 'pendente') {
      return res.status(403).json({ erro: 'aguardando_aprovacao', mensagem: 'Sua conta aguarda a aprovação de um administrador.' });
    }
    if (achado.status !== 'ativo') {
      return res.status(403).json({ erro: 'conta_suspensa', mensagem: 'Esta conta está suspensa.' });
    }

    // só responde depois do COMMIT
    const refresh = await db.transacao(async (c) => {
      const token = await abrirSessao(c, achado.id, req);
      await c.query(`UPDATE usuarios SET ultimo_acesso = now() WHERE id = $1`, [achado.id]);
      await auditar(c, achado.id, 'login', req, { cliente: dados.cliente });
      return token;
    });
    return responderSessao(res, achado, refresh, dados.cliente);
  });

  // ── RENOVAR SESSÃO (troca o refresh token a cada uso) ──
  r.post('/refresh', async (req, res) => {
    const { dados, erro } = validar(esquemas.refresh, req.body);
    if (erro) return res.status(400).json(erro);
    const { token, doCookie } = refreshDaRequisicao(req, dados);
    const nao = () => res.status(401).json({ erro: 'sessao_invalida', mensagem: 'Faça login novamente.' });
    if (!token) return nao();

    const cliente = doCookie ? 'web' : dados.cliente;
    const saida = await db.transacao(async (c) => {
      const s = (await c.query(
        `SELECT id, usuario_id, expira_em, revogada_em FROM sessoes WHERE token_hash = $1 FOR UPDATE`, [hashToken(token)])).rows[0];
      if (!s) return { falha: true };
      if (s.revogada_em) {
        // token já usado sendo apresentado de novo: provável roubo → derruba todas as sessões
        await revogarTodas(c, s.usuario_id);
        await auditar(c, s.usuario_id, 'refresh_reutilizado', req);
        return { falha: true, reuso: true };
      }
      if (new Date(s.expira_em) <= new Date()) return { falha: true };
      const u = (await c.query(`SELECT ${COLUNAS_PERFIL} FROM usuarios WHERE id = $1 AND excluido_em IS NULL`, [s.usuario_id])).rows[0];
      if (!u || u.status !== 'ativo') return { falha: true };
      await c.query(`UPDATE sessoes SET revogada_em = now() WHERE id = $1`, [s.id]);
      const novo = await abrirSessao(c, u.id, req);
      return { usuario: u, refresh: novo };
    });

    // A transação já foi confirmada (COMMIT) antes de responder
    if (saida.falha) {
      if (doCookie) res.clearCookie(COOKIE, opcoesCookie());
      return nao();
    }
    return responderSessao(res, saida.usuario, saida.refresh, cliente);
  });

  // ── SAIR ──
  r.post('/logout', async (req, res) => {
    const { dados } = validar(esquemas.refresh, req.body);
    const { token } = refreshDaRequisicao(req, dados ?? {});
    if (token) {
      await db.query(`UPDATE sessoes SET revogada_em = now() WHERE token_hash = $1 AND revogada_em IS NULL`, [hashToken(token)]);
    }
    res.clearCookie(COOKIE, opcoesCookie());
    res.status(204).end();
  });

  // ── ESQUECI A SENHA (resposta idêntica exista ou não o e-mail) ──
  r.post('/esqueci-senha', async (req, res) => {
    const { dados, erro } = validar(esquemas.esqueci, req.body);
    if (erro) return res.status(400).json(erro);
    const generica = { mensagem: 'Se este e-mail tiver conta, enviamos um link para criar uma nova senha.' };

    const token = novoToken();
    const usuario = await db.transacao(async (c) => {
      const u = (await c.query(
        `SELECT id, email, nome_completo FROM usuarios WHERE email = $1 AND excluido_em IS NULL AND status <> 'excluido'`, [dados.email])).rows[0];
      if (!u) return null;
      await c.query(`UPDATE tokens_verificacao SET usado_em = now()
                     WHERE usuario_id = $1 AND finalidade = 'redefinir_senha' AND usado_em IS NULL`, [u.id]);
      await c.query(
        `INSERT INTO tokens_verificacao (usuario_id, finalidade, token_hash, expira_em)
         VALUES ($1, 'redefinir_senha', $2, now() + make_interval(hours => $3))`,
        [u.id, hashToken(token), HORAS_REDEFINIR_SENHA]);
      await auditar(c, u.id, 'esqueci_senha', req);
      return u;
    });
    if (usuario) {
      await enviarEmail({
        para: usuario.email,
        assunto: 'Criar nova senha no Simbio',
        texto: `Olá, ${usuario.nome_completo.split(' ')[0]}!\n\nPara criar uma nova senha, abra o link (vale ${HORAS_REDEFINIR_SENHA} hora):\n${cfg.URL_PUBLICA}/auth/redefinir-senha?token=${token}\n\nSe não foi você, ignore esta mensagem: sua senha continua a mesma.`,
      }).catch(e => console.error('Falha ao enviar e-mail de redefinição:', e.message));
    }
    res.status(202).json(generica);
  });

  // ── REENVIAR CONFIRMAÇÃO (perdeu o e-mail ou o link venceu) ──
  // Mesma resposta exista ou não a conta; só reenvia para quem ainda não confirmou.
  r.post('/reenviar-confirmacao', async (req, res) => {
    const { dados, erro } = validar(esquemas.esqueci, req.body);
    if (erro) return res.status(400).json(erro);
    const token = novoToken();
    const usuario = await db.transacao(async (c) => {
      const u = (await c.query(
        `SELECT id, email, nome_completo FROM usuarios
          WHERE email = $1 AND excluido_em IS NULL AND email_verificado_em IS NULL AND status = 'pendente'`, [dados.email])).rows[0];
      if (!u) return null;
      await c.query(`UPDATE tokens_verificacao SET usado_em = now()
                     WHERE usuario_id = $1 AND finalidade = 'verificar_email' AND usado_em IS NULL`, [u.id]);
      await c.query(
        `INSERT INTO tokens_verificacao (usuario_id, finalidade, token_hash, expira_em)
         VALUES ($1, 'verificar_email', $2, now() + make_interval(hours => $3))`,
        [u.id, hashToken(token), HORAS_VERIFICAR_EMAIL]);
      await auditar(c, u.id, 'reenviar_confirmacao', req);
      return u;
    });
    if (usuario) await enviarLinkConfirmacao(usuario, token).catch(e => console.error('Falha ao reenviar confirmação:', e.message));
    res.status(202).json({ mensagem: 'Se este e-mail tiver cadastro aguardando confirmação, enviamos um novo link.' });
  });

  r.get('/redefinir-senha', (req, res) => {
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    res.type('html').send(paginaRedefinirSenha(String(req.query.token ?? '')));
  });

  r.post('/redefinir-senha', async (req, res) => {
    const doFormulario = !!req.is('application/x-www-form-urlencoded');
    const csp = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'";
    const { dados, erro } = validar(esquemas.redefinir, req.body);
    if (erro) {
      if (!doFormulario) return res.status(400).json(erro);
      res.set('Content-Security-Policy', csp);
      return res.status(400).type('html').send(paginaRedefinirSenha(String(req.body?.token ?? ''), erro.campos[0]?.mensagem));
    }

    const senha_hash = await hashSenha(dados.senha);
    const ok = await db.transacao(async (c) => {
      const t = (await c.query(
        `SELECT id, usuario_id FROM tokens_verificacao
         WHERE token_hash = $1 AND finalidade = 'redefinir_senha' AND usado_em IS NULL AND expira_em > now()
         FOR UPDATE`, [hashToken(dados.token)])).rows[0];
      if (!t) return false;
      await c.query(`UPDATE tokens_verificacao SET usado_em = now() WHERE id = $1`, [t.id]);
      await c.query(`UPDATE usuarios SET senha_hash = $2, email_verificado_em = coalesce(email_verificado_em, now()) WHERE id = $1`, [t.usuario_id, senha_hash]);
      const u = (await c.query(`SELECT ${COLUNAS_PERFIL} FROM usuarios WHERE id = $1`, [t.usuario_id])).rows[0];
      await ativarSePuder(c, u);
      await revogarTodas(c, t.usuario_id);               // senha mudou: todas as sessões caem
      await auditar(c, t.usuario_id, 'senha_redefinida', req);
      return true;
    });
    if (!ok) {
      if (!doFormulario) return res.status(400).json({ erro: 'token_invalido', mensagem: 'Link inválido ou expirado.' });
      res.set('Content-Security-Policy', csp);
      return res.status(400).type('html').send(paginaResultado(false, 'Link inválido', 'Este link expirou ou já foi usado. Peça um novo.'));
    }
    if (!doFormulario) return res.json({ mensagem: 'Senha alterada. Entre com a nova senha.' });
    res.set('Content-Security-Policy', csp);
    res.type('html').send(paginaResultado(true, 'Senha alterada', 'Sua nova senha já está valendo.'));
  });

  return r;
}

// ── Exige login nas rotas protegidas ──
// O papel (tipo) e o status vêm do BANCO a cada requisição, nunca do token:
// suspender ou rebaixar alguém vale na hora.
// `aceitarNaUrl`: só para baixar arquivo (<Image source={{ uri }}> não manda cabeçalho no navegador).
// O token de acesso dura 15 min; a URL não vai para outros sites (Referrer-Policy: no-referrer).
export function exigirLogin({ db, cfg, aceitarNaUrl = false }) {
  return async (req, res, next) => {
    const cabecalho = req.get('authorization') ?? '';
    const daUrl = aceitarNaUrl && typeof req.query.token === 'string' ? req.query.token : null;
    const token = cabecalho.startsWith('Bearer ') ? cabecalho.slice(7) : daUrl;
    const id = token ? await usuarioDoAcesso(cfg, token) : null;
    if (!id) return res.status(401).json({ erro: 'nao_autenticado', mensagem: 'Faça login.' });
    const u = (await db.query(
      `SELECT ${COLUNAS_PERFIL}, (ultimo_acesso IS NULL OR ultimo_acesso < now() - interval '1 hour') AS acesso_antigo
         FROM usuarios WHERE id = $1 AND excluido_em IS NULL`, [id])).rows[0];
    if (!u) return res.status(401).json({ erro: 'nao_autenticado', mensagem: 'Faça login.' });
    if (u.status !== 'ativo') return res.status(403).json({ erro: 'conta_inativa', mensagem: 'Conta inativa.' });
    // "último acesso" alimenta o decaimento por inatividade; grava no máximo 1x por hora
    if (u.acesso_antigo) await db.query(`UPDATE usuarios SET ultimo_acesso = now() WHERE id = $1`, [id]);
    req.usuario = u;
    next();
  };
}

export function criarRotasEu({ db, cfg }) {
  const r = Router();
  const login = exigirLogin({ db, cfg });

  r.get('/eu', login, (req, res) => res.json({ usuario: perfil(req.usuario) }));

  r.post('/eu/alterar-senha', login, async (req, res) => {
    const { dados, erro } = validar(esquemas.alterar, req.body);
    if (erro) return res.status(400).json(erro);
    const atual = (await db.query(`SELECT senha_hash FROM usuarios WHERE id = $1`, [req.usuario.id])).rows[0];
    if (!atual?.senha_hash || !(await verificarSenha(atual.senha_hash, dados.senhaAtual))) {
      await db.transacao(c => auditar(c, req.usuario.id, 'alterar_senha_falha', req));
      return res.status(403).json({ erro: 'senha_atual_incorreta', mensagem: 'Senha atual incorreta.' });
    }
    const novoHash = await hashSenha(dados.senhaNova);
    await db.transacao(async (c) => {
      await c.query(`UPDATE usuarios SET senha_hash = $2 WHERE id = $1`, [req.usuario.id, novoHash]);
      await revogarTodasDoUsuario(c, req.usuario.id);
      await auditar(c, req.usuario.id, 'senha_alterada', req);
    });
    res.json({ mensagem: 'Senha alterada. Entre novamente em todos os aparelhos.' });
  });

  return r;
}

const revogarTodasDoUsuario = (c, usuarioId) =>
  c.query(`UPDATE sessoes SET revogada_em = now() WHERE usuario_id = $1 AND revogada_em IS NULL`, [usuarioId]);
