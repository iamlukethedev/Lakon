// What `lakon dev` puts in front of the server: which requests go to Expo, what a phone's requests keep,
// and the address in `app.json` that goes with a website.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { baseAddress, forward, webFront } from '../src/project.ts';
import { lakon } from './server-support.ts';

const temp = mkdtempSync(join(tmpdir(), 'lakon-front-'));
const servers: Server[] = [];
after(() => {
  for (const server of servers) server.close();
  rmSync(temp, { recursive: true, force: true });
});

/** Answers with its own name and the headers it was sent. */
async function stub(name: string): Promise<number> {
  const server = createServer((incoming, reply) => reply.end(JSON.stringify({ name, headers: incoming.headers })));
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
}

function ask(port: number, path: string, method = 'GET', headers: Record<string, string> = {}): Promise<{ name: string; headers: Record<string, string> }> {
  return new Promise((done, fail) => {
    const outgoing = request({ host: '127.0.0.1', port, path, method, headers, agent: false }, (reply) => {
      let text = '';
      reply.on('data', (chunk) => (text += chunk));
      reply.on('end', () => (text.startsWith('{') ? done(JSON.parse(text)) : fail(new Error(`${method} ${path}: ${reply.statusCode} ${text}`))));
    });
    outgoing.on('error', fail);
    outgoing.end();
  });
}

test('beside a website, only what Expo itself asks for goes to Expo', async () => {
  const [api, expo] = [await stub('server'), await stub('expo')];
  const front = await webFront(0, api, expo, true);
  servers.push(front);
  const port = (front.address() as AddressInfo).port;
  const bundle = '?platform=web&dev=true&transform.baseUrl=%2Fapp';
  const expected: [string, string, string?][] = [
    ['expo', '/app'],
    ['expo', '/app/new-task?x=1'],
    ['expo', `/index.ts.bundle${bundle}`],
    ['expo', `/index.ts.map${bundle}`],
    ['expo', `/src/lakon/generated/Tasks.tsx.bundle${bundle}`],
    ['expo', '/assets/?unstable_path=.%2Fnode_modules%2Fx.png&platform=web&hash=1'],
    ['expo', '/assets/node_modules/x.png?platform=web&hash=1'],
    ['expo', '/_expo/static/x.js'],
    ['expo', '/symbolicate', 'POST'],
    ['server', '/'],
    ['server', '/status'],
    ['server', '/assets'],
    ['server', '/assets/bridges'],
    ['server', '/src/notes'],
    ['server', '/index.html'],
    ['server', '/logs'],
    ['server', '/logs', 'POST'],
    ['server', '/message'],
    ['server', '/symbolicate'],
    ['server', '/apps'],
    ['server', '/maps/city.map'],
    ['server', '/_api/tasks'],
    ['server', '/favicon.ico'],
  ];
  for (const [name, path, method] of expected) assert.equal((await ask(port, path, method)).name, name, `${method ?? 'GET'} ${path}`);
});

test('a stored picture is asked of the server, which the app and a website both are beside', async () => {
  const [api, expo] = [await stub('server'), await stub('expo')];
  for (const site of [false, true]) {
    const front = await webFront(0, api, expo, site);
    servers.push(front);
    const port = (front.address() as AddressInfo).port;
    assert.equal((await ask(port, '/files/_p/abc?e=1&s=2')).name, 'server');
  }
});

test('a phone on the network keeps what a form and a sign-in need, and no more', async () => {
  const api = await stub('server');
  const lan = await forward('127.0.0.1', api, 0);
  servers.push(lan);
  const port = (lan.address() as AddressInfo).port;
  const sent = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin', cookie: 'a=1', 'user-agent': 'Phone', 'x-lakon-client': 'web', 'x-user': '1', 'x-role': 'admin', 'x-forwarded-for': '1.2.3.4', forwarded: 'for=1.2.3.4' };
  const { headers } = await ask(port, '/signup', 'POST', sent);
  for (const name of ['sec-fetch-site', 'cookie', 'user-agent', 'x-lakon-client'] as const) assert.equal(headers[name], sent[name], name);
  // Named as the server knows itself, `host` and its own pages' `origin` still agree.
  assert.deepEqual([headers['host'], headers['origin']], [`127.0.0.1:${api}`, `http://127.0.0.1:${api}`]);
  assert.equal((await ask(port, '/signup', 'POST', { ...sent, origin: 'http://elsewhere.example' })).headers['origin'], 'http://elsewhere.example');
  for (const name of ['x-user', 'x-role', 'x-forwarded-for', 'forwarded']) assert.equal(headers[name], undefined, name);
});

test('`app.json` says the web app is under /app while there is a website', () => {
  const file = join(temp, 'app.json');
  const read = () => JSON.parse(readFileSync(file, 'utf8')) as { expo: { name: string; experiments?: Record<string, unknown> } };
  writeFileSync(file, '{"expo":{"name":"a","experiments":{"typedRoutes":true}}}');
  baseAddress(temp, true);
  assert.deepEqual(read().expo, { name: 'a', experiments: { typedRoutes: true, baseUrl: '/app' } });
  baseAddress(temp, true);
  assert.equal(read().expo.experiments!['baseUrl'], '/app');
  baseAddress(temp, false);
  assert.deepEqual(read().expo, { name: 'a', experiments: { typedRoutes: true } });
  writeFileSync(file, '{"expo":{"name":"a","experiments":{"baseUrl":"/app"}}}');
  baseAddress(temp, false);
  assert.deepEqual(read().expo, { name: 'a' });
  // A project without an app.json, such as a website alone, is left as it is.
  baseAddress(join(temp, 'none'), true);
});

const cli = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [join(lakon, 'src/cli.ts'), ...args], { cwd, encoding: 'utf8' });

test('`lakon add site` puts a website beside an app, and says when `linking.ts` is from before websites', () => {
  assert.equal(cli(temp, 'new', 'both').status, 0);
  const root = join(temp, 'both');
  const linking = join(root, 'src/lakon/linking.ts');
  const current = readFileSync(linking, 'utf8');
  writeFileSync(linking, '// as an app made before websites had it\nexport const linking = {};\n');
  const added = cli(root, 'add', 'site');
  assert.equal(added.status, 0, added.stdout + added.stderr);
  assert.equal(readFileSync(linking, 'utf8'), current);
  assert.match(readFileSync(`${linking}.old`, 'utf8'), /before websites/);
  assert.match(added.stdout, /linking\.ts\.old/);
  assert.ok(existsSync(join(root, 'SITE.md')) && existsSync(join(root, 'server/site.ts')));
  assert.match(readFileSync(join(root, 'app.json'), 'utf8'), /"baseUrl": "\/app"/);
  assert.match(readFileSync(join(root, 'lakon/site.lakon'), 'utf8'), /^site "Both"/);
  assert.equal(cli(root, 'check').status, 0);
  assert.match(cli(root, 'add', 'site').stderr, /already has a website/);

  // Without `add site`, a build says how to refresh the file rather than leave the app lost under /app.
  writeFileSync(linking, 'export const linking = {};\n');
  const built = cli(root, 'build');
  assert.equal(built.status, 0, built.stdout + built.stderr);
  assert.match(built.stdout, /src\/lakon\/linking\.ts is from before websites[\s\S]*cp /);
  assert.equal(readFileSync(linking, 'utf8'), 'export const linking = {};\n');
});

test('`lakon add` says how to get an app beside a website', () => {
  assert.equal(cli(temp, 'new', 'alone', '--site').status, 0);
  const asked = cli(join(temp, 'alone'), 'add', 'app');
  assert.equal(asked.status, 1);
  assert.match(asked.stderr, /lakon new[\s\S]*cp -R/);

});
