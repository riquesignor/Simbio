import AsyncStorage from '@react-native-async-storage/async-storage';
import { removerTokenFcm } from './pushNotificationsService';
import { sair as sairDaApi } from '../api/auth';
import { tempoReal } from '../api/tempoReal';

// Logout completo: tira o aparelho das notificações (senão continuaria recebendo
// push da conta que saiu), desliga o tempo real e encerra a sessão no servidor.
export const sairDaConta = async (uid?: string | null) => {
  if (uid) await removerTokenFcm(uid);
  await AsyncStorage.removeItem('uid');
  tempoReal.desconectar();
  await sairDaApi();
};
