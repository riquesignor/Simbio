import nodemailer from 'nodemailer';

// Devolve uma função enviar({ para, assunto, texto }).
//  - "console": só escreve no terminal (desenvolvimento). Os links aparecem lá.
//  - "smtp":    envia de verdade (ex.: Brevo, plano gratuito).
export function criarEnviadorDeEmail(cfg) {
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
