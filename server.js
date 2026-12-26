import { createApp } from './server/app.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('PORT must be an integer between 1 and 65535.');
  process.exit(1);
}

const server = createApp();
server.requestTimeout = 15000;
server.headersTimeout = 10000;
server.on('error', (error) => {
  console.error(`Could not start Weather Now: ${error.message}`);
  process.exitCode = 1;
});
server.listen(port, host, () => console.log(`Weather Now is running at http://${host}:${port}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10000).unref();
  });
}