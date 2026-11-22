import * as SecureStore from 'expo-secure-store';
import { CLIENTE } from './config';

// Onde ficam os tokens da sessão:
//   - token de acesso (15 min): só na memória, some ao fechar o app
//   - refresh token (30 dias): no cofre do aparelho (celular) ou em cookie HttpOnly (web)
const CHAVE_REFRESH = 'simbio_refresh_token';

let acesso: string | null = null;
let usuarioId: string | null = null;   // quem está logado (para telas que não recebem o uid por parâmetro)

export const sessao = {
  acesso: () => acesso,
  definirAcesso: (token: string | null) => { acesso = token; },
  usuario: () => usuarioId,
  definirUsuario: (id: string | null) => { usuarioId = id; },

  // Na web o cookie é enviado sozinho pelo navegador: aqui não há nada para guardar
  async refresh(): Promise<string | null> {
    if (CLIENTE === 'web') return null;
    return SecureStore.getItemAsync(CHAVE_REFRESH);
  },
  async guardarRefresh(token: string): Promise<void> {
    if (CLIENTE === 'web') return;
    await SecureStore.setItemAsync(CHAVE_REFRESH, token);
  },

  async limpar(): Promise<void> {
    acesso = null;
    usuarioId = null;
    if (CLIENTE !== 'web') await SecureStore.deleteItemAsync(CHAVE_REFRESH);
  },
};
