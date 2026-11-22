import { requisitar, renovarSessao } from './cliente';
import { sessao } from './sessao';
import { CLIENTE } from './config';

// Funções prontas de conta e sessão. Substituem, uma a uma, o que hoje vem do Firebase Auth:
//   createUserWithEmailAndPassword → cadastrar        signInWithEmailAndPassword → entrar
//   signOut                        → sair             onAuthStateChanged         → restaurarSessao
//   sendPasswordResetEmail         → esqueciSenha     updatePassword             → alterarSenha

export interface Usuario {
  id: string;
  email: string;
  nome: string;
  ra: string | null;
  serie: string | null;
  curso: string | null;
  sala: string | null;
  tipo: 'Aluno' | 'Gremista' | 'Administrador';
  papel: 'aprender' | 'ensinar';
  status: 'pendente' | 'ativo' | 'suspenso' | 'excluido';
  bio: string | null;
  xp: number;
  moedas: number;
  streakDias: number;
  visibilidade: 'Público' | 'Apenas Contatos' | 'Privado';
  emailVerificado: boolean;
  fotoId: string | null;          // para exibir: urlArquivo(fotoId)
  visivelMatch: boolean;          // aparece no "descobrir" do Match
  mostrarStatusOnline: boolean;
}

interface RespostaSessao { accessToken: string; refreshToken?: string; usuario: Usuario }

export interface DadosCadastro {
  nome: string;
  email: string;
  senha: string;
  ra?: string;
  serie?: string;
  curso?: string;
  sala?: string;
  papel?: 'aprender' | 'ensinar';
  aceiteTermos: true;
}

export const cadastrar = (dados: DadosCadastro) =>
  requisitar<{ mensagem: string }>('POST', '/auth/cadastro', { corpo: dados, semLogin: true });

export async function entrar(email: string, senha: string): Promise<Usuario> {
  const r = await requisitar<RespostaSessao>('POST', '/auth/login', {
    corpo: { email, senha, cliente: CLIENTE }, semLogin: true,
  });
  sessao.definirAcesso(r.accessToken);
  if (r.refreshToken) await sessao.guardarRefresh(r.refreshToken);
  sessao.definirUsuario(r.usuario.id);
  return r.usuario;
}

export async function sair(): Promise<void> {
  try {
    const refreshToken = await sessao.refresh();
    await requisitar('POST', '/auth/logout', {
      corpo: CLIENTE === 'mobile' ? { refreshToken } : {}, semLogin: true,
      cabecalhos: CLIENTE === 'web' ? { 'X-Simbio-Web': '1' } : undefined,
    });
  } catch { /* sem internet: sai do aparelho mesmo assim */ }
  await sessao.limpar();
}

// Chame ao abrir o app (no lugar do onAuthStateChanged). Devolve o usuário se ainda há sessão.
export async function restaurarSessao(): Promise<Usuario | null> {
  if (CLIENTE === 'mobile' && !(await sessao.refresh())) return null;
  if (!(await renovarSessao())) return null;
  try { return await eu(); } catch { return null; }
}

export const eu = () => requisitar<{ usuario: Usuario }>('GET', '/eu').then(r => { sessao.definirUsuario(r.usuario.id); return r.usuario; });

// Perdeu o link de confirmação (ou não chegou): manda outro. Resposta igual exista ou não a conta.
export const reenviarConfirmacao = (email: string) =>
  requisitar<{ mensagem: string }>('POST', '/auth/reenviar-confirmacao', { corpo: { email }, semLogin: true });

export const esqueciSenha = (email: string) =>
  requisitar<{ mensagem: string }>('POST', '/auth/esqueci-senha', { corpo: { email }, semLogin: true });

export const alterarSenha = (senhaAtual: string, senhaNova: string) =>
  requisitar<{ mensagem: string }>('POST', '/eu/alterar-senha', { corpo: { senhaAtual, senhaNova } });
