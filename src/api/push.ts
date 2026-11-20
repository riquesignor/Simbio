import { Platform } from 'react-native';
import { requisitar } from './cliente';

// Depois do login, registre o token FCM do aparelho; ao sair, remova.
// Substitui o campo `fcmToken` do Firestore. O token em si continua vindo de
// pushNotificationsService (expo-notifications / @react-native-firebase/messaging).

const plataforma = (): 'android' | 'ios' | 'web' =>
  Platform.OS === 'ios' ? 'ios' : Platform.OS === 'web' ? 'web' : 'android';

export const registrarDispositivo = (token: string) =>
  requisitar<void>('PUT', '/eu/dispositivo', { corpo: { token, plataforma: plataforma() } });

export const removerDispositivo = (token: string) =>
  requisitar<void>('DELETE', '/eu/dispositivo', { corpo: { token } });
