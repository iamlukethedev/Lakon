// Runs a sign-in with the built-in webhook and reports whether the server's own thread made the HTTPS call.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { readFileSync } from 'node:fs';

const https = createRequire(import.meta.url)('node:https') as typeof import('node:https');
let onServerThread = 0;
const real = https.request;
https.request = ((...args: Parameters<typeof real>) => {
  onServerThread++;
  return real(...args);
}) as typeof real;
syncBuiltinESMExports();

const [dir, db, secret] = process.argv.slice(2) as [string, string, string];
const received: string[] = [];
const mail = https.createServer({ key: readFileSync(`${dir}/k.pem`), cert: readFileSync(`${dir}/c.pem`) }, (request, response) => {
  let text = '';
  request.on('data', (chunk) => (text += chunk));
  request.on('end', () => {
    received.push(text);
    response.end('ok');
  });
});
await new Promise<void>((done) => mail.listen(0, '127.0.0.1', done));
process.env.LAKON_EMAIL_WEBHOOK_URL = `https://127.0.0.1:${(mail.address() as import('node:net').AddressInfo).port}/`;
process.env.LAKON_EMAIL_WEBHOOK_KEY = 'k';

const { createApp } = await import('../index.ts');
const { config, people } = await import('../example/signin.ts');
const app = createApp({ ...config, db, auth: { secret }, pollMs: 0, sendDelayMs: 0, log: () => {} });
app.data((d) => d.add(people, { name: 'N', email: 'a@x.co', role: 'admin' }));
const { url } = await app.listen(0);
for (const email of ['a@x.co', 'nobody@x.co']) {
  await fetch(`${url}/_api/_signin`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
  await app.tick();
}
await app.close();
mail.closeAllConnections();
mail.close();
process.send!({ onServerThread, received });
process.disconnect!();
