import { requisitar } from './cliente';
import type { Usuario } from './auth';

// Perfil, matérias, preferências, XP, loja e ranking.
// Substitui: doc(db,'users',uid) / updateDoc(users) / coleção 'ranking' / lógica de XP do app.

export const qs = (o: Record<string, string | number | boolean | null | undefined>) => {
  const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return p.length ? `?${p.join('&')}` : '';
};

export type Ancora = 'cabeca' | 'olhos' | 'pescoco' | 'moldura';
export type Equipados = Partial<Record<Ancora, string>>;

export interface Nivel {
  animal: 'coruja' | 'raposa' | 'gaviao' | 'leopardo' | 'tubarao';
  subfase: 'filhote' | 'jovem' | 'adulto' | 'veterano';
  nomeAnimal: string; nomeSubfase: string; iconeAnimal: string; iconeSubfase: string; conceitoRank: string;
}
// novo nível alcançado (para o modal de "subiu de nível")
export type LevelUp = Pick<Nivel, 'nomeAnimal' | 'iconeAnimal' | 'nomeSubfase' | 'iconeSubfase' | 'conceitoRank'>;

export interface PessoaResumo { id: string; nome: string; fotoId: string | null }

// Perfil de OUTRA pessoa. Se `restrito`, só os campos básicos vêm preenchidos (visibilidade).
export interface PerfilPublico extends PessoaResumo {
  tipo: Usuario['tipo'];
  nivel: Nivel;
  equipados: Equipados;
  restrito: boolean;
  papel?: 'aprender' | 'ensinar';
  bio?: string | null; serie?: string | null; curso?: string | null; sala?: string | null;
  xp?: number;
  avaliacaoMedia?: number | null;
  ajudas?: number;
  online?: boolean;
  ensina?: string[]; aprende?: string[];
  medalhas?: { id: string; nome: string; icone: string }[];
}

export interface EdicaoPerfil {
  nome?: string; bio?: string | null; papel?: 'aprender' | 'ensinar';
  serie?: string | null; curso?: string | null; sala?: string | null;
  visibilidade?: Usuario['visibilidade'];
  mostrarStatusOnline?: boolean;
  visivelMatch?: boolean;          // aparecer no "descobrir" do Match
}

export interface Preferencias {
  geral: boolean; avisos: boolean; eventos: boolean; match: boolean;
  mensagens: boolean; diario: boolean; serieFiltro: string | null;
}

// ── perfil ──
export const listarMaterias = () =>
  requisitar<{ materias: { nome: string; area: string }[] }>('GET', '/materias').then(r => r.materias);
// Busca pelo nome (mínimo 2 letras, até 20 pessoas)
export const buscarPessoas = (busca: string) =>
  requisitar<{ itens: PessoaResumo[] }>('GET', `/usuarios${qs({ busca })}`).then(r => r.itens);
export const verPerfil = (id: string) =>
  requisitar<{ usuario: PerfilPublico }>('GET', `/usuarios/${id}`).then(r => r.usuario);
export const editarPerfil = (dados: EdicaoPerfil) =>
  requisitar<{ usuario: PerfilPublico }>('PATCH', '/eu', { corpo: dados }).then(r => r.usuario);
export const definirMaterias = (ensina: string[], aprende: string[]) =>
  requisitar<{ ensina: string[]; aprende: string[] }>('PUT', '/eu/materias', { corpo: { ensina, aprende } });
export const lerPreferencias = () =>
  requisitar<{ preferencias: Preferencias }>('GET', '/eu/preferencias').then(r => r.preferencias);
export const salvarPreferencias = (p: Partial<Preferencias>) =>
  requisitar<{ preferencias: Preferencias }>('PATCH', '/eu/preferencias', { corpo: p }).then(r => r.preferencias);

// "online": se o tempo real (tempoReal.ts) estiver conectado, não precisa chamar.
export const avisarOnline = () => requisitar<void>('POST', '/eu/presenca');
export const avisarOffline = () => requisitar<void>('DELETE', '/eu/presenca');

// ── XP e Sementes (o servidor calcula tudo; o app só mostra) ──
export interface ResultadoCheckin { ganhou: boolean; streak: number; xp: number; moedas: number; levelUp: LevelUp | null }
export const fazerCheckin = () => requisitar<ResultadoCheckin>('POST', '/eu/checkin');

export interface MeuXp {
  xp: number; moedas: number; streakDias: number; nivel: Nivel; checkinFeitoHoje: boolean;
  historico: { origem: string; xp: number; moedas: number; criado_em: string }[];
}
export const meuXp = () => requisitar<MeuXp>('GET', '/eu/xp');

// ── loja ──
export interface ItemLoja {
  id: string; nome: string; categoria: string; ancora: Ancora; preco: number; cor: string | null;
  prestigio: boolean; animalMinimo: Nivel['animal'] | null; possui: boolean; equipado: boolean; bloqueado: boolean;
}
export const loja = () => requisitar<{ moedas: number; itens: ItemLoja[] }>('GET', '/loja');
// erros: 402 sem_saldo · 409 ja_possui · 403 bloqueado
export const comprarItem = (id: string) =>
  requisitar<{ comprado: true; moedas: number }>('POST', `/loja/${encodeURIComponent(id)}/comprar`);
export const equipar = (ancora: Ancora, cosmeticoId: string | null) =>
  requisitar<{ equipados: Equipados }>('PUT', '/eu/equipados', { corpo: { ancora, cosmeticoId } }).then(r => r.equipados);

// ── ranking ──
export interface LinhaRanking extends PessoaResumo {
  posicao: number; xp: number; serie: string | null; sala: string | null; nivel: Nivel; equipados: Equipados;
}
export const ranking = (op: { pagina?: number; tamanho?: number; serie?: string; papel?: 'aprender' | 'ensinar' } = {}) =>
  requisitar<{ pagina: number; total: number; minhaPosicao: number | null; itens: LinhaRanking[] }>('GET', `/ranking${qs(op)}`);
