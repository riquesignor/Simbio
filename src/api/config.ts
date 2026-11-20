import { Platform } from 'react-native';

// Endereço da API. Defina EXPO_PUBLIC_API_URL no .env (veja .env.example).
//   - emulador Android:  http://10.0.2.2:3000   (o "localhost" do emulador é ele mesmo)
//   - simulador iOS / web: http://localhost:3000
//   - celular real na mesma rede: http://<IP do seu computador>:3000
// Produção: sempre https.
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3000').replace(/\/$/, '');

// No navegador o refresh token vai num cookie que o JavaScript não lê.
// No celular ele é guardado no cofre do aparelho (expo-secure-store).
export const CLIENTE: 'web' | 'mobile' = Platform.OS === 'web' ? 'web' : 'mobile';

// Chave da migração. Desligada (padrão): o app continua todo no Firebase, como antes.
// Ligada (EXPO_PUBLIC_USAR_API=true): login, cadastro, sessão e push do aparelho vão pela API.
// Ligue quando as telas já estiverem trocadas (README: "Migração das telas").
export const USAR_API = process.env.EXPO_PUBLIC_USAR_API === 'true';
