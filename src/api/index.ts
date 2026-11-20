// Tudo que o app usa para falar com a API do Simbio (no lugar do Firebase):
//   import { entrar, listarConversas, tempoReal } from '../api';
// Mapa "Firestore → função" no README da raiz.
export * from './auth';
export * from './arquivos';
export * from './push';
export * from './perfil';
export * from './conteudo';
export * from './elos';
export * from './conversas';
export * from './admin';
export { tempoReal } from './tempoReal';
export type { EventoTempoReal } from './tempoReal';
export { requisitar, ErroApi } from './cliente';
export type { CampoInvalido } from './cliente';
export { API_URL, USAR_API } from './config';
