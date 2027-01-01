import assert from 'node:assert/strict';
import { fork, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createApp, flow, t, table } from '../index.ts';
import { tempDir } from './helpers.ts';

const script = join(import.meta.dirname, 'child.ts');
const lines = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : []);
const exit = (child: ChildProcess) => new Promise<[number | null, string | null]>((done) => child.on('exit', (code, signal) => done([code, signal])));
const message = (child: ChildProcess) => new Promise((done) => child.once('message', done));

function setup() {
  const temp = tempDir();
  const record = join(temp.dir, 'record.txt');
  const run = (mode: string) => fork(script, [temp.db, record, mode]);
  const marks = () => {
    const shape = table('marks', { text: t.text() });
    // The flow must be registered, or opening the database would fail its unfinished runs.
    const work = flow('work', { n: t.number() }, (step) => [step.wait('1s')]);
    const app = createApp({ db: temp.db, tables: [shape], flows: [work], auth: { secret: 'x'.repeat(32) }, pollMs: 0 });
    const result = { marks: app.data((d) => d.list(shape).map((m) => m.text)), runs: app.runs(), app };
    return app.close().then(() => result);
  };
  return { temp, record, run, marks };
}

async function killAt(mode: string) {
  const s = setup();
  const first = s.run(mode);
  await message(first);
  const gone = exit(first);
  first.kill('SIGKILL');
  assert.equal((await gone)[1], 'SIGKILL');
  const atCrash = lines(s.record);
  assert.deepEqual(await exit(s.run('resume')), [0, null]);
  const after = await s.marks();
  const record = lines(s.record);
  s.temp.remove();
  return { atCrash, record, ...after };
}

const count = (record: string[], start: string) => record.filter((line) => line.startsWith(start)).length;

describe('crashes', () => {
  it('between steps: finished steps are not repeated', async () => {
    const r = await killAt('die-between');
    assert.equal(r.atCrash.length, 1);
    assert.equal(count(r.record, 'first'), 1);
    assert.equal(count(r.record, 'second'), 1);
    assert.deepEqual(r.marks, ['between', 'end']);
    assert.equal(r.runs[0]!.status, 'done');
  });

  it('inside a database step: its changes vanish and it runs again, once in effect', async () => {
    const r = await killAt('die-in-transaction');
    assert.equal(count(r.record, 'between-ran'), 2);
    assert.equal(count(r.record, 'first'), 1);
    assert.deepEqual(r.marks, ['between', 'end']);
    assert.equal(r.runs[0]!.status, 'done');
  });

  it('inside an external call: it is made again with the same key', async () => {
    const r = await killAt('die-mid-send');
    const second = r.record.filter((line) => line.startsWith('second'));
    assert.equal(second.length, 2);
    assert.equal(second[0], second[1]);
    assert.equal(count(r.record, 'first'), 1);
    assert.deepEqual(r.marks, ['between', 'end']);
  });

  it('SIGTERM finishes the step in progress, records it and exits cleanly, with nothing on stderr', async () => {
    const s = setup();
    const child = spawn(process.execPath, [script, s.temp.db, s.record, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let errors = '';
    child.stderr.on('data', (chunk) => (errors += chunk));
    child.stdout.resume();
    const gone = exit(child);
    while (!lines(s.record).length && child.exitCode === null) await new Promise((done) => setTimeout(done, 10));
    child.kill('SIGTERM');
    assert.deepEqual(await gone, [0, null]);
    assert.equal(errors, '');
    assert.equal(lines(s.record).length, 1);
    const after = await s.marks();
    assert.equal(after.runs[0]!.status, 'active');
    assert.deepEqual(await exit(s.run('resume')), [0, null]);
    assert.equal(count(lines(s.record), 'first'), 1);
    s.temp.remove();
  });

  it('two processes on one database do each step once', async () => {
    const s = setup();
    assert.deepEqual(await exit(s.run('seed')), [0, null]);
    const workers = [s.run('work'), s.run('work')];
    await Promise.all(workers.map(message));
    const exits = workers.map(exit);
    for (const worker of workers) worker.send('go');
    assert.deepEqual(await Promise.all(exits), [[0, null], [0, null]]);
    const record = lines(s.record);
    for (const kind of ['first', 'second', 'between-ran']) assert.equal(count(record, kind), 30, kind);
    assert.equal(new Set(record.filter((l) => l !== 'between-ran')).size, 60);
    const after = await s.marks();
    assert.equal(after.marks.length, 60);
    assert.ok(after.runs.every((run) => run.status === 'done'));
    s.temp.remove();
  });
});
