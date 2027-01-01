// Starts the server that `npm run lakon` compiled from lakon/examples. Plain JavaScript: it is Node code,
// and the app's TypeScript settings have no Node types.
const { execFileSync, spawn } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { request } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');

/**
 * `folder` is the built server under lakon/. Under `users`, `people` are added first as `[email, role, name]`,
 * the server runs with --dev, and `code(email)` reads what it printed in place of sending mail.
 */
module.exports.startServer = async ({ folder = '.server', people = [] } = {}) => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'lakon-app-server-'));
  const main = path.join(__dirname, '../../lakon', folder, 'main.ts');
  const env = { ...process.env, PORT: '0', DB: path.join(scratch, 'app.db'), LAKON_SECRET: 'test-secret-test-secret-test-secret!' };
  delete env.LAKON_EMAIL_WEBHOOK_URL;
  delete env.LAKON_EMAIL_WEBHOOK_KEY;
  for (const [email, role, name] of people) execFileSync('node', [main, '--add-user', email, role, '--field', `name=${name}`], { env, stdio: 'pipe' });
  const server = spawn('node', [main, ...(people.length ? ['--dev'] : [])], { env });
  let printed = '';
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => (printed += String(chunk)));
  const base = await new Promise((resolve, reject) => {
    let output = '';
    const read = (chunk) => {
      output += String(chunk);
      const url = /Listening on (http:\/\/\S+)/.exec(output)?.[1];
      if (url) resolve(url);
    };
    server.stdout.on('data', read);
    server.stderr.on('data', read);
    server.on('exit', () => reject(new Error(output)));
  });

  // A real request with Node, in place of the fetch of a device.
  const call = (url, init = {}) =>
    new Promise((resolve, reject) => {
      const body = init.body;
      const sent = request(
        url.replace('http://localhost:4010', base),
        // Without sign-in's header a --dev server would take the caller from x-user, so none is added.
        { method: init.method ?? 'GET', headers: init.headers ?? {} },
        (response) => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => (text += chunk));
          response.on('end', () =>
            resolve({
              ok: response.statusCode < 300,
              status: response.statusCode,
              headers: { get: (name) => response.headers[name.toLowerCase()] ?? null },
              text: async () => text,
            }),
          );
        },
      );
      sent.on('error', reject);
      sent.end(body);
    });

  return {
    fetch: call,
    code: (email) => [...printed.matchAll(/Sign-in code for (\S+): (\d{8})/g)].findLast((found) => found[1] === email)?.[2],
    stop: () => {
      server.kill();
      rmSync(scratch, { recursive: true, force: true });
    },
  };
};
