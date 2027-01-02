// Builds what the package ships: the compiler as JavaScript (Node will not strip types under
// node_modules), and the client files a new project gets, copied from the one place they are written.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const app = join(root, '../app');
const dist = join(root, 'dist');

function compiler() {
  for (const from of [join(root, 'package.json'), join(app, 'package.json')]) {
    try {
      return join(dirname(createRequire(from).resolve('typescript/package.json')), 'bin/tsc');
    } catch {
      // Try the next place.
    }
  }
  throw new Error('TypeScript is not installed: run `npm ci` in app/');
}

rmSync(dist, { recursive: true, force: true });
const built = spawnSync(process.execPath, [compiler(), '-p', join(root, 'tsconfig.build.json')], { stdio: 'inherit' });
if (built.status !== 0) process.exit(1);

// Keep the notices with the embedded icons and fonts in the distributed package.
cpSync(join(root, '../THIRD-PARTY.md'), join(dist, 'THIRD-PARTY.md'));

// Read as text by support-files, to be copied into generated servers.
cpSync(join(root, 'src/server-format.ts'), join(dist, 'server-format.ts'));

const client = join(dist, 'client');
for (const folder of ['src/ui', 'src/lakon', 'src/lakon/photo', 'src/shared']) mkdirSync(join(client, folder), { recursive: true });
const copied = [
  ...readdirSync(join(app, 'src/ui')).filter((name) => /\.tsx?$/.test(name) && !/\.test\./.test(name)).map((name) => `src/ui/${name}`),
  ...['pure.ts', 'address.tsx', 'runtime.tsx', 'session.tsx', 'shell.tsx', 'linking.ts'].map((name) => `src/lakon/${name}`),
  'src/shared/api.ts',
  ...['_photo-field.tsx', '_photo.tsx', '_photo.web.tsx'].map((name) => `src/lakon/photo/${name}`),
];
for (const file of copied) cpSync(join(app, file), join(client, file));

const { dependencies, devDependencies, overrides } = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
const pinned = { typescript: devDependencies.typescript, '@types/react': devDependencies['@types/react'] };
writeFileSync(join(client, 'package.json'), `${JSON.stringify({ dependencies, devDependencies: pinned, overrides }, null, 2)}\n`);

// support-files reads some files from the repository's app/; the package carries its own copies.
const support = join(dist, 'support-files.js');
let rewritten = readFileSync(support, 'utf8');
for (const file of ['src/lakon/pure.ts', 'src/ui/palette.ts', 'src/ui/icon-data.ts']) {
  const inRepository = `'../../app/${file}'`;
  if (!rewritten.includes(inRepository)) throw new Error(`support-files no longer reads ${inRepository}: update scripts/build.mjs`);
  rewritten = rewritten.replace(inRepository, `'./client/${file}'`);
}
const photos = "'../../app/src/lakon/photo/'";
if (!rewritten.includes(photos)) throw new Error(`support-files no longer reads ${photos}: update scripts/build.mjs`);
writeFileSync(support, rewritten.replace(photos, "'./client/src/lakon/photo/'"));

if (!existsSync(join(dist, 'cli.js'))) throw new Error('No dist/cli.js');
console.log(`Built dist/ with ${copied.length} client files.`);
