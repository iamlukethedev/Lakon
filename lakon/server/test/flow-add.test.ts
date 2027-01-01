import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createApp, flow, t, table, type Step, type Steps } from '../index.ts';
import { SECRET, start, tempDir, type Harness } from './helpers.ts';

const items = table('items', { name: t.text(), count: t.number().optional() });
const log = table('log', { text: t.text() });
const lines = (h: Harness) => h.app.data((d) => d.list(log).map((l) => l.text));
const names = (h: Harness) => h.app.data((d) => d.list(items).map((i) => i.name));
const status = (h: Harness) => h.app.runs()[0]!.status;
const note = (step: Steps<any>, text: string) => step.do((_, d) => void d.add(log, { text }));
const read = (step: Steps<any>, name: string) => step.do((vars, d) => void d.add(log, { text: vars[name].name }));

async function running(build: (step: Steps<{}>) => Step[]) {
  const work = flow('work', {}, build);
  const h = await start({ tables: [items, log], flows: [work] });
  h.app.data((d) => d.run(work, {}));
  const later = async () => {
    h.clock.now += 1000;
    await h.app.tick();
  };
  await h.app.tick();
  return { h, later };
}

describe('step.add', () => {
  it('adds a row and binds it, read again at each step', async () => {
    const { h, later } = await running((step) => [
      step.add('item', items, () => ({ name: 'new' }), (step) => [read(step, 'item'), step.wait('1s'), read(step, 'item')]),
      note(step, 'end'),
    ]);
    h.app.data((d) => void d.set(items, d.list(items)[0]!, { name: 'renamed' }));
    await later();
    assert.deepEqual(lines(h), ['new', 'renamed', 'end']);
    assert.deepEqual(names(h), ['renamed']);
    await h.close();
  });

  it('decides its condition in the same transaction; without the row, a step that reads it stops the flow', async () => {
    let decided = 0;
    const { h } = await running((step) => [
      step.add('item', items, () => ({ name: 'never' }), (step) => [note(step, 'unrelated'), read(step, 'item'), note(step, 'after')], {
        when: (_, d) => (decided++, d.list(items).length > 0),
      }),
    ]);
    assert.equal(decided, 1);
    assert.deepEqual([names(h), lines(h), status(h)], [[], ['unrelated'], 'stopped']);
    await h.close();
  });

  it('works inside for, and a failed add can be handled', async () => {
    const { h } = await running((step) => [
      step.values('n', () => ['a', 'b'], (step) => [
        step.add('item', items, ({ n }) => ({ name: n }), (step) => [read(step, 'item')]),
      ]),
      step.add('bad', items, () => ({ name: null as unknown as string }), (step) => [note(step, 'went on')], {
        onFail: [note(step, 'failed')],
      }),
    ]);
    assert.deepEqual([names(h), lines(h), status(h)], [['a', 'b'], ['a', 'b', 'failed', 'went on'], 'done']);
    await h.close();
  });

  it('survives a kill between the add and the next step', async () => {
    const temp = tempDir();
    const record = join(temp.dir, 'record.txt');
    const run = (mode: string) => fork(join(import.meta.dirname, 'add-child.ts'), [temp.db, record, mode]);
    const exit = (child: ChildProcess) => new Promise<[number | null, string | null]>((done) => child.on('exit', (c, s) => done([c, s])));
    const first = run('die');
    await new Promise((done) => first.once('message', done));
    const gone = exit(first);
    first.kill('SIGKILL');
    assert.equal((await gone)[1], 'SIGKILL');
    assert.ok(!existsSync(record));
    assert.deepEqual(await exit(run('resume')), [0, null]);
    const notes = table('notes', { text: t.text() });
    const app = createApp({ db: temp.db, tables: [notes], auth: { secret: SECRET }, pollMs: 0, log: () => {} });
    const rows = app.data((d) => d.list(notes));
    assert.equal(rows.length, 1);
    assert.equal(readFileSync(record, 'utf8'), `made ${rows[0]!.id}\n`);
    await app.close();
    temp.remove();
  });
});

describe('a removed item stops only the steps that read it', () => {
  it('a parameter', async () => {
    const work = flow('work', { item: items }, (step) => [
      step.do(({ item }, d) => d.remove(items, item)),
      step.wait('1s'),
      step.when(() => true, [note(step, 'still here')]),
      read(step, 'item'),
      note(step, 'never'),
    ]);
    const h = await start({ tables: [items, log], flows: [work] });
    h.app.data((d) => d.run(work, { item: d.add(items, { name: 'x' }) }));
    await h.app.tick();
    h.clock.now += 1000;
    await h.app.tick();
    assert.deepEqual([lines(h), status(h)], [['still here'], 'stopped']);
    await h.close();
  });

  it('a for item: the rest runs until one reads it, then the loop moves on', async () => {
    const { h } = await running((step) => [
      step.add('a', items, () => ({ name: 'a' }), (step) => [step.add('b', items, () => ({ name: 'b' }), () => [])]),
      step.each('row', items, (_, d) => d.list(items), (step) => [
        step.do(({ row }, d) => {
          d.add(log, { text: `removing ${row.name}` });
          d.remove(items, row);
        }),
        note(step, 'unrelated'),
        read(step, 'row'),
        note(step, 'never'),
      ]),
      note(step, 'end'),
    ]);
    assert.deepEqual(lines(h), ['removing a', 'unrelated', 'removing b', 'unrelated', 'end']);
    assert.equal(status(h), 'done');
    await h.close();
  });

  it('an item gone before its turn is skipped whole', async () => {
    const { h, later } = await running((step) => [
      step.add('a', items, () => ({ name: 'a' }), (step) => [step.add('b', items, () => ({ name: 'b' }), () => [])]),
      step.each('row', items, (_, d) => d.list(items), (step) => [step.wait('1s'), note(step, 'turn')]),
    ]);
    h.app.data((d) => d.remove(items, d.list(items)[1]!));
    await later();
    await later();
    assert.deepEqual([lines(h), status(h)], [['turn'], 'done']);
    await h.close();
  });

  it('a retry of a message about a removed item is not sent', async () => {
    let sends = 0;
    const work = flow('work', { item: items }, (step) => [
      step.email(({ item }) => ({ to: 'a@b.co', subject: item.name, body: '' }), { retry: 3 }),
    ]);
    const h = await start({
      tables: [items],
      flows: [work],
      sendEmail: () => {
        sends++;
        throw new Error('down');
      },
    });
    const item = h.app.data((d) => {
      const item = d.add(items, { name: 'x' });
      d.run(work, { item });
      return item;
    });
    await h.app.tick();
    h.app.data((d) => d.remove(items, item));
    h.clock.now += 5000;
    await h.app.tick();
    assert.deepEqual([sends, status(h)], [1, 'stopped']);
    await h.close();
  });
});
