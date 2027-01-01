// Prepare two new projects in a fresh directory, using the repository's installed packages.
import { cpSync, mkdirSync, mkdtempSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { supportFiles, photoFiles } from '../../lakon/src/support-files.ts';

const here = import.meta.dirname;
const root = resolve(here, '../..');
const base = mkdtempSync(join(tmpdir(), 'tally-build-'));
console.log(base);
const cli = join(root, 'lakon/bin/lakon.js');
const modules = join(root, 'app/node_modules');
for (const version of ['lakon', 'react']) {
  const cwd = join(base, version);
  const run = (...args) => execFileSync(process.execPath, args, {
    cwd, stdio: 'inherit', env: { ...process.env, CI: '1', EXPO_OFFLINE: '1', EXPO_NO_TELEMETRY: '1' },
  });
  mkdirSync(cwd);
  run(cli, 'new', '.');
  symlinkSync(modules, join(cwd, 'node_modules'), 'dir');
  cpSync(join(root, 'app/package.json'), join(cwd, 'package.json'));
  const expo = {
    name: 'Tally', slug: 'tally', web: { bundler: 'metro' }, experiments: { baseUrl: '/app' },
    plugins: [['expo-image-picker', { photosPermission: 'Attach a receipt.', cameraPermission: 'Photograph a receipt.', microphonePermission: false }]],
  };
  writeFileSync(join(cwd, 'app.json'), JSON.stringify({ expo }));
  renameSync(join(cwd, 'lakon'), join(cwd, 'starter'));
  const screens = join(cwd, 'src/lakon/generated');
  const server = join(cwd, 'server');
  if (version === 'lakon') {
    mkdirSync(join(cwd, 'lakon'));
    for (const name of ['Tally.lakon', 'Site.lakon']) cpSync(join(here, name), join(cwd, 'lakon', name));
    run(cli, 'build');
  } else {
    // Keep only the common libraries. No Tally code is generated for this version.
    for (const [folder, files] of [[screens, photoFiles()], [server, supportFiles('AUD')]]) {
      renameSync(folder, join(cwd, folder === screens ? 'starter-ui' : 'starter-server'));
      mkdirSync(folder);
      for (const [name, source] of files) {
        mkdirSync(resolve(folder, name, '..'), { recursive: true });
        writeFileSync(join(folder, name), source);
      }
    }
    for (const name of ['main.ts', 'site.ts', '_app.tsx']) {
      cpSync(join(here, 'react', name), join(name.endsWith('tsx') ? screens : server, name));
    }
  }
  for (const config of ['.', 'tsconfig.server.json']) run(join(modules, 'typescript/bin/tsc'), '--noEmit', '-p', config);
  if (!process.argv.includes('--no-web')) run(join(modules, 'expo/bin/cli'), 'export', '--platform', 'web', '--output-dir', 'server/web');
}
