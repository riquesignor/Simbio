// Lembretes diários: avisa 3 dias antes, 1 dia antes e no dia, para
//   - eventos da agenda da escola (provas, feriados, avisos, eventos) da série da pessoa
//   - lembretes pessoais
// É o que o cron da Vercel fazia. Agora uma rota chama isto (veja tarefas.js) e um
// agendamento do GitHub Actions bate nessa rota todo dia.

const ANTECEDENCIAS = [3, 1, 0];
const quando = (dias) => (dias === 0 ? 'É hoje' : dias === 1 ? 'É amanhã' : `Faltam ${dias} dias`);

// "Hoje" é sempre o dia no Brasil, não o do servidor (que costuma estar em UTC)
const HOJE = `(now() AT TIME ZONE 'America/Sao_Paulo')::date`;

export async function executarLembretes({ db, enviarPush, antecedencias = ANTECEDENCIAS }) {
  // 1) busca tudo numa transação "do sistema" (o RLS dos lembretes pessoais exige isso)
  const { eventos, pessoais } = await db.transacao(async (c) => ({
    eventos: (await c.query(
      `SELECT e.id, e.titulo, u.id AS usuario_id, (e.data - ${HOJE}) AS dias
         FROM eventos_admin e
         JOIN usuarios u ON u.status = 'ativo' AND u.excluido_em IS NULL
          AND (cardinality(e.series) = 0 OR (u.serie || 'º') = ANY (e.series))
        WHERE (e.data - ${HOJE}) = ANY ($1::int[])`, [antecedencias])).rows,
    pessoais: (await c.query(
      `SELECT l.id, l.titulo, l.usuario_id, (l.data - ${HOJE}) AS dias
         FROM lembretes l
         JOIN usuarios u ON u.id = l.usuario_id AND u.status = 'ativo' AND u.excluido_em IS NULL
        WHERE (l.data - ${HOJE}) = ANY ($1::int[])`, [antecedencias])).rows,
  }), { sistema: true });

  // 2) só depois de fechar a transação, envia (um erro de push não derruba os outros)
  let enviados = 0, falhas = 0;
  const mandar = async (item, tipo, idChave, idDado) => {
    try {
      const r = await enviarPush({
        usuarioId: item.usuario_id, tipo, titulo: item.titulo, corpo: quando(item.dias),
        // a mesma tag por item: o aviso de amanhã SUBSTITUI o de 3 dias atrás no celular
        dados: { [idDado]: item.id }, tag: `${idChave}_${item.id}`,
      });
      enviados += r.enviados ?? 0;
    } catch (e) {
      falhas++;
      console.error(`Falha ao avisar ${item.usuario_id}:`, e.message);
    }
  };
  for (const e of eventos) await mandar(e, 'evento_admin', 'agenda', 'eventoId');
  for (const l of pessoais) await mandar(l, 'lembrete', 'lembrete', 'lembreteId');

  return { eventos: eventos.length, lembretes: pessoais.length, enviados, falhas };
}
