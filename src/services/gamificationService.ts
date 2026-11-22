import { fazerCheckin, comprarItem, equipar, ErroApi } from '../api';
import type { AncoraCosmetico } from '../constants/cosmeticos';

// ══════════════════════════════════════════════════════════════════════
// Gamificação: quem calcula e grava XP, Sementes, sequência, decaimento e
// compras agora é o SERVIDOR (o app só mostra o resultado). Aqui ficam os
// tipos e as funções com os nomes antigos, apontando para a API.
// ══════════════════════════════════════════════════════════════════════

// "Dia" do check-in no horário de Brasília (UTC-3), igual ao servidor.
const FUSO_ESCOLA_MS = 3 * 60 * 60 * 1000;
export const diaEscolar = (deslocamentoDias = 0): string =>
  new Date(Date.now() - FUSO_ESCOLA_MS + deslocamentoDias * 86400000).toISOString().slice(0, 10);

export const checkInFeitoHoje = (userData: any): boolean =>
  userData?.ultimo_checkin_dia === diaEscolar();

export interface LevelUpInfo {
  nomeAnimal:   string;
  iconeAnimal:  string;
  nomeSubfase:  string;
  iconeSubfase: string;
  conceitoRank: string;
}

export interface CheckInResult {
  ganhou:   boolean;       // false = já fez hoje
  streak:   number;        // dias consecutivos (incluindo hoje)
  xp:       number;
  moedas:   number;
  levelUp:  LevelUpInfo | null;
  erro?:    boolean;       // true = não gravou (sem rede...)
}

export interface AwardResult {
  sucesso: boolean;
  xp:      number;
  moedas:  number;
  levelUp: LevelUpInfo | null;
}

export const awardDailyCheckIn = async (_meuUid?: string): Promise<CheckInResult> => {
  try {
    const r = await fazerCheckin();
    return { ganhou: r.ganhou, streak: r.streak, xp: r.xp, moedas: r.moedas, levelUp: r.levelUp };
  } catch {
    return { ganhou: false, streak: 0, xp: 0, moedas: 0, levelUp: null, erro: true };
  }
};

// O decaimento por inatividade roda uma vez por dia no servidor (tarefa agendada).
export interface DecaimentoResult { aplicado: boolean; xpPerdido: number; diasInativo: number }
export const aplicarDecaimentoInatividade = async (_meuUid?: string): Promise<DecaimentoResult> =>
  ({ aplicado: false, xpPerdido: 0, diasInativo: 0 });

// Compra: o servidor confere saldo, posse e nível mínimo numa transação só.
export type ResultadoCompra = 'comprado' | 'ja_possui' | 'sem_saldo' | 'bloqueado' | 'erro';

export const comprarCosmetico = async (_meuUid: string, idCosmetico: string): Promise<ResultadoCompra> => {
  try {
    await comprarItem(idCosmetico);
    return 'comprado';
  } catch (e) {
    if (e instanceof ErroApi && ['ja_possui', 'sem_saldo', 'bloqueado'].includes(e.codigo)) return e.codigo as ResultadoCompra;
    console.error('Erro ao comprar cosmético:', e);
    return 'erro';
  }
};

// Equipa (ou remove, com idCosmetico null) o item na âncora dele.
export const equiparCosmetico = async (
  _meuUid: string,
  ancora: AncoraCosmetico,
  idCosmetico: string | null,
  _equipadosAtuais?: any,
): Promise<boolean> => {
  try {
    await equipar(ancora as any, idCosmetico);
    return true;
  } catch (e) {
    console.error('Erro ao equipar cosmético:', e);
    return false;
  }
};
