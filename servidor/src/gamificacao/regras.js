// Regras de pontuação e níveis. MESMOS números do app (src/utils/gamification.ts),
// agora decididos só no servidor: o app nunca diz quanto XP ganhou.

export const REGRAS = {
  CHECKIN: { xp: 10, moedas: 10 },
  // Finalizar elo: aluno ganha se a dúvida foi resolvida (limite de 3 elos por dia)
  ELO_ALUNO: { xp: 30, moedas: 10, maxPorDia: 3 },
  // Professor ganha conforme a nota recebida (0 a 5 estrelas)
  ELO_PROFESSOR: {
    5: { xp: 60, moedas: 25 },
    4: { xp: 45, moedas: 18 },
    3: { xp: 25, moedas: 10 },
    2: { xp: 12, moedas: 5 },
    1: { xp: 5, moedas: 2 },
    0: { xp: 0, moedas: 0 },
  },
  // Inatividade: depois de 5 dias sem abrir o app, perde 20 XP por dia (nunca abaixo de 0)
  DECAIMENTO: { diasCarencia: 5, xpPorDia: 20 },
};

// ── Níveis: 5 animais × 4 subfases (idêntico a calcularNivel do app) ──
const ANIMAIS = [
  { id: 'coruja', nome: 'Coruja', icone: '🦉', min: 0, max: 300, conceito: 'Busca pelo saber, observação silenciosa e absorção de conteúdo.' },
  { id: 'raposa', nome: 'Raposa', icone: '🦊', min: 301, max: 1200, conceito: 'Estratégia de estudo, malícia acadêmica.' },
  { id: 'gaviao', nome: 'Gavião', icone: '🦅', min: 1201, max: 3500, conceito: 'Precisão cirúrgica para sanar dúvidas.' },
  { id: 'leopardo', nome: 'Leopardo', icone: '🐆', min: 3501, max: 8000, conceito: 'Agilidade e rapidez mental, foco dinâmico.' },
  { id: 'tubarao', nome: 'Tubarão', icone: '🦈', min: 8001, max: Infinity, conceito: 'Domínio absoluto do ecossistema estudantil.' },
];
const SUBFASES = [
  { id: 'filhote', nome: 'Bronze', icone: '🐣' },
  { id: 'jovem', nome: 'Prata', icone: '🌱' },
  { id: 'adulto', nome: 'Ouro', icone: '⭐' },
  { id: 'veterano', nome: 'Diamante', icone: '👑' },
];

export const ORDEM_ANIMAIS = ANIMAIS.map(a => a.id);

export function calcularNivel(xp) {
  const animal = ANIMAIS.find(a => xp >= a.min && xp <= a.max) ?? ANIMAIS[0];
  const total = animal.max === Infinity ? animal.min + 6000 - 1 : animal.max;
  const porSubfase = Math.floor((total - animal.min + 1) / 4);
  const idx = Math.min(3, Math.max(0, Math.floor((xp - animal.min) / porSubfase)));
  const subfase = SUBFASES[idx];
  return {
    animal: animal.id, subfase: subfase.id,
    nomeAnimal: animal.nome, nomeSubfase: subfase.nome,
    iconeAnimal: animal.icone, iconeSubfase: subfase.icone,
    conceitoRank: animal.conceito,
  };
}

export const atingiuAnimal = (xp, animalMinimo) =>
  ORDEM_ANIMAIS.indexOf(calcularNivel(xp).animal) >= ORDEM_ANIMAIS.indexOf(animalMinimo);

// Monta o resultado de um ganho (com "subiu de nível", se for o caso)
export function resultadoGanho(xpAntes, xpDepois, moedas) {
  const antes = calcularNivel(xpAntes);
  const depois = calcularNivel(xpDepois);
  const subiu = antes.animal !== depois.animal || antes.subfase !== depois.subfase;
  return {
    xp: xpDepois - xpAntes,
    moedas,
    levelUp: subiu && xpDepois > xpAntes
      ? { nomeAnimal: depois.nomeAnimal, iconeAnimal: depois.iconeAnimal, nomeSubfase: depois.nomeSubfase,
          iconeSubfase: depois.iconeSubfase, conceitoRank: depois.conceitoRank }
      : null,
  };
}

// Aplica um ganho/perda pelo banco (registrar_movimento: saldo + histórico na mesma transação)
export async function movimentar(c, usuarioId, origem, xp, moedas, referencia = null, detalhe = null) {
  const antes = (await c.query(`SELECT xp_total FROM usuarios WHERE id = $1`, [usuarioId])).rows[0]?.xp_total ?? 0;
  const r = (await c.query(`SELECT * FROM registrar_movimento($1, $2, $3, $4, $5, $6)`,
    [usuarioId, origem, xp, moedas, referencia, detalhe])).rows[0];
  return { ...resultadoGanho(antes, r.xp_total, moedas), xpTotal: r.xp_total, moedasSaldo: r.moedas_saldo };
}
