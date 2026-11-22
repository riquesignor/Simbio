import { convidarParaGrupo } from '../api';

// Convites para grupo de estudo — agora pelo servidor, que confere vaga,
// banimento, se a pessoa já é membro e se quem convida é admin, e avisa por push.
// (Responder ao convite: NotificacaoProvider → responderConvite da API.)

export class ConviteIndisponivel extends Error {}

export const enviarConviteGrupo = async (
  grupo: { id: string },
  _de: { uid: string; nome: string },
  alvoUid: string,
): Promise<void> => {
  const r = await convidarParaGrupo(grupo.id, [alvoUid]);
  if (r.convitesEnviados === 0 && !r.adicionados) {
    throw new ConviteIndisponivel('Já está no grupo, já foi convidado ou não pode entrar.');
  }
};
