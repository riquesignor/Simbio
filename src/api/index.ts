// Tudo que o app usa para falar com a API do Simbio (substitui o Firebase aos poucos):
//   import { entrar, eu, enviarArquivo } from '../api';
export * from './auth';
export * from './arquivos';
export * from './push';
export { requisitar, ErroApi } from './cliente';
export type { CampoInvalido } from './cliente';
export { API_URL } from './config';
