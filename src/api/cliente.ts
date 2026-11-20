import { API_URL, CLIENTE } from './config';
import { sessao } from './sessao';

// Cliente HTTP único do app. Toda tela fala com a API por aqui (ou pelas funções de auth.ts):
//   - coloca o token de acesso em cada pedido
//   - se vier 401 (token de 15 min venceu), renova a sessão UMA vez e repete o pedido
//   - converte qualquer falha em ErroApi, com mensagem pronta para mostrar ao usuário

export interface CampoInvalido { campo: string; mensagem: string }

export class ErroApi extends Error {
  constructor(
    public status: number,       // 0 = sem conexão
    public codigo: string,       // ex.: 'credenciais_invalidas', 'email_nao_verificado'
    mensagem: string,
    public campos?: CampoInvalido[],
  ) {
    super(mensagem);
    this.name = 'ErroApi';
  }
}

// Vários pedidos que levam 401 ao mesmo tempo compartilham UMA renovação
// (o refresh token é de uso único: duas renovações seguidas derrubariam a sessão).
let renovando: Promise<boolean> | null = null;

async function renovar(): Promise<boolean> {
  renovando ??= (async () => {
    try {
      const refreshToken = await sessao.refresh();
      if (CLIENTE === 'mobile' && !refreshToken) return false;
      const r = await fetch(`${API_URL}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(CLIENTE === 'web' ? { 'X-Simbio-Web': '1' } : {}) },
        credentials: CLIENTE === 'web' ? 'include' : 'omit',
        body: JSON.stringify(CLIENTE === 'mobile' ? { refreshToken, cliente: 'mobile' } : { cliente: 'web' }),
      });
      if (!r.ok) { await sessao.limpar(); return false; }   // sessão expirou ou foi derrubada
      const j = await r.json();
      sessao.definirAcesso(j.accessToken);
      if (j.refreshToken) await sessao.guardarRefresh(j.refreshToken);
      return true;
    } catch {
      return false;                                         // sem internet: mantém a sessão guardada
    } finally {
      renovando = null;
    }
  })();
  return renovando;
}

export interface OpcoesRequisicao {
  corpo?: unknown;                 // vira JSON
  bytes?: Blob | ArrayBuffer;      // para upload de arquivo (substitui o corpo JSON)
  semLogin?: boolean;              // rotas públicas (cadastro, login...) não mandam token
  cabecalhos?: Record<string, string>;
}

export async function requisitar<T = unknown>(metodo: string, caminho: string, op: OpcoesRequisicao = {}): Promise<T> {
  const enviar = () => {
    const cabecalhos: Record<string, string> = { ...op.cabecalhos };
    const token = sessao.acesso();
    if (!op.semLogin && token) cabecalhos.Authorization = `Bearer ${token}`;
    let body: BodyInit | undefined;
    if (op.bytes !== undefined) body = op.bytes as BodyInit;
    else if (op.corpo !== undefined) { cabecalhos['Content-Type'] = 'application/json'; body = JSON.stringify(op.corpo); }
    return fetch(`${API_URL}${caminho}`, {
      method: metodo, headers: cabecalhos, body,
      credentials: CLIENTE === 'web' ? 'include' : 'omit',
    });
  };

  let resposta: Response;
  try {
    resposta = await enviar();
    if (resposta.status === 401 && !op.semLogin && await renovar()) resposta = await enviar();
  } catch {
    throw new ErroApi(0, 'sem_conexao', 'Sem conexão com o servidor. Verifique sua internet.');
  }

  if (resposta.status === 204) return undefined as T;
  const texto = await resposta.text();
  let json: any = null;
  try { json = texto ? JSON.parse(texto) : null; } catch { /* resposta que não é JSON */ }

  if (!resposta.ok) {
    throw new ErroApi(
      resposta.status,
      json?.erro ?? 'erro',
      json?.mensagem ?? json?.campos?.[0]?.mensagem ?? 'Algo deu errado. Tente novamente.',
      json?.campos,
    );
  }
  return json as T;
}

// Atalho para o sair/renovar da sessão (usados por auth.ts)
export { renovar as renovarSessao };
