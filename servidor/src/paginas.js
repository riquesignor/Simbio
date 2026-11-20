import { esc } from './seguranca.js';

// Páginas mínimas abertas pelos links dos e-mails (celular ou computador).
// O link só MOSTRA a página; a ação acontece ao apertar o botão (POST). Assim,
// programas de antivírus/e-mail que "abrem" links sozinhos não gastam o token.

const estilo = `
  body{font-family:system-ui,sans-serif;background:#FAF9F5;color:#1A1A1A;margin:0;display:flex;
       min-height:100vh;align-items:center;justify-content:center;padding:16px}
  main{background:#fff;border:1px solid #ECE9DE;border-radius:20px;padding:28px;max-width:380px;width:100%}
  h1{font-size:20px;margin:0 0 8px;color:#1F3D2B} p{color:#555;line-height:1.5}
  label{display:block;font-size:13px;font-weight:600;margin:14px 0 6px}
  input{width:100%;box-sizing:border-box;padding:12px;border:1px solid #E3E0D6;border-radius:12px;font-size:15px}
  button{width:100%;margin-top:18px;padding:13px;border:0;border-radius:12px;background:#1F3D2B;
         color:#fff;font-size:15px;font-weight:700;cursor:pointer}
  .erro{color:#D64545}.ok{color:#1F3D2B}`;

const moldura = (titulo, corpo) => `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(titulo)} · Simbio</title><style>${estilo}</style></head>
<body><main>${corpo}</main></body></html>`;

export const paginaConfirmarEmail = (token) => moldura('Confirmar e-mail', `
  <h1>Confirmar e-mail</h1>
  <p>Falta só um passo para ativar sua conta no Simbio.</p>
  <form method="post" action="/auth/verificar-email">
    <input type="hidden" name="token" value="${esc(token)}">
    <button type="submit">Confirmar meu e-mail</button>
  </form>`);

export const paginaRedefinirSenha = (token, erro) => moldura('Nova senha', `
  <h1>Criar nova senha</h1>
  ${erro ? `<p class="erro">${esc(erro)}</p>` : '<p>Escolha uma senha com pelo menos 8 caracteres.</p>'}
  <form method="post" action="/auth/redefinir-senha">
    <input type="hidden" name="token" value="${esc(token)}">
    <label for="senha">Nova senha</label>
    <input id="senha" name="senha" type="password" minlength="8" maxlength="128" autocomplete="new-password" required>
    <button type="submit">Salvar nova senha</button>
  </form>`);

export const paginaResultado = (ok, titulo, texto) => moldura(titulo, `
  <h1 class="${ok ? 'ok' : 'erro'}">${esc(titulo)}</h1>
  <p>${esc(texto)}</p>
  <p>Já pode voltar para o aplicativo.</p>`);
