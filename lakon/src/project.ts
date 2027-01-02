// What `lakon` does with a whole project: make one, and run it while it is being written.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { statSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import { resolve, basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { apply, newer, plan, readRecord, record } from './upgrade.ts';

export class UsageError extends Error {}

type Build = (root: string, quiet?: boolean) => { ok: boolean; server: Map<string, string>; site: boolean; app: boolean; users: boolean };

/** Beside a website, the web app lives under this. */
const APP_AT = '/app';

const LINKING = 'src/lakon/linking.ts';

/** The app of an earlier Lakon looks for its screens at `/`, so under `/app` it would find none. */
const oldLinking = (root: string) => existsSync(join(root, LINKING)) && !readFileSync(join(root, LINKING), 'utf8').includes('EXPO_BASE_URL');

/** Keeps `app.json` in step: the web app is under `/app` when the project has a site, and at `/` without. */
export function baseAddress(root: string, site: boolean): void {
  const file = join(root, 'app.json');
  if (site && oldLinking(root)) {
    console.log(`${LINKING} is from before websites, so the app under ${APP_AT} finds no screen. Replace it with the new one (yours is lost, so copy it first if you changed it):
  cp ${JSON.stringify(join(clientRoot(), LINKING))} ${LINKING}`);
  }
  if (!existsSync(file)) return;
  const config = JSON.parse(readFileSync(file, 'utf8')) as { expo?: { experiments?: Record<string, unknown> } };
  const expo = config.expo;
  if (!expo || (expo.experiments?.['baseUrl'] === APP_AT) === site) return;
  const own = expo.experiments?.['baseUrl'];
  if (site && own !== undefined) {
    console.log(`app.json: expo.experiments.baseUrl is yours (${JSON.stringify(own)}) and was left. Beside a website the app is under ${APP_AT}: set it to that.`);
    return;
  }
  if (site) expo.experiments = { ...expo.experiments, baseUrl: APP_AT };
  else {
    delete expo.experiments!['baseUrl'];
    if (!Object.keys(expo.experiments!).length) delete expo.experiments;
  }
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  console.log(site ? 'app.json: the web app is now under /app, beside the website (expo.experiments.baseUrl).' : 'app.json: the web app is at / again, now that there is no website.');
}

/** A file of this package, from `src/` in the repository or `dist/` when installed. */
export const packageFile = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

/** The client files: copied into `dist/client` when packaged, and the repository's `app/` before that. */
function clientRoot(): string {
  const packaged = fileURLToPath(new URL('./client', import.meta.url));
  return existsSync(packaged) ? packaged : packageFile('../app');
}

const release = () => JSON.parse(readFileSync(packageFile('package.json'), 'utf8')) as { name: string; version: string };
const version = () => release().version;

/** What a site's server is checked with: all it needs installed. */
const SITE_TOOLS = { '@types/node': '^22.13.0', typescript: '^5.9.0' };

const PHOTO_PACKAGES = ['expo-image-picker', 'expo-image-manipulator'];

const PHOTO_PLUGIN = `["expo-image-picker", { "photosPermission": "Choose a photo to add it.", "cameraPermission": "Take a photo to add it.", "microphonePermission": false }]`;

/**
 * What the project that `out` is in still lacks for a `Photo` field: the two packages, and in app.json the
 * words the phone asks permission with. Nothing where `out` is in no Expo project.
 */
export function photoNeeds(out: string): string | undefined {
  let root = resolve(out);
  while (!existsSync(join(root, 'package.json'))) {
    if (dirname(root) === root) return undefined;
    root = dirname(root);
  }
  const read = (name: string) => JSON.parse(readFileSync(join(root, name), 'utf8')) as Record<string, unknown>;
  const manifest = read('package.json') as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  const have = { ...manifest.devDependencies, ...manifest.dependencies };
  if (!have['expo']) return undefined;
  const missing = PHOTO_PACKAGES.filter((name) => !have[name]);
  // A project that says its settings in code is taken at its word.
  let plugin = true;
  if (existsSync(join(root, 'app.json'))) {
    const plugins = (read('app.json') as { expo?: { plugins?: unknown[] } }).expo?.plugins ?? [];
    plugin = plugins.some((entry) => {
      if (!Array.isArray(entry) || entry[0] !== 'expo-image-picker') return false;
      const options = (entry[1] ?? {}) as Record<string, unknown>;
      return typeof options['photosPermission'] === 'string' && typeof options['cameraPermission'] === 'string' && options['microphonePermission'] === false;
    });
  }
  if (!missing.length && plugin) return undefined;
  const steps = [
    ...(missing.length ? [`run \`npx expo install ${missing.join(' ')}\` in ${root}`] : []),
    ...(plugin ? [] : [`add to \`expo.plugins\` in app.json (with your own words):\n  ${PHOTO_PLUGIN}`]),
  ];
  return `This app has a \`Photo\` field, so it needs more than the project has: ${steps.join('\nand ')}`;
}

/** What the client is built with, and the tools an app is checked with. */
type Packages = {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  overrides: Record<string, Record<string, string>>;
};

function packagesOf(kind: 'app' | 'site'): Packages {
  if (kind === 'site') return { dependencies: {}, devDependencies: SITE_TOOLS, overrides: {} };
  const { dependencies, devDependencies, overrides } = JSON.parse(readFileSync(join(clientRoot(), 'package.json'), 'utf8')) as Packages;
  // Only the two runtime dependency chains belong in a generated app.
  const runtime = {
    'react-native-svg': overrides['react-native-svg']!,
    '@expo/fingerprint': overrides['@expo/fingerprint']!,
  };
  // Only an app with a `Photo` field needs these, and `build` says so there.
  for (const name of PHOTO_PACKAGES) delete dependencies[name];
  return { dependencies, overrides: runtime, devDependencies: { '@types/node': SITE_TOOLS['@types/node'], '@types/react': devDependencies['@types/react']!, typescript: devDependencies.typescript! } };
}

const UI_AND_RUNTIME = ['src/shared/api.ts', 'src/lakon/pure.ts', 'src/lakon/address.tsx', 'src/lakon/runtime.tsx', 'src/lakon/session.tsx', 'src/lakon/shell.tsx', LINKING];

/**
 * The files of a project that are Lakon's to write, as this version writes them: the rules, the settings it
 * needs, and in an app the runtime. The `.lakon` files, README, package.json and app.json are the owner's.
 */
export function shipped(root: string, kind: 'app' | 'site'): Map<string, string> {
  const files = new Map<string, string>();
  const read = (file: string, from: string) => files.set(file, readFileSync(from, 'utf8'));
  const template = packageFile(kind === 'app' ? 'template' : 'template/site');
  for (const file of kind === 'app' ? ['App.tsx', 'index.ts', 'tsconfig.json', 'tsconfig.server.json', 'AGENTS.md'] : ['AGENTS.md', 'tsconfig.json']) read(file, join(template, file));
  const site = kind === 'site' || existsSync(join(root, 'SITE.md')) || Object.hasOwn(readRecord(root)?.files ?? {}, 'SITE.md');
  for (const file of ['SPEC.md', ...(kind === 'app' ? ['APP.md'] : []), ...(site ? ['SITE.md'] : [])]) read(file, packageFile(file));
  if (kind === 'site') return files;
  const client = clientRoot();
  for (const name of readdirSync(join(client, 'src/ui')).filter((name) => /\.tsx?$/.test(name) && !/\.test\./.test(name)).sort()) read(`src/ui/${name}`, join(client, 'src/ui', name));
  for (const file of UI_AND_RUNTIME) read(file, join(client, file));
  // The library's own app runs a mock on another port.
  files.set('src/shared/api.ts', files.get('src/shared/api.ts')!.replace('http://localhost:4010', 'http://localhost:3000'));
  return files;
}

const kindOf = (root: string) => (existsSync(join(root, 'src/lakon')) ? 'app' : 'site');

/** One line where the project's copy of the runtime or the rules is behind this package. Changes nothing. */
export function sayIfOlder(root: string): void {
  const made = readRecord(root)?.version;
  if (made && newer(made, version())) return;
  const { renew, add } = plan(root, shipped(root, kindOf(root)));
  const count = renew.length + add.length;
  if (count) console.log(`${count} file${count === 1 ? '' : 's'} of this project ${count === 1 ? 'was' : 'were'} copied by an older Lakon than the ${version()} installed: run \`npx lakon upgrade\`.`);
}

export function upgrade(root: string): number {
  const made = readRecord(root)?.version;
  if (made && newer(made, version())) throw new UsageError(`This project was last written by Lakon ${made}, which is newer than the ${version()} that ran. Nothing was changed.`);
  const kind = kindOf(root);
  const files = shipped(root, kind);
  const found = plan(root, files);
  apply(root, version(), files, found);

  const list = (title: string, names: string[]) => names.length && console.log(`${title}\n${names.map((name) => `  ${name}`).join('\n')}`);
  if (!found.renew.length && !found.add.length) console.log(`Nothing to renew: what Lakon wrote and you did not edit is as ${version()} writes it.`);
  list(`Renewed to ${version()}:`, found.renew);
  list('Added:', found.add);
  list(`Yours, so left as they are (${version()} writes them differently; compare them with a new project's):`, found.edited);
  list('Removed by you, so not put back:', found.removed);
  list('A link, or behind one, so not followed and not changed:', found.linked);

  const manifest = join(root, 'package.json');
  if (existsSync(manifest)) {
    const theirs = JSON.parse(readFileSync(manifest, 'utf8')) as Partial<Packages>;
    const have = { ...theirs.devDependencies, ...theirs.dependencies };
    const wanted = packagesOf(kind);
    const differing = Object.entries({ ...wanted.dependencies, ...wanted.devDependencies }).filter(([name, range]) => have[name] !== range);
    list(`package.json: ${version()} is made with these. Nothing was installed or changed there:`, differing.map(([name, range]) => `${name} ${range}${have[name] ? ` (you have ${have[name]})` : ' (missing)'}`));
    const changes = Object.entries(wanted.overrides).flatMap(([parent, children]) =>
      Object.entries(children).filter(([name, range]) => theirs.overrides?.[parent]?.[name] !== range)
        .map(([name, range]) => `npm pkg set "overrides.${parent}.${name}=${range}"`));
    list('Review these package.json overrides, then run npm install and npm audit. No packages were changed:', changes);
  }
  if (found.renew.length || found.add.length) console.log('Then run `lakon build`.');
  return 0;
}

export const paths = (root: string) => ({
  source: join(root, 'lakon'),
  client: join(root, 'src/lakon/generated'),
  server: join(root, 'server'),
});

/** A placeholder both stores' rules allow: each part starts with a letter, with no hyphen or reserved word. */
function appId(slug: string): string {
  const plain = slug.replaceAll('-', '');
  const reserved = /^(abstract|boolean|break|byte|case|catch|char|class|const|continue|default|do|double|else|enum|extends|final|finally|float|for|goto|if|implements|import|instanceof|int|interface|long|native|new|package|private|protected|public|return|short|static|super|switch|this|throw|throws|transient|try|void|volatile|while)$/;
  return `com.example.${/^[a-z]/.test(plain) && !reserved.test(plain) ? plain : `app${plain}`}`;
}

/** The folder's name, as a title and as a package name. */
function names(root: string, fallback: string) {
  const folder = basename(root);
  const title = folder.replace(/[^A-Za-z0-9 _-]/g, '').replace(/[-_ ]+/g, ' ').trim();
  return {
    name: title ? title.charAt(0).toUpperCase() + title.slice(1) : fallback,
    slug: folder.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'lakon-app',
  };
}

/** A website alone: nothing to install, as the server it builds needs only Node. */
function newSite(root: string, build: Build): number {
  const { name, slug } = names(root, 'My site');
  const template = packageFile('template/site');
  cpSync(join(template, 'lakon'), join(root, 'lakon'), { recursive: true });
  const put = (to: string, text: string) => writeFileSync(join(root, to), text);
  const fill = (from: string, to = from) => put(to, readFileSync(join(template, from), 'utf8').replaceAll('{{name}}', name));
  for (const file of ['README.md', 'lakon/site.lakon']) fill(file);
  fill('gitignore', '.gitignore');
  const written = shipped(root, 'site');
  for (const [file, text] of written) put(file, text);
  record(root, version(), written);
  const manifest = {
    name: slug,
    version: '1.0.0',
    private: true,
    type: 'module',
    engines: { node: '>=22.13' },
    scripts: { dev: 'lakon dev', check: 'lakon check', build: 'lakon build', start: 'node --experimental-strip-types server/main.ts', typecheck: 'tsc -p .' },
    devDependencies: SITE_TOOLS,
  };
  put('package.json', `${JSON.stringify(manifest, null, 2)}\n`);

  if (!build(root, true).ok) return 1;
  const near = relative(process.cwd(), root) || '.';
  console.log(`Created ${name} in ${root}

  cd ${JSON.stringify(near.startsWith('..') ? root : near)}
  npx ${release().name}@${version()} dev        # then open http://localhost:3000

See README.md.`);
  return 0;
}

/** A first page beside an app. It declares no type that could clash, and a page may share a screen's name. */
export function addSite(root: string, build: Build): number {
  const source = paths(root).source;
  const sources = readdirSync(source, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.lakon')).map((file) => readFileSync(join(source, file), 'utf8'));
  if (sources.some((text) => /^site\b/m.test(text))) throw new UsageError('This project already has a website: see its `site` block.');
  if (!build(root, true).ok) throw new UsageError('No website was added: fix the errors first.');
  const file = ['site.lakon', 'website.lakon'].map((name) => join(source, name)).find((path) => !existsSync(path));
  if (!file) throw new UsageError('No website was added: lakon/site.lakon and lakon/website.lakon are both taken.');
  const name = sources.map((text) => /^app "((?:[^"\\{]|\\.)*)"/m.exec(text)?.[1]).find(Boolean) ?? names(root, 'My site').name;
  writeFileSync(file, `site "${name}"

page SiteHome at "/"
  title "${name}"
  about "What ${name} is, in a sentence."
  hero "${name}" "What it is, in a sentence."
    button "Open the app" -> open "${APP_AT}"
`, { flag: 'wx' });
  const rules = join(root, 'SITE.md');
  const theirs = existsSync(rules) && readFileSync(rules, 'utf8') !== readFileSync(packageFile('SITE.md'), 'utf8');
  if (theirs) console.log('SITE.md is there already and was left as it is. `lakon spec --site` prints the rules of a website.');
  else {
    cpSync(packageFile('SITE.md'), rules);
    if (readRecord(root)) record(root, version(), new Map([['SITE.md', readFileSync(rules, 'utf8')]]));
  }
  const old = oldLinking(root);
  let kept = '';
  if (old) {
    for (let n = 1; !kept || existsSync(join(root, kept)); n++) kept = `${LINKING}.old${n > 1 ? n : ''}`;
    cpSync(join(root, LINKING), join(root, kept), { errorOnExist: true, force: false });
    cpSync(join(clientRoot(), LINKING), join(root, LINKING));
    if (readRecord(root)) record(root, version(), new Map([[LINKING, readFileSync(join(root, LINKING), 'utf8')]]));
  }
  if (!build(root, true).ok) {
    console.log(`${relative(root, file)} was added, but the project now has the errors above. Delete it to be where you were.`);
    return 1;
  }
  console.log(`Added a website in ${relative(root, file)}${theirs ? '' : ' (its rules are in SITE.md)'}. The app is now under ${APP_AT}.`);
  if (old) console.log(`${LINKING} was from before websites and has been replaced. The one you had is ${kept}.`);
  console.log('Restart `lakon dev` to see it.');
  return 0;
}

/** An app brings Expo, React Native and settings of its own, so it starts as a new folder. */
export function addApp(root: string): never {
  throw new UsageError(`An app cannot be added in place: it needs Expo and files of its own. Make one and copy your website into it:
  lakon new ../${basename(root)}-app
  cp -R lakon/. ../${basename(root)}-app/lakon/
Then \`lakon check\` there and follow its README.md.`);
}

export function newProject(root: string, build: Build, site = false): number {
  if (existsSync(root) && readdirSync(root).some((name) => name !== '.git' && name !== '.DS_Store')) {
    throw new UsageError(`${root} is not empty, so nothing was written.`);
  }
  if (site) {
    mkdirSync(root, { recursive: true });
    return newSite(root, build);
  }
  const { name, slug } = names(root, 'My app');
  const template = packageFile('template');
  mkdirSync(join(root, 'lakon'), { recursive: true });
  mkdirSync(join(root, 'src/lakon'), { recursive: true });
  const put = (to: string, text: string) => writeFileSync(join(root, to), text);
  const fill = (from: string, to = from) => put(to, readFileSync(join(template, from), 'utf8').replaceAll('{{name}}', name).replaceAll('{{id}}', appId(slug)));
  fill('README.md');
  // Dot files are shipped without the dot: npm drops or obeys some of them inside a package.
  fill('gitignore', '.gitignore');
  // Read in development only: a release build gets its address from the command that makes it.
  fill('env', '.env.development');
  for (const file of readdirSync(join(template, 'lakon'))) fill(`lakon/${file}`);
  const written = shipped(root, 'app');
  mkdirSync(join(root, 'src/ui'), { recursive: true });
  mkdirSync(join(root, 'src/shared'), { recursive: true });
  for (const [file, text] of written) put(file, text);
  record(root, version(), written);

  const { dependencies, devDependencies, overrides } = packagesOf('app');
  const manifest = {
    name: slug,
    version: '1.0.0',
    private: true,
    main: 'index.ts',
    engines: { node: '>=22.13' },
    scripts: {
      dev: 'lakon dev',
      check: 'lakon check',
      build: 'lakon build',
      'add-user': 'lakon add-user',
      // Expo's own port, 8081, is often taken by something else.
      start: 'expo start --port 8082',
      web: 'lakon dev --web',
      ios: 'expo start --port 8082 --ios',
      android: 'expo start --port 8082 --android',
      server: 'node --experimental-strip-types server/main.ts',
      typecheck: 'tsc -p . && tsc -p tsconfig.server.json',
    },
    dependencies,
    devDependencies: { ...devDependencies, [release().name]: version() },
    overrides,
  };
  put('package.json', `${JSON.stringify(manifest, null, 2)}\n`);
  const id = appId(slug);
  const expo = {
    name,
    slug,
    version: '1.0.0',
    orientation: 'portrait',
    userInterfaceStyle: 'automatic',
    ios: { bundleIdentifier: id },
    android: { package: id },
    plugins: ['@react-native-community/datetimepicker', 'expo-secure-store'],
  };
  put('app.json', `${JSON.stringify({ expo }, null, 2)}\n`);

  if (!build(root, true).ok) return 1;
  const near = relative(process.cwd(), root) || '.';
  const shown = near.startsWith('..') ? root : near;
  console.log(`Created ${name} in ${root}

  cd ${JSON.stringify(shown)}
  npm install
  npm run add-user -- demo@example.com admin
  npm run web

Sign in as demo@example.com with the code printed here.
See README.md.`);
  return 0;
}

/** Kept in the project, so that restarting the server does not sign everyone out. */
function devSecret(db: string): string {
  // The file the built server keeps beside this database, so that both read the same sign-ins and votes.
  if (db === ':memory:') return randomBytes(32).toString('hex');
  const file = `${db}.secret`;
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  return readFileSync(file, 'utf8').trim();
}

/** Node 22 before 22.18 needs the flag to run TypeScript; later versions accept it. */
const node = (root: string, args: string[]) => ['--experimental-strip-types', join(paths(root).server, 'main.ts'), ...args];

const database = (root: string) => process.env.DB ?? join(root, 'app.db');

export function addUser(root: string, args: string[], build: (root: string, quiet?: boolean) => { ok: boolean }): number {
  if (args.length < 2) throw new UsageError('Use: lakon add-user <email-or-username> <role> [--field name=value]... [--empty-list name]...');
  // The roles and fields are those of the files as they are now, not of the last build.
  if (!build(root, true).ok) throw new UsageError('Nobody was added: fix the errors first.');
  if (!existsSync(join(paths(root).server, 'main.ts'))) throw new UsageError('No server yet: run `lakon build` first.');
  // Translate named profile fields before invoking the same schema and account checks.
  const fields: string[] = [];
  for (let i = 2; i < args.length; i++) {
    const option = args[i]!;
    if (option === '--field' || option === '--empty-list') {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new UsageError('Write --field name=value or --empty-list name.');
      fields.push(option, value);
      continue;
    }
    const key = /^--([A-Za-z_][A-Za-z0-9_]*)=/.exec(option)?.[1];
    if (!key || ['field', 'username', 'role', 'password'].includes(key)) {
      throw new UsageError('Use lakon add-user <email-or-username> <role> --field name=value. Pipe any password through standard input.');
    }
    fields.push('--field', option.slice(2));
  }
  const done = spawnSync(process.execPath, node(root, ['--add-user', args[0]!, args[1]!, ...fields]), {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, DB: database(root), NODE_NO_WARNINGS: '1', LAKON_ADD_USER: '1' },
  });
  return done.status ?? 1;
}

export function seedData(root: string, args: string[], build: (root: string, quiet?: boolean) => { ok: boolean }): number {
  const [file, anyway, ...more] = args;
  if (!file || more.length || (anyway !== undefined && anyway !== '--anyway')) throw new UsageError('Use: lakon seed <file.json> [--anyway]');
  if (!build(root, true).ok) throw new UsageError('Nothing was written: fix the errors first.');
  if (!existsSync(join(paths(root).server, 'main.ts'))) throw new UsageError('No server yet: run `lakon build` first.');
  const done = spawnSync(process.execPath, node(root, ['--seed', resolve(file), ...(anyway ? [anyway] : [])]), {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, DB: database(root), NODE_NO_WARNINGS: '1' },
  });
  return done.status ?? 1;
}

/** Which of the project's files the server has, as they are now: it reads them once, as it starts. */
function filesOf(server: string): string {
  const folder = join(server, 'files');
  if (!existsSync(folder)) return '';
  return JSON.stringify(readdirSync(folder, { recursive: true, encoding: 'utf8' }).sort().map((name) => {
    const found = statSync(join(folder, name));
    return [name, found.size, found.mtimeMs];
  }));
}

function lanAddress(): string {
  const found = Object.values(networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .filter((entry) => entry.family === 'IPv4' && !entry.internal)
    .map((entry) => entry.address);
  const address = found.find((entry) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry)) ?? found[0];
  if (!address) throw new UsageError('No network address found. Join a network, or pass --lan=<address>.');
  return address;
}

const answers = (port: number, host: string) =>
  new Promise<boolean>((done) => {
    const socket = connect({ port, host });
    socket.once('connect', () => {
      socket.destroy();
      done(true);
    });
    socket.once('error', () => done(false));
  });

/** Sends a request on, with these headers and no others. */
function pass(incoming: IncomingMessage, reply: ServerResponse, to: { host: string; port: number }, headers: IncomingHttpHeaders, away: string) {
  const onward = request({ ...to, method: incoming.method, path: incoming.url, headers }, (answer) => {
    reply.writeHead(answer.statusCode ?? 502, answer.headers);
    answer.pipe(reply);
  });
  onward.on('error', () => {
    if (!reply.headersSent) reply.writeHead(502, { 'content-type': 'application/json' });
    reply.end(JSON.stringify({ error: away }));
  });
  incoming.pipe(onward);
}

function only(headers: IncomingHttpHeaders, names: readonly string[]): IncomingHttpHeaders {
  return Object.fromEntries(names.flatMap((name) => (headers[name] === undefined ? [] : [[name, headers[name]]])));
}

function listening(server: Server, address: string, port: number) {
  return new Promise<Server>((done, fail) => {
    server.once('error', (error) => fail(new UsageError(`Cannot serve on ${address}:${port}: ${error.message}`)));
    server.listen(port, address, () => done(server));
  });
}

const APP_HEADERS = ['authorization', 'content-type', 'content-length', 'accept', 'x-lakon-poll', 'if-none-match'];
/** And what a browser adds, which the server needs to tell its own pages' forms from another site's. */
const BROWSER_HEADERS = [...APP_HEADERS, 'host', 'cookie', 'origin', 'sec-fetch-site', 'user-agent', 'x-lakon-client'];

/** Whether `host`, as a request names the server, is an address or name of this computer with the port listened on. */
function ofThisMachine(host: string | undefined, address: string, port: number): boolean {
  const own = Object.values(networkInterfaces()).flatMap((entries) => (entries ?? []).map((entry) => (entry.family === 'IPv6' ? `[${entry.address}]` : entry.address)));
  const names = [address, 'localhost', '127.0.0.1', '[::1]', hostname(), `${hostname().replace(/\.local$/, '')}.local`, ...own];
  return names.some((name) => host?.toLowerCase() === `${name}:${port}`.toLowerCase());
}

/**
 * The dev server trusts `x-user` and `x-role` and so answers this machine only. For a phone, this
 * forwards from the network only what a signed-in app or a browser sends, which leaves those headers
 * behind: a caller on the network has to sign in like anyone, with a code that shows in this terminal.
 */
export function forward(address: string, port: number, at = port) {
  const server = createServer((incoming, reply) => {
    // A name that is not this computer's is another site's, pointed here to pass as ours.
    if (!ofThisMachine(incoming.headers.host, address, (server.address() as AddressInfo).port)) {
      reply.writeHead(403).end();
      return;
    }
    // The dev server answers only to this computer's name. `origin` is renamed with `host` when it is that of
    // this server's own pages, so that their forms pass and another site's are still refused.
    const { host, origin } = incoming.headers;
    const own = `127.0.0.1:${port}`;
    const headers = { ...only(incoming.headers, BROWSER_HEADERS), host: own, ...(origin !== undefined && origin === `http://${host}` && { origin: `http://${own}` }) };
    pass(incoming, reply, { host: '127.0.0.1', port }, headers, 'The server is not running');
  });
  return listening(server, address, at);
}

/**
 * What a browser asks Expo for beside a website: the app under /app, and the files its dev server builds it
 * from, which all name the platform. Every other address is the website's. Sockets go to Expo by themselves.
 */
function forExpo(method: string, url: string): boolean {
  if (/^\/(app($|[/?])|_expo\/)/.test(url)) return true;
  if (method === 'POST') return url === '/symbolicate';
  return /^\/[^?]*\.(bundle|map)\?(.*&)?platform=/.test(url) || /^\/(assets|node_modules)\/[^?]*\?(.*&)?(unstable_path|platform|hash)=/.test(url);
}

/**
 * One address for the web app while it is written, as in production: what the app asks of the API goes to
 * the server, and everything else to Expo, which serves the app itself. With a website, the server also
 * answers every address outside the app's. This machine only.
 */
export function webFront(port: number, api: number, expo: number, site = false, files = () => false) {
  const local = (incoming: IncomingMessage) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(incoming.headers.host ?? '');
  /** Expo refuses a request from another address than its own. */
  const toExpo = (headers: IncomingHttpHeaders): IncomingHttpHeaders => ({
    ...headers,
    host: `localhost:${expo}`,
    ...(headers.origin !== undefined && headers.origin === `http://${headers.host}` && { origin: `http://localhost:${expo}` }),
  });
  const server = createServer((incoming, reply) => {
    if (!local(incoming)) {
      reply.writeHead(403).end();
    } else if (/^\/(_api\/|_health$|files\/_p\/)/.test(incoming.url ?? '') || (files() && incoming.url!.startsWith('/files/')) || (site && !forExpo(incoming.method ?? 'GET', incoming.url ?? ''))) {
      // `host` stays as the browser wrote it: the server compares `origin` with it, and names the cookie by it.
      pass(incoming, reply, { host: '127.0.0.1', port: api }, only(incoming.headers, BROWSER_HEADERS), 'The server is not running');
    } else {
      pass(incoming, reply, { host: 'localhost', port: expo }, toExpo(incoming.headers), 'Expo is still starting: reload in a moment');
    }
  });
  // Expo reloads the page over a socket.
  server.on('upgrade', (incoming, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (!local(incoming)) return socket.destroy();
    const onward = connect({ port: expo, host: 'localhost' }, () => {
      const lines = Object.entries(toExpo(incoming.headers)).flatMap(([name, value]) => [value ?? []].flat().map((one) => `${name}: ${one}`));
      onward.write(`${incoming.method} ${incoming.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      onward.write(head);
      socket.pipe(onward).pipe(socket);
    });
    onward.on('error', () => socket.destroy());
    socket.on('close', () => onward.destroy());
    onward.on('close', () => socket.destroy());
  });
  return listening(server, '127.0.0.1', port);
}

/** The first free port from `from`, never Expo's own, 8081, nor one of `taken`. */
async function free(from: number, taken: number[]): Promise<number> {
  for (let port = from; port < from + 100; port++) {
    if (port !== 8081 && !taken.includes(port) && !(await answers(port, '127.0.0.1')) && !(await answers(port, '::1'))) return port;
  }
  throw new UsageError(`No free port from ${from}.`);
}

const expoOf = (root: string) => join(root, 'node_modules/.bin/expo');

function needWeb(root: string): void {
  if (!existsSync(expoOf(root))) throw new UsageError('Expo is not installed here: run `npm install` first.');
  const missing = ['react-dom', 'react-native-web'].filter((name) => !existsSync(join(root, 'node_modules', name, 'package.json')));
  if (missing.length) throw new UsageError(`The web app needs ${missing.join(' and ')}: run \`npx expo install ${missing.join(' ')}\`.`);
}

/** Puts the web app's build where the server looks for it, `server/web`. */
export function exportWeb(root: string): number {
  needWeb(root);
  const out = join(paths(root).server, 'web');
  // What the last export wrote: a file that is not in it is somebody's own, and the export would take it away.
  const list = join(paths(root).server, '.lakon-web.json');
  const inside = () => (existsSync(out) ? readdirSync(out, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory()).map((entry) => relative(out, join(entry.parentPath, entry.name))) : []);
  const found = inside().filter((name) => !name.endsWith('.DS_Store'));
  // A build of before the list was kept has Expo's own folder.
  const ours = existsSync(list) ? new Set(JSON.parse(readFileSync(list, 'utf8')) as string[]) : existsSync(join(out, '_expo')) ? new Set(found) : new Set<string>();
  const foreign = found.find((name) => !ours.has(name));
  if (foreign) throw new UsageError(`${join(out, foreign)} is not from the last \`build --web\`, which empties this folder: move it elsewhere and build again.`);
  rmSync(list, { force: true });
  rmSync(out, { recursive: true, force: true });
  const done = spawnSync(expoOf(root), ['export', '--platform', 'web', '--output-dir', out], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  writeFileSync(list, `${JSON.stringify(inside(), null, 2)}\n`, { flag: 'wx' });
  if (done.status === 0) console.log('The web app is in server/web. The server serves it at its own address; restart it to see this build.');
  return done.status ?? 1;
}

export async function dev(root: string, options: { port: number; lan?: string; start: boolean; web?: boolean }, build: Build): Promise<number> {
  const { port, start, web = false } = options;
  const address = options.lan === undefined ? undefined : options.lan || lanAddress();
  for (const host of ['127.0.0.1', '::1']) {
    if (await answers(port, host)) throw new UsageError(`Something is already listening on port ${port}. Stop it, or pass --port <n>.`);
  }
  const expo = expoOf(root);
  // Asked before the first build of this run: a site alone has no `src/lakon`, and needs no Expo.
  const siteAlone = !existsSync(join(root, 'src/lakon'));
  if (siteAlone && (web || start)) throw new UsageError('This project is a website alone, which `lakon dev` serves by itself: no --web or --start.');
  if (web) needWeb(root);
  else if (start && !existsSync(expo)) throw new UsageError('Expo is not installed here: run `npm install` first.');
  const metro = start || web ? await free(8082, [port]) : 0;
  const page = web ? await free(port + 1, [port, metro]) : 0;
  const proxy = address ? await forward(address, port) : undefined;
  let site = false;
  let front: Server | undefined;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    DB: database(root),
    NODE_NO_WARNINGS: '1',
    // The web app comes from Expo while developing, not from an earlier build.
    LAKON_WEB: '',
    // A website makes its sitemap, feed and shared links from its address: here, this computer's.
    LAKON_SITE_URL: process.env.LAKON_SITE_URL || `http://${address ?? 'localhost'}:${page || port}`,
  };
  delete env['HOST'];

  let server: ChildProcess | undefined;
  let phone: ChildProcess | undefined;
  let running = '';
  let stopping = false;

  const stop = async () => {
    const child = server;
    server = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((done) => child.once('exit', done));
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 8000);
    await gone;
    clearTimeout(force);
  };

  /** Builds, and restarts the server if what it runs has changed. Errors leave the last good one running. */
  const rebuild = async () => {
    try {
      const done = build(root, true);
      const { ok, server: files } = done;
      site = done.site || site;
      // Kept only for what outlives a restart: sign-ins, and the one-each of `visitor`.
      if (ok && !env['LAKON_SECRET'] && (done.users || [...files.values()].some((text) => text.includes('ctx.visitor')))) env['LAKON_SECRET'] = devSecret(database(root));
      if (!ok) return console.log(server ? 'The server keeps running the last version without errors.' : 'Waiting for the errors to be fixed.');
      const next = JSON.stringify([...files]) + filesOf(paths(root).server);
      if (server && next === running) return console.log('Rebuilt.');
      await stop();
      if (stopping || !files.size) return;
      running = next;
      console.log('Starting the server (dev mode, codes print here)...');
      const child = spawn(process.execPath, node(root, ['--dev']), { cwd: root, env, stdio: 'inherit' });
      server = child;
      child.once('exit', (code) => {
        if (server !== child) return;
        server = undefined;
        console.log(`The server stopped (exit ${code}). It starts again at your next change. If its data no longer matches the types, delete ${env['DB']}.`);
      });
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
    }
  };

  let queue = rebuild();
  let timer: NodeJS.Timeout | undefined;
  const watcher = watch(paths(root).source, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      queue = queue.then(rebuild);
    }, 150);
  });
  await queue;
  if (web) front = await webFront(page, port, metro, site, () => existsSync(join(paths(root).source, 'files')));

  const url = `http://${address ?? 'localhost'}:${port}`;
  const appAt = `http://localhost:${page}${site ? APP_AT : ''}`;
  if (web) console.log(`\nThe web app is at ${appAt} (the first load takes a moment).${site ? ` The website is at http://localhost:${page}.` : ''}`);
  else if (site) console.log(`\nThe website is at ${url}. A page reloads by itself when you save.`);
  if (start || web) {
    if (start) console.log(`Starting Expo with EXPO_PUBLIC_API_URL=${url}`);
    // One Expo serves the phone and the browser. For the web alone, it opens nothing by itself.
    phone = spawn(expo, ['start', '--port', String(metro)], { cwd: root, stdio: 'inherit', env: { ...process.env, BROWSER: 'none', EXPO_PUBLIC_API_URL: url } });
    if (!start) console.log('First time? Let yourself sign in: lakon add-user you@example.com <role>\n');
    // Expo prints its own address, where there is no API: say ours again once it has.
    if (web) void (async () => {
      while (!stopping && !(await answers(metro, 'localhost'))) await new Promise((done) => setTimeout(done, 500));
      if (!stopping) setTimeout(() => console.log(`\nOpen the web app at ${appAt}, not at the address Expo shows.\n`), 1500).unref();
    })();
  } else if (!siteAlone) {
    console.log(`
Watching lakon/. For the app, in another terminal:

  EXPO_PUBLIC_API_URL=${url} npx --no-install expo start --port 8082
`);
    console.log(address
      ? `The server is also open to your network at ${url}. Use --lan only on a network you trust.`
      : `That works for the iOS simulator. For a phone on this network, restart with --lan. For an Android emulator, run: adb reverse tcp:${port} tcp:${port}`);
    console.log('First time? Let yourself sign in: lakon add-user you@example.com <role>\n');
  }

  await new Promise<void>((done) => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => done());
    phone?.once('exit', () => done());
  });
  stopping = true;
  clearTimeout(timer);
  watcher.close();
  phone?.kill('SIGTERM');
  for (const server of [proxy, front]) {
    server?.close();
    server?.closeAllConnections();
  }
  await queue;
  await stop();
  return 0;
}
