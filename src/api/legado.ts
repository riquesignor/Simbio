import type { Usuario } from './auth';
import type { PerfilPublico } from './perfil';
import type { Post } from './conteudo';
import { urlArquivo } from './arquivos';

// Converte o que a API devolve para os nomes de campo que as telas já usavam no Firestore
// (nome_completo, xp_total, foto...). Assim a troca mexe só em ONDE o dado vem, não no visual.
// Quando uma tela for reescrita de vez, ela pode usar os tipos da API direto.

const turmaDe = (serie?: string | null, curso?: string | null, sala?: string | null) =>
  serie ? [serie, curso, sala].filter(Boolean).join(' - ') : 'N/A';     // '1 - Regular - A'

export function usuarioLegado(u: Partial<Usuario & PerfilPublico> & { id: string }): any {
  return {
    uid: u.id,
    id: u.id,
    nome_completo: u.nome,
    email_escolar: u.email,
    ra: u.ra ?? 'N/A',
    tipo: u.tipo,
    status: u.status === 'ativo' ? 1 : u.status === 'suspenso' ? 2 : u.status ? 0 : 1,
    turma: turmaDe(u.serie, u.curso, u.sala),
    serie: u.serie, curso: u.curso, sala: u.sala,
    bio: u.bio ?? '',
    papel_comunidade: u.papel,
    foto: urlArquivo(u.fotoId),
    fotoId: u.fotoId ?? null,
    xp_total: u.xp ?? 0,
    moedas_saldo: u.moedas ?? 0,
    streak_dias: u.streakDias ?? 0,
    visibilidade: u.visibilidade,
    posso_ensinar: u.ensina ?? [],
    quer_aprender: u.aprende ?? [],
    medalhas: (u.medalhas ?? []).map(m => ({ id: m.id, label: m.nome, imagem_url: m.icone?.startsWith('http') ? m.icone : null, icone: m.icone })),
    cosmeticos_equipados: u.equipados ?? {},
    online: u.online ?? false,
    statusOnline: u.mostrarStatusOnline ?? true,
    visivel_match: u.visivelMatch ?? true,
    avaliacao_media: u.avaliacaoMedia ?? null,
    avaliacao_contagem: u.ajudas ?? 0,
    ajudas: u.ajudas ?? 0,
    restrito: u.restrito ?? false,
  };
}

export function postLegado(p: Post): any {
  return {
    id: p.id,
    categoria: p.categoria,
    titulo: p.titulo,
    subtitulo: p.subtitulo,
    conteudo: p.corpo,
    tags: p.tags,
    capa: urlArquivo(p.capaId),
    capaId: p.capaId,
    anexos: p.anexos,
    oculto: p.oculto,
    autor: p.autor,
    data_publicacao: p.publicadoEm,       // ISO: new Date() entende
    visualizacoes: p.visualizacoes,
    lido: p.lido,
  };
}
