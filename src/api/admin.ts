import { requisitar } from './cliente';
import { qs } from './perfil';
import type { Usuario } from './auth';

// Painel do administrador e "Minha conta" (LGPD).

export interface UsuarioAdmin {
  id: string; nome: string; email: string; ra: string | null; tipo: Usuario['tipo']; status: Usuario['status'];
  serie: string | null; curso: string | null; sala: string | null; emailVerificado: boolean; criadoEm: string;
}
export interface Denuncia {
  id: string; motivo: string; mensagem: string | null /* cópia guardada na hora da denúncia */;
  status: 'pendente' | 'procedente' | 'descartada'; criadoEm: string; analisadaEm: string | null;
  denunciante: string; autor: { id: string; nome: string } | null;
}

export const adminListarUsuarios = (f: { busca?: string; status?: Usuario['status']; pagina?: number; tamanho?: number } = {}) =>
  requisitar<{ itens: UsuarioAdmin[] }>('GET', `/admin/usuarios${qs(f)}`).then(r => r.itens);

// Aprovar funcionário (e-mail @anchieta.br, sem RA): mande status 'ativo' E tipo 'Gremista' ou 'Administrador'
// (sem tipo → erro 'precisa_tipo'). Suspender derruba as sessões da pessoa na hora.
export const adminAlterarUsuario = (id: string, d: { status?: 'ativo' | 'suspenso'; tipo?: Usuario['tipo'] }) =>
  requisitar<{ usuario: { id: string; status: Usuario['status']; tipo: Usuario['tipo'] } }>('PATCH', `/admin/usuarios/${id}`, { corpo: d })
    .then(r => r.usuario);

export const adminDenuncias = (status: Denuncia['status'] = 'pendente') =>
  requisitar<{ itens: Denuncia[] }>('GET', `/admin/denuncias?status=${status}`).then(r => r.itens);
export const adminAnalisarDenuncia = (id: string, status: 'procedente' | 'descartada') =>
  requisitar<void>('PATCH', `/admin/denuncias/${id}`, { corpo: { status } });

export const adminNumeros = () => requisitar<{
  ativos: number; aguardando_aprovacao: number; suspensos: number; denuncias_pendentes: number; elos_ativos: number; resumos: number;
}>('GET', '/admin/numeros');

// ── minha conta ──
export const exportarMeusDados = () => requisitar<Record<string, unknown>>('GET', '/eu/dados');

// Pede a senha de novo. Anonimiza a conta, apaga fotos/arquivos e encerra todas as sessões.
// Depois de chamar, faça o mesmo que no "sair" (limpe a tela e volte para o login).
export const excluirMinhaConta = (senha: string) => requisitar<void>('DELETE', '/eu', { corpo: { senha } });
