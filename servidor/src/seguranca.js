import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

// ── Senhas: Argon2id (nunca se guarda a senha em si) ──
export const hashSenha = (senha) => hash(senha);

export async function verificarSenha(hashGuardado, senha) {
  try { return await verify(hashGuardado, senha); } catch { return false; }
}

// Quando o e-mail não existe, gastamos o mesmo tempo de uma verificação real,
// pra ninguém descobrir quem tem conta medindo a demora da resposta.
let hashFalso;
export async function gastarTempoDeVerificacao(senha) {
  hashFalso ??= await hash('hash-falso-para-igualar-tempo');
  await verificarSenha(hashFalso, senha);
}

// ── Tokens de uso único (sessão, confirmar e-mail, redefinir senha) ──
// O token vai pro usuário; no banco fica só o hash.
export const novoToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token) => createHash('sha256').update(token).digest('hex');

// ── Token de acesso (JWT curto, 15 min) ──
export const VALIDADE_ACESSO_SEG = 15 * 60;
const chave = (cfg) => new TextEncoder().encode(cfg.JWT_SECRET);

export const assinarAcesso = (cfg, usuarioId) =>
  new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(usuarioId)
    .setIssuer('simbio')
    .setAudience('simbio-app')
    .setIssuedAt()
    .setExpirationTime(`${VALIDADE_ACESSO_SEG}s`)
    .sign(chave(cfg));

export async function usuarioDoAcesso(cfg, token) {
  try {
    const { payload } = await jwtVerify(token, chave(cfg), {
      issuer: 'simbio', audience: 'simbio-app', algorithms: ['HS256'],
    });
    return typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}

// Escapa texto antes de pôr em HTML (páginas de confirmação)
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, ch =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
