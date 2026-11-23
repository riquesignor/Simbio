// Ponto de entrada para hospedagem com Passenger (cPanel → "Setup Node.js App").
// O Passenger carrega o app com require(); o servidor é ESM ("type": "module"),
// então este arquivo só importa o src/index.js, que liga a API normalmente.
import('./src/index.js').catch((e) => {
  console.error('Falha ao iniciar a API:', e);
  process.exit(1);
});
