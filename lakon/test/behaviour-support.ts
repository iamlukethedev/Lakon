// One-line programs, their diagnostics, and their servers run over HTTP.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

import { compile } from '../src/compile.ts';
import { sharedRuntime, writeServer } from './server-support.ts';
import { UNSAFE } from './support.ts';

export const scratch = mkdtempSync(join(tmpdir(), 'lakon-behaviour-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const shared = sharedRuntime(scratch);
/** Client files to type-check, all at once at the end: each run of tsc reads the whole app. */
export const checks = new Map<string, Map<string, string>>();

export const source = (text: string, file = 'a.lakon') => ({ file, text });
export const found = (text: string) => compile([source(text)]).diagnostics.map((d) => `${d.line} ${d.code} ${d.message}`);

export function clean(text: string) {
  const result = compile([source(text)]);
  assert.deepEqual(result.diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`), []);
  for (const content of [...result.files.values(), ...result.server.values()]) assert.doesNotMatch(content, UNSAFE);
  return result;
}

/** Exactly one error, on the line marked `#!`. */
export function one(text: string, code: string, says: RegExp) {
  const all = found(text);
  assert.equal(all.length, 1, all.join('\n') || 'no diagnostics');
  const line = text.split('\n').findIndex((row) => row.includes('#!')) + 1;
  assert.ok(all[0]!.startsWith(`${line} ${code} `), all[0]);
  assert.match(all[0]!, says);
}

export type Call = (method: string, path: string, body?: unknown, role?: string) => Promise<{ status: number; body: any }>;

/** Builds a program's server, runs it with a clock the test moves, and calls it as a role. */
export async function serving(name: string, text: string, work: (call: Call, pass: (ms: number) => Promise<void>) => Promise<void>) {
  const { server } = clean(text);
  const folder = join(scratch, name);
  writeServer(folder, shared, server);
  const { config } = await import(join(folder, 'main.ts'));
  const runtime = await import(join(folder, 'runtime/index.ts'));
  const clock = { now: Date.parse('2026-05-01T01:00:00Z') };
  const app = runtime.createApp({ ...config, db: join(folder, 'test.db'), auth: { dev: true }, devHeaders: true, openWrites: false, clock: () => clock.now, pollMs: 0, log: () => {} });
  const { url } = await app.listen(0);
  const call: Call = async (method, path, body, role) => {
    const headers: Record<string, string> = body === undefined ? {} : { 'content-type': 'application/json' };
    // `role`, or `role/id` for the person with that row.
    const [kind, id] = (role ?? '').split('/');
    if (kind) Object.assign(headers, { 'x-user': id ?? `${kind}-1`, 'x-role': kind });
    const reply = await fetch(`${url}/_api${path}`, { method, headers, body: body === undefined ? null : JSON.stringify(body) });
    const read = await reply.text();
    return { status: reply.status, body: read ? JSON.parse(read) : undefined };
  };
  try {
    await work(call, async (ms) => {
      clock.now += ms;
      await app.tick();
    });
  } finally {
    await app.close();
  }
}
