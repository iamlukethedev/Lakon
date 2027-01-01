// 0.6.2: a project gets the newer runtime without losing what its owner changed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { apply, plan } from '../src/upgrade.ts';

const lakon = fileURLToPath(new URL('..', import.meta.url));
const released = join(lakon, '../paused/night/package/lakon-0.6.0.tgz');
const VERSION = (JSON.parse(readFileSync(join(lakon, 'package.json'), 'utf8')) as { version: string }).version;
const scratch = mkdtempSync(join(tmpdir(), 'lakon-upgrade-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

function run(command: string, args: string[], cwd: string) {
  const done = spawnSync(command, args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });
  return { status: done.status, output: `${done.stdout}${done.stderr}` };
}
/** The command of a package unpacked into its own folder. */
function unpack(tarball: string, name: string): (args: string[], cwd: string) => string {
  const folder = join(scratch, name);
  mkdirSync(folder);
  assert.equal(run('tar', ['-xzf', tarball, '-C', folder], scratch).status, 0);
  return (args, cwd) => {
    const done = run(process.execPath, [join(folder, 'package/bin/lakon.js'), ...args], cwd);
    assert.equal(done.status, 0, done.output);
    return done.output;
  };
}
const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8');

describe('a project of 0.6.0 under the package packed now', { skip: !existsSync(released) && 'the 0.6.0 package is not here' }, () => {
  let old: ReturnType<typeof unpack>;
  let now: ReturnType<typeof unpack>;
  const fresh = () => join(scratch, 'fresh');

  test('both packages are made ready, the new one packed from the sources as they are', () => {
    old = unpack(released, 'old');
    // A stale `dist` must not be what is packed.
    mkdirSync(join(lakon, 'dist'), { recursive: true });
    writeFileSync(join(lakon, 'dist/stale.js'), '');
    const packed = run('npm', ['pack', '--pack-destination', scratch, '--silent'], lakon);
    assert.equal(packed.status, 0, packed.output);
    assert.ok(!existsSync(join(lakon, 'dist/stale.js')), '`npm pack` did not rebuild dist');
    now = unpack(join(scratch, `lakon-${VERSION}.tgz`), 'now');
    now(['new', 'fresh'], scratch);
  });

  test('an app: what Lakon wrote is renewed, what was edited is left and listed, and twice is once', () => {
    const root = join(scratch, 'app');
    old(['new', 'app'], scratch);
    appendFileSync(join(root, 'src/ui/theme.ts'), '// mine\n');
    unlinkSync(join(root, 'src/ui/toast.tsx'));
    const theirs = read(root, 'src/ui/theme.ts');
    const date = read(root, 'src/ui/date.tsx');
    assert.notEqual(date, read(fresh(), 'src/ui/date.tsx'));

    const said = now(['build'], root);
    assert.match(said, /^.*copied by an older Lakon.*`npx lakon upgrade`.*$/m);
    assert.equal(read(root, 'src/ui/date.tsx'), date, '`build` changed a file without being asked');

    const report = now(['upgrade'], root);
    assert.match(report, /src\/ui\/theme\.ts/);
    assert.match(report, /src\/ui\/toast\.tsx/);
    assert.equal(read(root, 'src/ui/theme.ts'), theirs);
    assert.ok(!existsSync(join(root, 'src/ui/toast.tsx')), 'a file its owner removed stays removed');
    for (const file of ['src/ui/date.tsx', 'src/ui/form.ts', 'src/lakon/runtime.tsx', 'src/lakon/pure.ts', 'src/shared/api.ts', 'SPEC.md', 'APP.md']) {
      assert.equal(read(root, file), read(fresh(), file), file);
    }
    assert.ok(read(root, 'src/shared/api.ts').includes('localhost:3000'));

    const again = now(['upgrade'], root);
    assert.match(again, /Nothing to renew/);
    assert.match(again, /src\/ui\/theme\.ts/);
    assert.equal(read(root, 'src/ui/theme.ts'), theirs);
    assert.doesNotMatch(now(['build'], root), /older Lakon/);
    // The server's runtime, with the website's, is written again by every build.
    assert.equal(read(root, 'server/runtime/index.ts'), read(fresh(), 'server/runtime/index.ts'));
  });

  test('a new project says nothing and has nothing to renew', () => {
    assert.doesNotMatch(now(['build'], fresh()), /older Lakon/);
    const report = now(['upgrade'], fresh());
    assert.match(report, /Nothing to renew/);
    assert.doesNotMatch(report, /Yours|Removed by you|package\.json/);
  });

  test('a website alone', () => {
    old(['new', 'site', '--site'], scratch);
    const root = join(scratch, 'site');
    now(['upgrade'], root);
    assert.equal(read(root, 'SPEC.md'), read(fresh(), 'SPEC.md'));
    assert.ok(!existsSync(join(root, 'src')));
  });

  test('a link is never followed, and a package the new runtime needs is said, not installed', () => {
    old(['new', 'linked'], scratch);
    const root = join(scratch, 'linked');
    const outside = join(scratch, 'outside.tsx');
    writeFileSync(outside, read(root, 'src/ui/date.tsx'));
    const before = readFileSync(outside, 'utf8');
    unlinkSync(join(root, 'src/ui/date.tsx'));
    symlinkSync(outside, join(root, 'src/ui/date.tsx'));
    mkdirSync(join(scratch, 'elsewhere'));
    rmSync(join(root, 'src/shared'), { recursive: true });
    symlinkSync(join(scratch, 'elsewhere'), join(root, 'src/shared'));
    const manifest = JSON.parse(read(root, 'package.json')) as { dependencies: Record<string, string> };
    delete manifest.dependencies['expo-secure-store'];
    writeFileSync(join(root, 'package.json'), JSON.stringify(manifest));

    const report = now(['upgrade'], root);
    assert.equal(readFileSync(outside, 'utf8'), before);
    assert.ok(!existsSync(join(scratch, 'elsewhere/api.ts')));
    assert.match(report, /A link[^\n]*\n(  [^\n]*\n)*?  src\/ui\/date\.tsx/);
    assert.match(report, /expo-secure-store/);
    assert.equal(read(root, 'package.json'), JSON.stringify(manifest));
  });
});

test('what was recorded is renewed unless edited, and what was removed stays removed', () => {
  const root = join(scratch, 'recorded');
  mkdirSync(root);
  const before = new Map([['kept.ts', 'one\n'], ['mine.ts', 'one\n'], ['gone.ts', 'one\n']]);
  apply(root, '9.0.0', before, plan(root, before));
  writeFileSync(join(root, 'mine.ts'), 'edited\n');
  unlinkSync(join(root, 'gone.ts'));
  // Line ends changed by a tool that keeps the project are not an edit.
  writeFileSync(join(root, 'kept.ts'), 'one\r\n');

  const after = new Map([['kept.ts', 'two\n'], ['mine.ts', 'two\n'], ['gone.ts', 'two\n'], ['src/new.ts', 'two\n']]);
  const found = plan(root, after);
  assert.deepEqual(found, { renew: ['kept.ts'], add: ['src/new.ts'], edited: ['mine.ts'], removed: ['gone.ts'], linked: [] });
  apply(root, '9.1.0', after, found);
  assert.deepEqual([read(root, 'kept.ts'), read(root, 'mine.ts'), read(root, 'src/new.ts'), existsSync(join(root, 'gone.ts'))], ['two\n', 'edited\n', 'two\n', false]);
  assert.deepEqual(plan(root, after), { renew: [], add: [], edited: ['mine.ts'], removed: ['gone.ts'], linked: [] });
});
