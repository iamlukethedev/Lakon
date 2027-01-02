// Uses the package as a stranger would: pack it, install the tarball outside the repository, make a
// project, and run everything in it. Usage: node scripts/smoke.mjs [empty-folder] [--no-export] [--site-only]
// `--site-only` stops after the website, which needs nothing downloaded.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, networkInterfaces, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const exporting = !args.includes('--no-export');
const siteOnly = args.includes('--site-only');
const given = args.find((arg) => !arg.startsWith('--'));
const scratch = given ?? mkdtempSync(join(tmpdir(), 'lakon-smoke-'));
mkdirSync(scratch, { recursive: true });
const win = process.platform === 'win32';
const env = { ...process.env, CI: '1', EXPO_NO_TELEMETRY: '1' };
for (const name of Object.keys(env)) if (/^(LAKON_|EXPO_PUBLIC_|npm_)/.test(name) || ['PORT', 'HOST', 'DB', 'NODE_ENV'].includes(name)) delete env[name];

const times = [];
const children = new Set();
function step(name) {
  times.push([name, Date.now()]);
  console.log(`\n== ${name}`);
}

function sh(command, argv, cwd, { fails = false } = {}) {
  const done = spawnSync(command, argv, { cwd, env, encoding: 'utf8', shell: win, maxBuffer: 64e6 });
  const output = `${done.stdout}${done.stderr}`;
  if (!fails && done.status !== 0) throw new Error(`${command} ${argv.join(' ')} failed (${done.status}):\n${output}`);
  return { status: done.status, stdout: done.stdout, output };
}

/** A running command, with what it has printed. */
function start(command, argv, cwd, more = {}) {
  const child = spawn(command, argv, { cwd, env: { ...env, ...more }, detached: !win });
  const running = { child, output: '' };
  child.stdout.on('data', (chunk) => (running.output += chunk));
  child.stderr.on('data', (chunk) => (running.output += chunk));
  children.add(running);
  return running;
}
async function until(what, find, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((done) => setTimeout(done, 100))) {
    const found = await find();
    if (found) return found;
  }
  throw new Error(`Timed out waiting for ${what}\n${[...children].map((entry) => entry.output).join('\n---\n')}`);
}
async function kill(running) {
  children.delete(running);
  const { child } = running;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once('exit', done));
  if (win) child.kill();
  else process.kill(-child.pid, 'SIGINT');
  await gone;
}

const freePort = () =>
  new Promise((done) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

async function call(url, path, { method = 'GET', body, token, headers = {} } = {}) {
  const reply = await fetch(`${url}${path === '/_health' ? path : `/_api${path}`}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body && JSON.stringify(body),
  });
  const text = await reply.text();
  return { status: reply.status, body: text ? JSON.parse(text) : undefined };
}

async function signIn(url, running, email) {
  const before = running.output.length;
  const { body } = await call(url, '/_signin', { method: 'POST', body: { email } });
  const code = await until('the sign-in code', () => new RegExp(`Sign-in code for ${email}: (\\d{8})`).exec(running.output.slice(before))?.[1]);
  const verified = await call(url, '/_signin/verify', { method: 'POST', body: { challenge: body.challenge, code } });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  return verified.body.token;
}

/** A website: made, checked, built and served with nothing installed beside the package. */
async function website(lakon) {
  step('lakon new --site: check, build, and a built folder that runs with only Node');
  console.log(sh(lakon, ['new', 'my-site', '--site'], scratch).output);
  const project = join(scratch, 'my-site');
  assert.ok(!existsSync(join(project, 'node_modules')));
  sh(lakon, ['check'], project);
  const built = sh(lakon, ['build'], project).output.trim();
  console.log(built);
  assert.match(built, /with LAKON_SITE_URL where it runs/);
  const printed = /start it with `([^`]+)`/.exec(built)?.[1];
  assert.ok(printed, 'no command to start with');
  assert.match(sh(lakon, ['spec', '--site'], project).stdout, /# Lakon sites/);
  step('the command `build` printed, as it stands, with no secret');
  const own = await freePort();
  const asPrinted = win ? undefined : start('/bin/sh', ['-c', `exec ${printed}`], project, { PORT: String(own) });
  if (asPrinted) {
    await until('it to listen', () => asPrinted.output.includes('Listening on'));
    assert.equal((await fetch(`http://127.0.0.1:${own}`)).status, 200);
    await kill(asPrinted);
    // Its forms are anonymous and nothing reads `visitor`, so it made no secret.
    assert.ok(!existsSync(join(project, 'app.db.secret')));
  }
  // Somewhere else, away from the source and from any node_modules.
  const moved = join(scratch, 'moved');
  cpSync(join(project, 'server'), moved, { recursive: true });
  const port = await freePort();
  const production = start(process.execPath, ['--experimental-strip-types', 'main.ts'], moved, { PORT: String(port) });
  await until('it to listen', () => production.output.includes('Listening on'));
  const at = `http://127.0.0.1:${port}`;
  assert.match(await (await fetch(at)).text(), /Make it well/);
  assert.match(await (await fetch(`${at}/guides/sharpen-a-knife`)).text(), /Find the angle/);
  assert.equal((await fetch(`${at}/no-such-page`)).status, 404);
  const signed = await fetch(`${at}/_api/signups`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"email":"a@example.com"}' });
  assert.equal(signed.status, 204);
  await kill(production);

  step('lakon dev on a website: a change to a page or to content is served');
  const dev = start(lakon, ['dev', '--port', String(port)], project);
  await until('the server', () => dev.output.includes('Listening on') && dev.output.includes('The website is at'));
  assert.equal((await fetch(`${at}/sitemap.xml`)).status, 200, 'dev uses the local address');
  const guide = join(project, 'lakon/guides/sharpen-a-knife.md');
  writeFileSync(guide, readFileSync(guide, 'utf8').replace('Find the angle', 'Hold the angle'));
  await until('the new content', async () => (await (await fetch(`${at}/guides/sharpen-a-knife`).catch(() => undefined))?.text())?.includes('Hold the angle'));
  const source = join(project, 'lakon/site.lakon');
  writeFileSync(source, readFileSync(source, 'utf8').replace('"Make it well"', '"Make it better"'));
  await until('the new page', async () => (await (await fetch(at).catch(() => undefined))?.text())?.includes('Make it better'));
  const good = readFileSync(source, 'utf8');
  appendFileSync(source, '\nnonsense\n');
  await until('the error', () => /site\.lakon:\d+:\d+ error/.test(dev.output) && dev.output.includes('keeps running the last version'));
  assert.equal((await fetch(at)).status, 200);
  writeFileSync(source, good.replace('"Make it better"', '"Fixed again"'));
  await until('the fix', async () => (await (await fetch(at).catch(() => undefined))?.text())?.includes('Fixed again'));
  await kill(dev);

  const lan = Object.values(networkInterfaces()).flat().find((entry) => entry.family === 'IPv4' && !entry.internal)?.address;
  if (!lan) return console.log('\nNo network address: a form from a phone not tested.');
  step('dev --lan on a website: a form sent from a phone is taken, and one from another site is not');
  const open = start(lakon, ['dev', '--port', String(port), `--lan=${lan}`], project);
  const away = `http://${lan}:${port}`;
  await until('the server', () => open.output.includes('Listening on') && open.output.includes('The website is at'));
  const sendAt = /name="_send" value="([^"]+)"/.exec(await (await fetch(away)).text())?.[1];
  assert.ok(sendAt, 'no form on the front page');
  const post = (headers) => fetch(`${away}/`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: `_send=${sendAt}&email=phone%40example.com` });
  const taken = await post({ origin: away, 'sec-fetch-site': 'same-origin' });
  assert.equal(taken.status, 303);
  assert.ok(taken.headers.get('location').startsWith('/'), 'sent on to another address');
  assert.equal((await post({ origin: away })).status, 303);
  assert.equal((await post({ origin: 'http://elsewhere.example' })).status, 403);
  await kill(open);
}

async function main() {
  step('npm pack');
  const [packed] = JSON.parse(sh('npm', ['pack', '--json', '--pack-destination', scratch], root).stdout.replace(/^[^[]*/, ''));
  const tarball = join(scratch, packed.filename);
  console.log(`${packed.filename}: ${(packed.size / 1024).toFixed(0)} KB packed, ${(packed.unpackedSize / 1024).toFixed(0)} KB unpacked, ${packed.files.length} files`);
  console.log(packed.files.map((file) => file.path).sort().join('\n'));

  step('no personal details in the tarball');
  const unpacked = join(scratch, 'unpacked');
  mkdirSync(unpacked);
  sh('tar', ['-xzf', tarball, '-C', unpacked], scratch);
  const personal = [homedir(), userInfo().username].filter((entry) => entry.length > 3 && !['root', 'runner'].includes(entry));
  const walk = (folder) => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(folder, entry.name)) : [join(folder, entry.name)]));
  for (const file of walk(unpacked)) for (const word of personal) assert.ok(!readFileSync(file, 'utf8').includes(word), `${file} contains ${word}`);

  step('install the tarball and lakon new');
  const tool = join(scratch, 'tool');
  mkdirSync(tool);
  writeFileSync(join(tool, 'package.json'), '{"private":true}\n');
  sh('npm', ['install', '--no-audit', '--no-fund', ...(siteOnly ? ['--offline'] : []), tarball], tool);
  await website(join(tool, 'node_modules/.bin/lakon'));
  if (siteOnly) {
    console.log(`\nSmoke test of the website passed on Node ${process.version}. Folder: ${scratch}`);
    return;
  }
  const project = join(scratch, 'my-app');
  const newAt = Date.now();
  console.log(sh(join(tool, 'node_modules/.bin/lakon'), ['new', 'my-app'], scratch).output);

  step('npm install in the new project');
  const generated = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'));
  assert.equal(generated.devDependencies[packed.name], packed.version);
  assert.ok(packed.files.some(file => file.path === 'dist/THIRD-PARTY.md'));
  // Test the exact archive before the version is available on npm.
  sh('npm', ['install', '--no-audit', '--no-fund', '-D', tarball], project);
  const { overrides } = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'));
  assert.equal(overrides['@expo/fingerprint'].minimatch, '11.0.33');
  assert.equal(overrides['react-native-svg']['css-select'], '7.0.0');
  sh('npm', ['ls', 'css-select', 'css-what', 'domutils', 'minimatch'], project);
  const lakon = join(project, 'node_modules/.bin/lakon');

  step('the new project type-checks before anything has started Expo');
  sh(join(project, 'node_modules/.bin/lakon'), ['build'], project);
  sh('npm', ['run', 'typecheck'], project);

  step('use the starter without an account');
  const openPort = await freePort();
  const starter = start(lakon, ['dev', '--port', String(openPort)], project, { DB: join(scratch, 'starter.db') });
  await until('the starter', () => starter.output.includes('Listening on'));
  assert.doesNotMatch(starter.output, /add-user|codes print here/);
  const base = `http://localhost:${openPort}`;
  const first = await call(base, '/tasks', { method: 'POST', body: { title: 'Shared' } });
  assert.equal(first.status, 200);
  assert.equal((await call(base, `/tasks/${first.body.id}/done`, { method: 'POST' })).body.done, true);
  assert.equal((await call(base, '/tasks')).body[0].title, 'Shared');
  await kill(starter);

  step('opt into private tasks, add the first person and sign in');
  const appFile = join(project, 'lakon/app.lakon');
  writeFileSync(appFile, readFileSync(appFile, 'utf8').trimEnd() + `
  users people: Person

type Person
  id: Id
  email: Email
  role: admin | member

table people: Person
`);
  const source = join(project, 'lakon/tasks.lakon');
  writeFileSync(source, readFileSync(source, 'utf8').replaceAll('allow anyone', 'allow signedIn'));
  const port = await freePort();
  sh(lakon, ['add-user', 'you@example.com', 'admin'], project);
  const dev = start(lakon, ['dev', '--port', String(port)], project);
  const url = `http://localhost:${port}`;
  await until('the server', () => dev.output.includes('Listening on') && dev.output.includes('Watching'));
  const token = await signIn(url, dev, 'you@example.com');
  console.log(`From \`lakon new\` to a signed-in request: ${((Date.now() - newAt) / 1000).toFixed(1)} s`);
  assert.equal((await call(url, '/tasks')).status, 401);
  const added = await call(url, '/tasks', { method: 'POST', token, body: { title: 'Try Lakon' } });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.equal((await call(url, `/tasks/${added.body.id}/done`, { method: 'POST', token })).body.done, true);
  assert.deepEqual((await call(url, '/tasks', { token })).body.map((task) => task.title), ['Try Lakon']);
  console.log('Signed in with the printed code; created, finished and listed a task.');

  step('dev: an error keeps the server, a change restarts it and keeps the sign-in');
  const original = readFileSync(source, 'utf8');
  appendFileSync(source, '\nnonsense\n');
  await until('the error', () => dev.output.includes('keeps running the last version'));
  assert.equal((await call(url, '/tasks', { token })).status, 200);
  writeFileSync(source, `${original}\napi GET /count\n  allow signedIn\n  return count(tasks)\n`);
  await until('the new route', async () => (await call(url, '/count', { token }).catch(() => ({}))).body === 1);
  writeFileSync(source, original);
  await until('the route to go', async () => (await call(url, '/count', { token }).catch(() => ({}))).status === 404);
  await kill(dev);
  await until('the port to close', async () => !(await fetch(url).catch(() => undefined)));

  const lan = Object.values(networkInterfaces()).flat().find((entry) => entry.family === 'IPv4' && !entry.internal)?.address;
  if (lan) {
    step('dev --lan: reachable from the network, where the dev headers are not believed');
    const open = start(lakon, ['dev', '--port', String(port), `--lan=${lan}`], project);
    const away = `http://${lan}:${port}`;
    await until('the server', () => open.output.includes('Listening on') && open.output.includes('Watching'));
    assert.equal((await call(away, '/tasks', { headers: { 'x-user': 'a', 'x-role': 'admin' } })).status, 401);
    const second = await signIn(away, open, 'you@example.com');
    assert.equal((await call(away, '/tasks', { token: second })).status, 200);
    // A browser on a phone says where it is from, and the server accepts its own address.
    assert.equal((await call(away, '/tasks', { token: second, headers: { origin: away, 'sec-fetch-site': 'same-origin' } })).status, 200);
    await kill(open);
  } else console.log('\nNo network address: --lan not tested.');

  step('lakon check, spec, build and strict tsc');
  console.log(sh(lakon, ['check'], project).output.trim());
  assert.equal(sh(lakon, ['check', '--json'], project).stdout.trim(), '[]');
  assert.match(sh(lakon, ['spec'], project).stdout, /^# Lakon/);
  assert.equal(sh(lakon, ['spec', '--feature'], project).stdout, readFileSync(join(root, 'FEATURE.md'), 'utf8'));
  console.log(sh(lakon, ['build'], project).output.trim());
  sh('npm', ['run', 'typecheck'], project);
  console.log('tsc: client and server pass.');

  step('the production server');
  const bare = start(process.execPath, ['--experimental-strip-types', 'server/main.ts'], project, { PORT: String(await freePort()) });
  await until('it to refuse', () => bare.child.exitCode !== null);
  // The secret is made and kept by itself; sending email cannot be.
  assert.match(bare.output, /LAKON_EMAIL_WEBHOOK_URL/);
  if (!win) assert.equal(statSync(join(project, 'app.db.secret')).mode & 0o777, 0o600);
  const live = await freePort();
  const production = start(process.execPath, ['--experimental-strip-types', 'server/main.ts'], project, {
    PORT: String(live),
    NODE_ENV: 'production',
    LAKON_EMAIL_WEBHOOK_URL: 'https://example.invalid/mail',
    LAKON_EMAIL_WEBHOOK_KEY: 'smoke-test-only',
  });
  await until('it to listen', () => production.output.includes('Listening on'));
  assert.equal((await call(`http://127.0.0.1:${live}`, '/_health')).status, 200);
  assert.equal((await call(`http://127.0.0.1:${live}`, '/tasks', { headers: { 'x-user': 'a', 'x-role': 'admin' } })).status, 401);
  await kill(production);
  console.log('Refuses without a way to send email; with one it serves, and ignores the dev headers.');

  if (exporting) {
    step('lakon build --web: one server gives the page and the API');
    sh(lakon, ['build', '--web'], project);
    const one = await freePort();
    const site = start(process.execPath, ['--experimental-strip-types', 'server/main.ts', '--dev'], project, { PORT: String(one), LAKON_SECRET: 'smoke-test-only-secret-0123456789abcdef' });
    await until('it to listen', () => site.output.includes('with the web app'));
    const home = `http://localhost:${one}`;
    const page = await fetch(`${home}/tasks-page/of/the/app`, { headers: { accept: 'text/html' } });
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    const script = /<script src="(\/_expo\/[^"]+\.js)"/.exec(await page.text())?.[1];
    assert.ok(script, 'no script in the page');
    const bundle = await fetch(`${home}${script}`);
    assert.equal(bundle.status, 200);
    assert.match(bundle.headers.get('cache-control'), /immutable/);
    assert.ok((await bundle.text()).includes('X-Lakon-Client'), 'the web app does not say it is one');
    assert.equal((await call(home, '/tasks')).status, 401);
    const own = { 'x-lakon-client': 'web', origin: home };
    const before = site.output.length;
    const { body: sent } = await call(home, '/_signin', { method: 'POST', body: { email: 'you@example.com' }, headers: own });
    const code = await until('the sign-in code', () => /Sign-in code for you@example.com: (\d{8})/.exec(site.output.slice(before))?.[1]);
    const verified = await fetch(`${home}/_api/_signin/verify`, { method: 'POST', headers: { ...own, 'content-type': 'application/json' }, body: JSON.stringify({ challenge: sent.challenge, code }) });
    assert.equal(verified.status, 200);
    const cookie = verified.headers.getSetCookie()[0];
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    assert.equal((await call(home, '/tasks', { headers: { 'x-lakon-client': 'web', cookie: cookie.split(';')[0] } })).status, 200);
    console.log(`Served the page, its script (${script}) and the API from ${home}; signed in by cookie.`);
    await kill(site);

    step('lakon dev --web: the app from Expo and the API at one address');
    const api = await freePort();
    const writing = start(lakon, ['dev', '--web', '--port', String(api)], project);
    const front = await until('the web address', () => /The web app is at (http:\/\/localhost:\d+)/.exec(writing.output)?.[1], 60_000);
    assert.notEqual(new URL(front).port, '8081');
    const html = await until('Expo', async () => {
      const reply = await fetch(front, { headers: { accept: 'text/html' } }).catch(() => undefined);
      return reply?.ok ? reply.text() : undefined;
    }, 120_000);
    assert.match(html, /<script/);
    assert.equal((await call(front, '/tasks', { headers: { 'x-lakon-client': 'web', 'x-user': 'a', 'x-role': 'admin' } })).status, 401);
    assert.equal((await call(front, '/_health')).status, 200);
    await kill(writing);

    step('lakon add site, then dev --web: the website, and the app under /app, at one address');
    sh(lakon, ['add', 'site'], project);
    sh('npm', ['run', 'typecheck'], project);
    const behind = await freePort();
    const both = start(lakon, ['dev', '--web', '--port', String(behind)], project);
    const app = await until('the web address', () => /The web app is at (http:\/\/localhost:\d+)\/app/.exec(both.output)?.[1], 60_000);
    const shell = await until('Expo', async () => {
      const reply = await fetch(`${app}/app`, { headers: { accept: 'text/html' } }).catch(() => undefined);
      return reply?.ok ? reply.text() : undefined;
    }, 120_000);
    const entry = /<script src="([^"]+)"/.exec(shell)?.[1]?.replaceAll('&amp;', '&');
    assert.ok(entry, 'no script in the app page');
    const served = await fetch(`${app}${entry}`);
    assert.equal(served.status, 200);
    assert.match(served.headers.get('content-type'), /javascript/);
    assert.match(await (await fetch(app)).text(), /Open the app/);
    for (const path of ['/status', '/assets/none']) {
      const reply = await fetch(`${app}${path}`);
      assert.equal(reply.status, 404, `${path} is the website's, which has no such page`);
      assert.match(reply.headers.get('content-type'), /html/);
    }
    await kill(both);

    for (const platform of ['ios', 'android']) {
      step(`expo export ${platform}`);
      // One platform takes the address from `.env.production`, the other from the environment, as for a phone.
      const address = platform === 'ios' ? 'https://api.example.com' : 'http://192.0.2.7:4321';
      if (platform === 'ios') writeFileSync(join(project, '.env.production'), `EXPO_PUBLIC_API_URL=${address}\n`);
      if (platform === 'android') env.EXPO_PUBLIC_API_URL = address;
      sh(join(project, 'node_modules/.bin/expo'), ['export', '--platform', platform, '--output-dir', `dist/${platform}`, '--clear'], project);
      delete env.EXPO_PUBLIC_API_URL;
      const bundles = walk(join(project, `dist/${platform}`)).filter((file) => /\.(hbc|js)$/.test(file));
      assert.ok(bundles.length, 'no bundle');
      assert.ok(bundles.some((file) => readFileSync(file).includes(address)), `the bundle does not point at ${address}`);
      rmSync(join(project, '.env.production'), { force: true });
      console.log(`Bundled: ${bundles.map((file) => `${(statSync(file).size / 1e6).toFixed(1)} MB`).join(', ')}`);
    }
  }

  step('npm audit --omit=dev (reported, not enforced)');
  console.log(sh('npm', ['audit', '--omit=dev'], project, { fails: true }).output.slice(-6000));

  step('done');
  console.log(times.slice(0, -1).map(([name, at], index) => `${((times[index + 1][1] - at) / 1000).toFixed(1).padStart(7)} s  ${name}`).join('\n'));
  console.log(`\nSmoke test passed on Node ${process.version}. Folder: ${scratch}`);
}

try {
  await main();
} finally {
  for (const running of [...children]) await kill(running).catch(() => {});
  if (!given && process.exitCode === undefined && existsSync(scratch)) rmSync(scratch, { recursive: true, force: true });
}
