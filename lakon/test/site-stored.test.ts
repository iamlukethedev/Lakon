// Compiled sites against stored values that are huge, empty or broken: one of them never takes a page down.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';

import * as pure from '../../app/src/lakon/pure.ts';
import { compile } from '../src/compile.ts';
import { sharedRuntime, writeServer } from './server-support.ts';

const temp = mkdtempSync(join(tmpdir(), 'lakon-stored-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const shared = sharedRuntime(temp);

const SOURCE = `site "Wall"
  url "https://wall.example"

type Note
  id: Id
  name: Text
  stars: Number
  cost: Money?
  due: Date

table notes: Note

api GET /notes
  allow anyone
  return notes

api POST /notes
  allow anyone
  input name: Text
  input stars: Number
  input cost: Money?
  add n: Note = {name: name, stars: stars, cost: cost, due: today}
  return n

page Home at "/"
  title "Wall"
  data notes: [Note] = GET /notes
  list n in notes
    text n.name
    text n.due + (n.stars * 1d) as date
    list i in range(1, n.stars)
      text "star"
`;

type Run = { at: string; said: () => string };
/** Builds the source, runs it as production would, and stops it when the test is done. */
async function served(name: string, work: (run: Run, db: () => DatabaseSync) => Promise<void>, before?: (db: string) => void): Promise<void> {
  const folder = join(temp, name);
  const built = compile([{ file: 'a.lakon', text: SOURCE }]);
  assert.deepEqual(built.diagnostics, []);
  writeServer(folder, shared, built.server);
  const file = join(folder, 'app.db');
  before?.(file);
  const child = spawn(process.execPath, ['--experimental-strip-types', 'main.ts'], { cwd: folder, env: { ...process.env, PORT: '0', DB: file, LAKON_SECRET: 'a'.repeat(40), NODE_NO_WARNINGS: '1' } });
  let said = '';
  child.stderr.on('data', (chunk) => (said += chunk));
  try {
    const at = await new Promise<string>((done, fail) => {
      let out = '';
      child.stdout.on('data', (chunk) => {
        const found = /Listening on (http:\/\/[^\s,]+)/.exec((out += chunk));
        if (found) done(found[1]!);
      });
      child.on('exit', () => fail(new Error(`The server stopped: ${said}`)));
    });
    await work({ at, said: () => said }, () => new DatabaseSync(file));
  } finally {
    child.removeAllListeners('exit');
    child.kill('SIGKILL');
  }
}

const post = (at: string, body: unknown) => fetch(`${at}/_api/notes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const count = (text: string, part: string) => text.split(part).length - 1;

test('a huge number leaves out what cannot be drawn, not the page', () =>
  served('huge', async ({ at, said }) => {
    assert.equal((await post(at, { name: 'far', stars: 1e300 })).status, 200);
    assert.equal((await post(at, { name: 'near', stars: 2 })).status, 200);
    const reply = await fetch(`${at}/`);
    const html = await reply.text();
    assert.equal(reply.status, 200, said());
    assert.match(html, /near/);
    assert.ok(count(html, '>star<') <= 5000 && html.length < 2_000_000, String(html.length));
    assert.match(said(), /range/);
    assert.match(said(), /out of range/);
  }));

test('many rows of many items make a page of a bounded size', () =>
  served('many', async ({ at, said }) => {
    for (let i = 0; i < 40; i++) await post(at, { name: `row${i}`, stars: 10_000 });
    const html = await (await fetch(`${at}/`)).text();
    assert.ok(count(html, '<li>') <= 5000 && html.length < 6_000_000, `${count(html, '<li>')} ${html.length}`);
    assert.match(said(), /items/);
  }));

test('a money amount past counting is refused, not a fault', () =>
  served('money', async ({ at }) => {
    for (const cost of [-1e308, 1e308, 1e17]) assert.equal((await post(at, { name: 'x', stars: 1, cost })).status, 400, String(cost));
  }));

test('a row that cannot be read is left out of every page and list, and said once', () =>
  served('broken', async ({ at, said }, db) => {
    await post(at, { name: 'good', stars: 1 });
    const open = db();
    for (const [id, data] of [['a', 'not json'], ['b', 'null'], ['c', '{"name":5,"stars":"many","due":"2026-01-01"}']]) open.prepare('insert into t_notes(id,data) values(?,?)').run(id!, data!);
    open.close();
    for (const path of ['/', '/llms.txt', '/sitemap.xml', '/_api/notes']) assert.equal((await fetch(at + path)).status, 200, `${path} ${said()}`);
    assert.match(await (await fetch(`${at}/`)).text(), /good/);
    assert.equal(count(said(), 'notes a'), 1, said());
  }));

test('a stored row that is null is named at the start, not a crash', async () => {
  const before = (file: string) => {
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE t_notes (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    db.prepare('insert into t_notes(id,data) values(?,?)').run('n', 'null');
    db.close();
  };
  await assert.rejects(served('null', async () => {}, before), /Stored rows do not match[\s\S]*notes n/);
});

test('the database and the files beside it are its owner’s alone', () =>
  served('mode', async ({ at }) => {
    await post(at, { name: 'x', stars: 1 });
    for (const end of ['', '-wal', '-shm']) assert.equal(statSync(join(temp, 'mode', `app.db${end}`)).mode & 0o077, 0, end);
  }));

test('a database left open to others is closed to them at the start', () =>
  served(
    'tighten',
    async () => assert.equal(statSync(join(temp, 'tighten', 'app.db')).mode & 0o077, 0),
    (file) => {
      new DatabaseSync(file).close();
      chmodSync(file, 0o644);
    },
  ));

test('a shifted date that leaves the calendar is nothing on a page, and a fault off it', () => {
  // A screen draws what comes out, as it did; the server refuses to store it.
  assert.equal(typeof pure.shiftDays('2026-01-01', 1e300), 'string');
  assert.equal(typeof pure.shiftMonths('2026-01-01', 1e9), 'string');
  assert.throws(() => pure.shiftTime('2026-01-01', 1e300), pure.RangeTooLong);
  const hook = Symbol.for('lakon.page');
  const said: string[] = [];
  (globalThis as any)[hook] = (line: string) => said.push(line);
  try {
    assert.equal(pure.shiftDays('2026-01-01', 1e300), '');
    assert.equal(pure.shiftTime('2026-01-01T10:00:00.000Z', -1e300), '');
    assert.equal(pure.shiftMonths('2026-01-01', 1e9), '');
    assert.equal(pure.rangeOf(1, 1e300).length, 10_000);
    assert.equal(said.length, 4);
  } finally {
    delete (globalThis as any)[hook];
  }
});

test('sortBy works each key out once, and only when it is needed', () => {
  let read = 0;
  const list = Array.from({ length: 1000 }, (_, i) => ({ a: (i * 7919) % 1000, b: i }));
  const sorted = pure.sortBy(list, [(x) => (read++, x.a % 10), (x) => (read++, x.b)], [true, false]);
  assert.ok(read <= 2000, String(read));
  assert.equal(sorted[0]!.a % 10, 9);
});

test('matching gives what a filter by the same field would, also after a change', () => {
  const values = ['a', 'b', null, undefined, 0, -0, 1, NaN, '1', true] as unknown[];
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const writes = Symbol.for('lakon.writes');
  for (let round = 0; round < 200; round++) {
    const list = Array.from({ length: next(30) }, (_, i) => ({ i, by: values[next(values.length)], other: next(3) }));
    if (list.length) list.push(list[0]!);
    const same = () => {
      for (const value of [...values, 'none such']) assert.deepEqual(pure.matching(list, 'by', value), list.filter((x) => pure.eq(x.by, value)), String(value));
      for (const value of [0, 1, 2]) assert.deepEqual(pure.matching(list, 'other', value), list.filter((x) => pure.eq(x.other, value)));
    };
    same();
    if (!list.length) continue;
    list[next(list.length)]!.by = values[next(values.length)];
    (globalThis as any)[writes] = ((globalThis as any)[writes] ?? 0) + 1;
    same();
  }
});
