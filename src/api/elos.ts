import { requisitar } from './cliente';
import { type Nivel, type LevelUp, type PessoaResumo } from './perfil';

// Match / Elos. Substitui: 'match_requests', 'matches', a lógica de XP do finalizar e o
// cálculo de "quem posso chamar" que o app fazia lendo a coleção de usuários inteira.

export interface Sugestao extends PessoaResumo { serie: string | null; bio: string | null; ensina: string[]; nivel: Nivel }
export interface Solicitacao { id: string; materia: string | null; criadaEm: string; pessoa: PessoaResumo }
export interface Elo {
  id: string; conversaId: string | null; materia: string | null; criadoEm: string; finalizadoEm: string | null;
  souAluno: boolean;          // só o aluno (quem pediu) finaliza e avalia
  avaliado: boolean;
  outro: PessoaResumo;
}

// Quem ensina o que eu quero aprender (já tira: eu, quem tem elo comigo, pedido pendente e
// quem me recusou nos últimos 15 dias)
export const descobrir = (materias: string[] = []) =>
  requisitar<{ itens: Sugestao[] }>('GET', `/elos/descobrir${materias.length ? `?materias=${encodeURIComponent(materias.join(','))}` : ''}`)
    .then(r => r.itens);

export const listarSolicitacoes = () =>
  requisitar<{ recebidas: Solicitacao[]; enviadas: Solicitacao[] }>('GET', '/elos/solicitacoes');

// Se a outra pessoa já tinha me chamado, vira elo na hora (vem `elo` em vez de `solicitacaoId`).
// erros: 409 ja_pendente · 409 ja_tem_elo
export const pedirElo = (paraId: string, materia?: string) =>
  requisitar<{ solicitacaoId?: string; elo?: { eloId: string; conversaId: string } }>('POST', '/elos/solicitacoes', { corpo: { paraId, materia } });

export const responderSolicitacao = (id: string, aceitar: boolean) =>
  requisitar<{ aceito: boolean; elo?: { eloId: string; conversaId: string } }>('POST', `/elos/solicitacoes/${id}/responder`, { corpo: { aceitar } });

export const listarElos = () => requisitar<{ itens: Elo[] }>('GET', '/elos').then(r => r.itens);

// Regra das estrelas: entendeu → 4 ou 5 · não entendeu → 0 a 3 (o servidor recusa fora disso)
export interface ResultadoFinalizar {
  aluno: { xp: number; moedas: number; levelUp: LevelUp | null; motivo?: 'limite_diario' | 'nao_resolvido' };
  professorRecebeu: { xp: number; moedas: number };
}
export const finalizarElo = (id: string, entendeu: boolean, estrelas: number, comentario?: string) =>
  requisitar<ResultadoFinalizar>('POST', `/elos/${id}/finalizar`, { corpo: { entendeu, estrelas, comentario } });
