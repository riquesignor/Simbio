// Regras de quem recebe push. Chame enviarPush() de qualquer rota ou tarefa.
//
//   await enviarPush({ usuarioId, tipo: 'mensagem', titulo, corpo, dados: {...}, tag, imagem })
//
// Respeita as preferências da pessoa (tabela usuario_preferencias), manda para TODOS os
// aparelhos dela (dispositivos_push) e apaga os tokens que o FCM diz que não existem mais.
//
// NÃO cuida de "silenciar esta conversa": quem chama (a rota do chat) checa
// conversa_membros.silenciada antes de chamar.

// Avisos sobre a própria conta chegam sempre, ignorando as preferências
const OBRIGATORIOS = new Set(['conta_suspensa', 'conta_reativada']);

// Qual interruptor (coluna de usuario_preferencias) libera cada tipo
export const PREFERENCIA_POR_TIPO = {
  mensagem: 'notif_mensagens',
  mensagem_grupo: 'notif_mensagens',
  solicitacao_match: 'notif_match',
  match_aceito: 'notif_match',
  grupo_adicionado: 'notif_match',
  convite_grupo: 'notif_match',
  evento_admin: 'notif_eventos',
  lembrete: 'notif_eventos',
  aviso_admin: 'notif_avisos',
  novo_post: 'notif_avisos',
  checkin: 'notif_diario',
  resumo_curtida: 'notif_geral',
  resumo_comentario: 'notif_geral',
  admin_nova_conta: 'notif_geral',
};

// Só estes códigos significam "este aparelho não existe mais". Outros erros
// (rede, mensagem malformada) NÃO apagam o token, senão a pessoa ficaria sem push.
const TOKEN_MORTO = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

export const permitePush = (prefs, tipo) => {
  if (OBRIGATORIOS.has(tipo)) return true;
  if (!prefs) return true;                       // sem linha de preferências = tudo ligado
  if (prefs.notif_geral === false) return false;
  const coluna = PREFERENCIA_POR_TIPO[tipo];
  return !(coluna && prefs[coluna] === false);
};

export function criarEnviadorPush({ db, mensageiro }) {
  return async function enviarPush({ usuarioId, tipo, titulo, corpo, dados = {}, tag, imagem }) {
    if (!usuarioId || !tipo || !titulo || !corpo) throw new Error('enviarPush: faltam campos obrigatórios');

    const prefs = (await db.query(
      `SELECT notif_geral, notif_avisos, notif_eventos, notif_match, notif_mensagens, notif_diario
       FROM usuario_preferencias WHERE usuario_id = $1`, [usuarioId])).rows[0];
    if (!permitePush(prefs, tipo)) return { enviados: 0, motivo: 'preferencias' };

    const tokens = (await db.query(`SELECT token FROM dispositivos_push WHERE usuario_id = $1`, [usuarioId]))
      .rows.map(r => r.token);
    if (!tokens.length) return { enviados: 0, motivo: 'sem_aparelho' };

    const resultados = await mensageiro.enviar(tokens, {
      titulo: String(titulo).slice(0, 120),
      corpo: String(corpo).slice(0, 240),
      dados: { ...dados, tipo }, tag, imagem,
    });

    const mortos = tokens.filter((_, i) => !resultados[i]?.ok && TOKEN_MORTO.has(resultados[i]?.codigo));
    if (mortos.length) await db.query(`DELETE FROM dispositivos_push WHERE token = ANY($1::text[])`, [mortos]);

    return {
      enviados: resultados.filter(r => r.ok).length,
      falhas: resultados.filter(r => !r.ok).length,
      removidos: mortos.length,
    };
  };
}
