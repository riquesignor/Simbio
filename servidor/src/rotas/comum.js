import { z } from 'zod';

// Peças repetidas em todas as rotas.

// Erro com status HTTP. Lance de dentro de uma rota: o tratador do app.js responde.
export class ErroHttp extends Error {
  constructor(status, codigo, mensagem) {
    super(mensagem ?? codigo);
    this.status = status;
    this.codigo = codigo;
  }
}
export const naoEncontrado = (mensagem = 'Não encontrado.') => new ErroHttp(404, 'nao_encontrado', mensagem);
export const proibido = (mensagem = 'Você não tem permissão para isso.') => new ErroHttp(403, 'proibido', mensagem);
export const invalido = (codigo, mensagem) => new ErroHttp(400, codigo, mensagem);
export const conflito = (codigo, mensagem) => new ErroHttp(409, codigo, mensagem);

// Valida com Zod e devolve os dados limpos (campos fora do esquema são descartados).
export function validar(esquema, dados) {
  const r = esquema.safeParse(dados ?? {});
  if (r.success) return r.data;
  const e = new ErroHttp(400, 'dados_invalidos', r.error.issues[0]?.message ?? 'Dados inválidos.');
  e.campos = r.error.issues.map(i => ({ campo: i.path.join('.') || 'corpo', mensagem: i.message }));
  throw e;
}

// Só deixa passar quem tem um destes tipos (vem do BANCO, via exigirLogin)
export const exigirTipo = (...tipos) => (req, _res, next) =>
  next(tipos.includes(req.usuario?.tipo) ? undefined : proibido());

export const ehStaff = (u) => u?.tipo === 'Administrador' || u?.tipo === 'Gremista';

// ── tipos reaproveitados nos esquemas ──
export const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'Identificador inválido.');
export const texto = (min, max, msg) => z.string().trim().min(min, msg ?? `Mínimo de ${min} caracteres.`).max(max, `Máximo de ${max} caracteres.`);
export const limite = (padrao = 30, max = 100) => z.coerce.number().int().min(1).max(max).default(padrao);

// Parâmetro de rota que precisa ser UUID: se não for, 404 (não vaza nada)
export function idDaRota(req, nome = 'id') {
  const r = uuid.safeParse(req.params[nome]);
  if (!r.success) throw naoEncontrado();
  return r.data;
}

// Data "hoje" no Brasil, igual para web e celular, calculada no banco
export const HOJE_SQL = `(now() AT TIME ZONE 'America/Sao_Paulo')::date`;
