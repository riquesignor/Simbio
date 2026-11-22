// Driver de arquivos no Supabase Storage (produção).
//
// Mesmos 3 métodos do disco.js: salvar(chave, buffer) · ler(chave) → Buffer | null · apagar(chave).
// O bucket é PRIVADO: ninguém baixa direto do Supabase. Quem decide quem pode ver cada
// arquivo é a API (GET /arquivos/:id, regra PODE_VER), que busca aqui com a chave secreta.
//
// Usa a API REST do Storage com fetch (sem dependência nova):
//   POST   /storage/v1/object/{bucket}/{caminho}   envia
//   GET    /storage/v1/object/{bucket}/{caminho}   baixa (autenticado)
//   DELETE /storage/v1/object/{bucket}/{caminho}   apaga

const CHAVE_VALIDA = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function criarArmazenamentoSupabase({ url, chave, bucket }) {
  if (!url || !chave || !bucket) {
    throw new Error('Para ARMAZENAMENTO_DRIVER=supabase, defina SUPABASE_URL, SUPABASE_CHAVE e SUPABASE_BUCKET.');
  }
  const base = `${url.replace(/\/+$/, '')}/storage/v1/object/${encodeURIComponent(bucket)}`;

  // Chave antiga (JWT "eyJ...") vai também no Authorization; a nova ("sb_secret_...") só no apikey.
  const cabecalhos = (extra = {}) => ({
    apikey: chave,
    ...(chave.startsWith('eyJ') ? { Authorization: `Bearer ${chave}` } : {}),
    ...extra,
  });

  const caminhoDe = (c) => {
    if (!CHAVE_VALIDA.test(c)) throw new Error('Chave de arquivo inválida');
    return `${c.slice(0, 2)}/${c}`;          // subpastas, igual ao disco
  };

  const falha = async (acao, r) => {
    const corpo = (await r.text().catch(() => '')).slice(0, 200);
    return new Error(`Supabase Storage (${acao}) respondeu ${r.status}: ${corpo}`);
  };

  // O Storage responde 400 com statusCode "404" quando o objeto não existe
  const naoExiste = async (r) => {
    if (r.status === 404) return true;
    if (r.status !== 400) return false;
    const t = await r.clone().text().catch(() => '');
    return /not.?found|"404"/i.test(t);
  };

  return {
    nome: 'supabase',
    async salvar(c, buffer) {
      const r = await fetch(`${base}/${caminhoDe(c)}`, {
        method: 'POST',
        headers: cabecalhos({ 'Content-Type': 'application/octet-stream', 'x-upsert': 'false', 'Cache-Control': 'private, max-age=0' }),
        body: buffer,
      });
      if (!r.ok) throw await falha('salvar', r);
    },
    async ler(c) {
      const r = await fetch(`${base}/${caminhoDe(c)}`, { headers: cabecalhos() });
      if (r.ok) return Buffer.from(await r.arrayBuffer());
      if (await naoExiste(r)) return null;
      throw await falha('ler', r);
    },
    async apagar(c) {
      const r = await fetch(`${base}/${caminhoDe(c)}`, { method: 'DELETE', headers: cabecalhos() });
      if (r.ok || await naoExiste(r)) return;
      throw await falha('apagar', r);
    },
  };
}
