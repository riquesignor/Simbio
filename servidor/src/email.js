import nodemailer from 'nodemailer';

// Devolve uma função enviar({ para, assunto, texto }).
//  - "console": só escreve no terminal (desenvolvimento). Os links aparecem lá.
//  - "smtp":    envia de verdade (ex.: Brevo, plano gratuito).
// "Simbio <a@b.com>" → { name: 'Simbio', email: 'a@b.com' }
export function separarRemetente(de) {
  const m = String(de ?? '').match(/^\s*(.*?)\s*<\s*([^>]+?)\s*>\s*$/);
  return m ? { name: m[1] || undefined, email: m[2] } : { email: String(de ?? '').trim() };
}

export function criarEnviadorDeEmail(cfg, { fetch: buscar = globalThis.fetch } = {}) {
  //  - "brevo": API HTTPS do Brevo (porta 443). Funciona onde a porta SMTP é bloqueada (Render grátis).
  if (cfg.EMAIL_MODO === 'brevo') {
    const remetente = separarRemetente(cfg.EMAIL_DE);
    return async ({ para, assunto, texto }) => {
      const r = await buscar('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': cfg.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sender: remetente, to: [{ email: para }], subject: assunto, textContent: texto }),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) {
        const corpo = (await r.text().catch(() => '')).slice(0, 300);
        throw new Error(`Brevo respondeu ${r.status}: ${corpo}`);
      }
    };
  }
  if (cfg.EMAIL_MODO === 'smtp') {
    const transporte = nodemailer.createTransport({
      host: cfg.SMTP_HOST,
      port: cfg.SMTP_PORT,
      secure: cfg.SMTP_PORT === 465,
      auth: { user: cfg.SMTP_USUARIO, pass: cfg.SMTP_SENHA },
    });
    return async ({ para, assunto, texto }) => {
      await transporte.sendMail({ from: cfg.EMAIL_DE, to: para, subject: assunto, text: texto });
    };
  }
  return async ({ para, assunto, texto }) => {
    console.log(`\n[e-mail de desenvolvimento]\n  para: ${para}\n  assunto: ${assunto}\n${texto.split('\n').map(l => '  ' + l).join('\n')}\n`);
  };
}
