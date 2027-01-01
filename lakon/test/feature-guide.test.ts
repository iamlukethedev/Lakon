import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { compile } from '../src/compile.ts';
import { root, typecheck } from './support.ts';

test('spec --feature prints a packaged, working example for an existing app', () => {
  const cli = (...args: string[]) => spawnSync(process.execPath, [join(root, 'src/cli.ts'), 'spec', ...args], { encoding: 'utf8' });
  const result = cli('--feature');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, readFileSync(join(root, 'FEATURE.md'), 'utf8'));
  assert.ok(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).files.includes('FEATURE.md'));
  assert.notEqual(cli('--feature', '--site').status, 0);
  const examples = [...result.stdout.matchAll(/^```lakon\n([\s\S]*?)^```$/gm)];
  assert.equal(examples.length, 1);
  const output = compile([
    { file: 'app.lakon', text: 'app "Inbox"\n  users people: Person\n  home Notes\n\ntype Person\n  id: Id\n  email: Email\n  role: member\n\ntable people: Person\n' },
    { file: 'notes.lakon', text: examples[0]![1]! },
  ]);
  assert.deepEqual(output.diagnostics, []);
  typecheck(new Map([['feature-guide', output.files]]));
});
