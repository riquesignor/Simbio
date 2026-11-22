import { denunciarMensagem as denunciarApi, ErroApi } from '../api';

// ══════════════════════════════════════════════════════════════════════
// Denúncia de mensagem (conversa individual ou grupo). O servidor guarda uma
// cópia do conteúdo (a prova não some se a mensagem for apagada), aceita uma
// denúncia por pessoa e mensagem, e o administrador analisa no painel.
// ══════════════════════════════════════════════════════════════════════

export type StatusDenuncia = 'pendente' | 'procedente' | 'descartada';

export const MOTIVOS_DENUNCIA = [
  'Ofensa ou assédio',
  'Conteúdo impróprio',
  'Spam',
  'Cola ou fraude em atividade',
  'Outro',
] as const;

export const denunciarMensagem = async (params: {
  mensagemId: string;
  conversaId?: string;
  denuncianteUid?: string;
  autorUid?: string;
  tipoConversa?: 'individual' | 'grupo';
  motivo: string;
}): Promise<'registrada' | 'ja_denunciada'> => {
  try {
    await denunciarApi(Number(params.mensagemId), params.motivo as (typeof MOTIVOS_DENUNCIA)[number]);
    return 'registrada';
  } catch (e) {
    if (e instanceof ErroApi && e.status === 409) return 'ja_denunciada';
    throw e;
  }
};
