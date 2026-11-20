import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';

// O "mensageiro" é quem de fato entrega o push, pelo FCM (Google). É ele que faz
// a notificação chegar com o app FECHADO. Aqui só se conversa com o FCM; as regras
// (quem recebe, preferências) ficam em enviar.js.
//
// Interface: enviar(tokens, mensagem) → [{ ok, codigo? }] na mesma ordem dos tokens.
//
// Sem as credenciais do Firebase (desenvolvimento), cai no modo "console": só escreve no log.

const CANAL_ANDROID = 'symbius';

// FCM exige que todo valor de `data` seja texto
const comoTexto = (obj = {}) => Object.fromEntries(
  Object.entries(obj).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));

export function criarMensageiro(cfg) {
  const { FIREBASE_PROJECT_ID: projectId, FIREBASE_CLIENT_EMAIL: clientEmail, FIREBASE_PRIVATE_KEY: chave } = cfg;
  if (!(projectId && clientEmail && chave)) {
    return {
      nome: 'console',
      async enviar(tokens, m) {
        console.log(`[push de desenvolvimento] para ${tokens.length} aparelho(s): "${m.titulo}" — ${m.corpo}`);
        return tokens.map(() => ({ ok: true }));
      },
    };
  }

  const app = getApps()[0] ?? initializeApp({
    // a chave vem de variável de ambiente com "\n" escrito como texto
    credential: cert({ projectId, clientEmail, privateKey: chave.replace(/\\n/g, '\n') }),
  });
  const messaging = getMessaging(app);

  return {
    nome: 'fcm',
    async enviar(tokens, m) {
      const tag = m.tag?.slice(0, 64);       // mesma tag = a notificação nova SUBSTITUI a anterior
      const resposta = await messaging.sendEach(tokens.map(token => ({
        token,
        notification: { title: m.titulo, body: m.corpo, ...(m.imagem ? { imageUrl: m.imagem } : {}) },
        data: comoTexto(m.dados),
        android: {
          priority: 'high',
          notification: { channelId: CANAL_ANDROID, color: '#1F3D2B', ...(tag ? { tag } : {}) },
        },
        apns: {
          ...(tag ? { headers: { 'apns-collapse-id': tag } } : {}),
          payload: { aps: { sound: 'default', ...(m.imagem ? { 'mutable-content': 1 } : {}), ...(tag ? { 'thread-id': tag } : {}) } },
        },
      })));
      return resposta.responses.map(r => ({ ok: r.success, codigo: r.error?.code }));
    },
  };
}
