import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
// Server programs shared by the tests, and building one into a folder that runs.
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { supportFiles } from '../src/support-files.ts';

export const SPEC_TYPES = `type Order
  id: Id
  email: Email
  notes: Text?
  status: open | shipped
  createdAt: DateTime
  called: Bool?
`;

/** The API and flow examples of SPEC.md, read from it so they cannot drift. */
export const SPEC_PROGRAM = [...readFileSync(new URL('../SPEC.md', import.meta.url), 'utf8').matchAll(/```[^\n]*\n([\s\S]*?)```/g)]
  .map((found) => found[1]!)
  .filter((block) => /^(table|api|flow) /m.test(block))
  .join('\n');

/** One copy of the runtime, linked into every built server, so that it is read and checked once. */
export function sharedRuntime(folder: string): string {
  const shared = join(folder, 'shared');
  for (const [name, content] of supportFiles()) {
    mkdirSync(dirname(join(shared, name)), { recursive: true });
    writeFileSync(join(shared, name), content);
  }
  return shared;
}

export function writeServer(folder: string, shared: string, server: Map<string, string>): void {
  mkdirSync(folder, { recursive: true });
  for (const [name, content] of server) writeFileSync(join(folder, name), content);
  for (const name of ['runtime', 'pure.ts', 'palette.ts', 'format.ts', 'package.json']) symlinkSync(join(shared, name), join(folder, name));
}

export const lakon = fileURLToPath(new URL('..', import.meta.url));

/** Servers checked by one `tsc`: more need gigabytes, and a small machine kills it. */
const PART = 30;

/** Strict `tsc` over servers written into folders of `folder`, a part at a time. */
export function typecheckServers(folder: string, names: string[]): void {
  for (let from = 0; from < names.length; from += PART) {
    const include = names.slice(from, from + PART).map((name) => `${name}/**/*.ts`);
    const config = { extends: join(lakon, 'tsconfig.json'), compilerOptions: { typeRoots: [join(lakon, '../app/node_modules/@types')] }, include };
    writeFileSync(join(folder, 'tsconfig.json'), JSON.stringify(config));
    const run = spawnSync(process.execPath, [join(lakon, '../app/node_modules/typescript/bin/tsc'), '-p', join(folder, 'tsconfig.json')], { encoding: 'utf8' });
    assert.equal(run.signal, null, `tsc was stopped by ${run.signal}, not by a type error: out of memory? ${run.stderr.slice(-500)}`);
    assert.equal(run.status, 0, run.stdout.slice(0, 3000));
  }
}

const USERS = `app "Test"
  users accounts: Account
#home

type Account
  id: Id
  email: Email
  role: admin | staff | dispatcher | agent

table accounts: Account
`;

/** Roles need sign-in: a program that declares none is given it, in a file of its own so lines stay put. */
export function withUsers<T extends { file: string; text: string }>(sources: T[]): (T | { file: string; text: string })[] {
  if (sources.some((source) => /^app /m.test(source.text))) return sources;
  const screen = sources.map((source) => /^screen (\w+)$/m.exec(source.text)?.[1]).find(Boolean);
  return [{ file: 'users.lakon', text: USERS.replace('#home\n', screen ? `  home ${screen}\n` : '') }, ...sources];
}
