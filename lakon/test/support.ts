// Compiling small programs and type-checking what comes out.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { Diagnostic } from '../src/diagnostics.ts';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('..', import.meta.url));
export const app = join(root, '../app');

/**
 * Writes each project's output beside the app's generated screens and type-checks them together. Only those
 * files and what they import are checked, so test files running at once do not see each other's.
 */
/** What no report may do, whatever was written. */
export function reportsWell(sources: { file: string; text: string }[], diagnostics: Diagnostic[]): void {
  const shown = new Set<string>();
  for (const { file, line, column, length, message, expected } of diagnostics) {
    const written = sources.find((s) => s.file === file)?.text.split('\n')[line - 1]?.slice(column - 1, column - 1 + length);
    assert.ok(!written || !expected?.includes(written), `the refused \`${written}\` is offered again: ${message}`);
    assert.doesNotMatch(message, /\((user|anyone)\)/);
    const key = `${file}:${line}:${column} ${message}`;
    assert.ok(!shown.has(key), `reported twice: ${key}`);
    shown.add(key);
  }
}

export function typecheck(projects: Map<string, Map<string, string>>): void {
  const made: string[] = [];
  const include: string[] = [];
  for (const [name, files] of projects) {
    const folder = join(app, `src/lakon/_check_${process.pid}_${name}`);
    mkdirSync(folder, { recursive: true });
    made.push(folder);
    for (const [file, content] of files) {
      // A custom component is stubbed inside the folder, where no other run can take it away.
      const own = content.replaceAll("from '../components/", "from './components/");
      writeFileSync(join(folder, file), own);
      include.push(join(folder, file));
      for (const [, component] of own.matchAll(/from '\.\/components\/(\w+)'/g)) {
        mkdirSync(join(folder, 'components'), { recursive: true });
        writeFileSync(join(folder, 'components', `${component}.tsx`), 'export default function Stub(_props: Record<string, unknown>) {\n  return null;\n}\n');
      }
    }
  }
  const config = join(app, `tsconfig._check_${process.pid}.json`);
  made.push(config);
  // The one declaration Expo would write beside the app.
  const env = join(app, `tsconfig._check_${process.pid}.d.ts`);
  made.push(env);
  writeFileSync(env, '/// <reference types="expo/types" />\n');
  writeFileSync(config, JSON.stringify({ extends: './tsconfig.json', include: [env, ...include] }));
  try {
    const checked = spawnSync(process.execPath, [join(app, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', config], { cwd: app, encoding: 'utf8' });
    assert.equal(checked.status, 0, checked.stdout.slice(0, 4000));
  } finally {
    for (const path of made) rmSync(path, { recursive: true, force: true });
  }
}

export const UNSAFE = /(:|\bas|<)\s*any\b|\bany\[\]|@ts-|eslint-disable/;
