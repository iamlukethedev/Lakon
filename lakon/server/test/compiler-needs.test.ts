// What the compiler needs from the runtime, per lakon/SPEC.md.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { flow, roundMoney, route, table, t, type Config } from '../index.ts';
import { start } from './helpers.ts';

const notes = table('notes', { text: t.text(), at: t.dateTime().optional() });
const prices = table('prices', { price: t.money(), list: t.list(t.money()), email: t.email().optional() });

async function run(flows: Config['flows'], extra: Partial<Config> = {}) {
  const sent: { to: string; subject: string }[] = [];
  const h = await start({ tables: [notes, prices], flows: flows!, backoffMs: 1, sendEmail: (m) => void sent.push(m), ...extra });
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await h.app.tick();
      h.clock.now += 10;
    }
  };
  const texts = () => h.app.data((d) => d.list(notes).map((n) => n.text));
  return { h, sent, settle, texts };
}

describe('1. min and max of a date and time', () => {
  it('compare instants against a DateTime and local days against a Date', async () => {
    const routes = [
      route('POST', '/instant', { allow: 'anyone', input: { at: t.dateTime().min(({ now }) => now).max('2026-05-01T15:00:00Z') } }, () => true),
      route('POST', '/day', { allow: 'anyone', input: { at: t.dateTime().min(({ today }) => today) } }, () => true),
    ];
    const h = await start({ routes });
    const post = async (path: string, at: string) => (await h.call('POST', path, { body: { at } })).status;
    // The clock is at noon UTC on 2026-05-01.
    assert.equal(await post('/instant', '2026-05-01T11:59:00Z'), 400);
    assert.equal(await post('/instant', '2026-05-01T12:00:00Z'), 200);
    assert.equal(await post('/instant', '2026-05-01T16:00:00+01:00'), 200);
    assert.equal(await post('/instant', '2026-05-01T15:00:01Z'), 400);
    const midnight = new Date(h.clock.now);
    midnight.setHours(0, 0, 0, 0);
    assert.equal(await post('/day', midnight.toISOString()), 200);
    assert.equal(await post('/day', new Date(midnight.getTime() - 1000).toISOString()), 400);
    await h.close();
  });
});

describe('2. a failure inside a for ends that item only', () => {
  const each = flow('each', {}, (step) => [
    step.each('n', notes, (_, data) => data.list(notes), (step) => [
      step.email(({ n }) => ({ to: (n as { text: string }).text, subject: 's', body: 'b' }), { retry: 1 }),
      step.do(({ n }, data) => void data.set(notes, n as never, { text: 'sent' })),
    ]),
    step.do((_, data) => void data.add(notes, { text: 'after' })),
  ]);

  it('the others run, the run is done, and the failure is kept and logged', async () => {
    const a = await run([each]);
    a.h.app.data((d) => {
      for (const text of ['a@x.co', 'bad', 'c@x.co']) d.add(notes, { text });
      d.run(each, {});
    });
    await a.settle();
    assert.deepEqual(a.sent.map((m) => m.to), ['a@x.co', 'c@x.co']);
    assert.deepEqual(a.texts(), ['sent', 'bad', 'sent', 'after']);
    const [only] = a.h.app.runs();
    assert.equal(only!.status, 'done');
    assert.match(only!.error!, /1 item failed.*Not an email address/);
    assert.equal(a.h.app.steps(only!.id).filter((s) => s.status === 'failed').length, 1);
    assert.match(a.h.logs.join('\n'), /Not an email address/);
    await a.h.close();
  });

  it('also over values, in a database step, a condition and an inner loop', async () => {
    const boom = (value: unknown) => {
      if (value === 2) throw new Error('two');
    };
    const values = flow('values', {}, (step) => [
      step.values('i', () => [1, 2, 3], (step) => [
        step.values('j', () => [1, 2], (step) => [
          step.do(({ i, j }, data) => {
            if (i === 2) boom(j);
            data.add(notes, { text: `${String(i)}.${String(j)}` });
          }),
        ]),
      ]),
    ]);
    const guarded = flow('guarded', {}, (step) => [
      step.each('n', notes, (_, data) => data.list(notes), (step) => [step.do(({ n }, data) => data.remove(notes, n as never))],
        (n) => (boom(n.text === 'b' ? 2 : 0), true)),
    ]);
    const a = await run([values, guarded]);
    a.h.app.data((d) => d.run(values, {}));
    await a.settle();
    assert.deepEqual(a.texts(), ['1.1', '1.2', '2.1', '3.1', '3.2']);
    a.h.app.data((d) => {
      for (const n of d.list(notes)) d.remove(notes, n);
      for (const text of ['a', 'b', 'c']) d.add(notes, { text });
      d.run(guarded, {});
    });
    await a.settle();
    assert.deepEqual(a.texts(), ['b']);
    assert.deepEqual(a.h.app.runs().map((r) => r.status), ['done', 'done']);
    await a.h.close();
  });

  it('outside a for the flow still fails', async () => {
    const plain = flow('plain', {}, (step) => [step.email(() => ({ to: 'bad', subject: 's', body: 'b' }))]);
    const a = await run([plain]);
    a.h.app.data((d) => d.run(plain, {}));
    await a.settle();
    assert.equal(a.h.app.runs()[0]!.status, 'failed');
    await a.h.close();
  });
});

describe('3 and 4. money and email are kept in one form', () => {
  it('rounds half away from zero', () => {
    const cases = [[1.005, 1.01], [-1.005, -1.01], [2.675, 2.68], [0.1 + 0.2, 0.3], [1.0049, 1], [-0.001, 0], [12.35 * 3, 37.05], [1234567890.125, 1234567890.13], [12345678901234.56, 12345678901234.56], [90000000000000.07, 90000000000000.07]] as const;
    for (const [value, rounded] of cases) assert.ok(Object.is(roundMoney(value), rounded), `${value} gave ${roundMoney(value)}`);
  });

  it('on input, query, storage and flow arguments', async (context) => {
    const seen: unknown[] = [];
    const work = flow('work', { amount: t.money() }, (step) => [step.do(({ amount }) => void seen.push(amount))]);
    const routes = [
      route('POST', '/a', { allow: 'anyone', input: { price: t.money().max(1.01), email: t.email() } }, (ctx) => ctx.inputs),
      route('GET', '/q', { allow: 'anyone', input: { price: t.money() } }, (ctx) => ctx.inputs),
    ];
    const a = await run([work], { routes });
    context.after(() => a.h.close());
    // What is sent is refused when it has part of a penny, before `max` is looked at; what code writes is rounded.
    for (const price of [1.005, 0.009, 10000.004, 0.0000000001, 0.1200000001]) {
      const refused = await a.h.call('POST', '/a', { body: { price, email: 'ann@example.co' } });
      assert.deepEqual([refused.status, refused.body], [400, { error: 'Invalid input', fields: { price: 'At most 2 decimal places' } }]);
    }
    assert.equal((await a.h.call('GET', '/q?price=2.675')).status, 400);
    const reply = await a.h.call('POST', '/a', { body: { price: 0.1 + 0.2, email: '  Ann@EXAMPLE.co ' } });
    assert.deepEqual(reply.body, { price: 0.3, email: 'ann@example.co' });
    assert.deepEqual((await a.h.call('GET', '/q?price=2.68')).body, { price: 2.68 });
    a.h.app.data((d) => {
      const row = d.add(prices, { price: 1.005, list: [0.125, 3], email: ' Bo@X.co ' });
      assert.deepEqual([row.price, row.list, row.email], [1.01, [0.13, 3], 'bo@x.co']);
      d.set(prices, row, { price: row.price * 1.5, email: 'CY@X.co' });
      assert.deepEqual([row.price, row.email], [1.52, 'cy@x.co']);
      assert.deepEqual(d.load(prices, row.id), row);
      d.run(work, { amount: 0.005 });
    });
    await a.settle();
    assert.deepEqual(seen, [0.01]);
  });
});

describe('5. step.load', () => {
  const build = (when?: () => boolean) =>
    flow('load', { id: t.text() }, (step) => [
      step.load('n', notes, ({ id }) => id as string, (step) => [
        step.wait('1s'),
        step.do(({ n }, data) => void data.add(notes, { text: `saw ${(n as { text: string }).text}` })),
      ], when ? { when } : {}),
    ]);

  it('reads the row live', async () => {
    const f = build();
    const a = await run([f]);
    const row = a.h.app.data((d) => d.add(notes, { text: 'one' }));
    a.h.app.data((d) => d.run(f, { id: row.id }));
    await a.settle();
    a.h.app.data((d) => void d.set(notes, d.load(notes, row.id), { text: 'two' }));
    a.h.clock.now += 2000;
    await a.settle();
    assert.deepEqual(a.texts(), ['two', 'saw two']);
    await a.h.close();
  });

  it('a missing row stops the flow, at once and later', async () => {
    const f = build();
    const a = await run([f]);
    const row = a.h.app.data((d) => d.add(notes, { text: 'one' }));
    a.h.app.data((d) => d.run(f, { id: 'nope' }));
    await a.settle();
    assert.deepEqual(a.h.app.runs().map((r) => r.status), ['stopped']);
    assert.equal(a.h.app.steps(a.h.app.runs()[0]!.id).length, 0);
    a.h.app.data((d) => d.run(f, { id: row.id }));
    await a.settle();
    a.h.app.data((d) => d.remove(notes, row));
    a.h.clock.now += 2000;
    await a.settle();
    assert.deepEqual(a.h.app.runs().map((r) => r.status), ['stopped', 'stopped']);
    await a.h.close();
  });

  it('in a loop it moves on; with a false condition nothing is loaded and unrelated steps run', async () => {
    const loop = flow('loop', {}, (step) => [
      step.values('id', (_, data) => ['nope', data.list(notes)[0]!.id], (step) => [
        step.load('n', notes, ({ id }) => id as string, (step) => [
          step.do((vars, data) => void data.add(notes, { text: `got ${(vars.n as { text: string }).text}` })),
        ]),
      ]),
    ]);
    const skipped = flow('skipped', {}, (step) => [
      step.load('n', notes, () => 'nope', (step) => [step.do((_, data) => void data.add(notes, { text: 'ran' }))], { when: () => false }),
    ]);
    const a = await run([loop, skipped]);
    a.h.app.data((d) => {
      d.add(notes, { text: 'one' });
      d.run(loop, {});
    });
    await a.settle();
    a.h.app.data((d) => d.run(skipped, {}));
    await a.settle();
    assert.deepEqual(a.texts(), ['one', 'got one', 'ran']);
    assert.deepEqual(a.h.app.runs().map((r) => r.status), ['done', 'done']);
    await a.h.close();
  });
});

describe('6. an add that did not happen', () => {
  it('stops nothing that does not read the row', async () => {
    const f = flow('f', {}, (step) => [
      step.values('i', () => [1, 2], (step) => [
        step.add('made', notes, () => ({ text: 'made' }), (step) => [
          step.wait('1s'),
          step.email(({ i }) => ({ to: `p${String(i)}@x.co`, subject: 's', body: 'b' })),
          step.do(({ i }, data) => void data.add(notes, { text: `done ${String(i)}` })),
        ], { when: () => false }),
      ]),
      step.do((_, data) => void data.add(notes, { text: 'end' })),
    ]);
    const a = await run([f]);
    a.h.app.data((d) => d.run(f, {}));
    await a.settle();
    for (let i = 0; i < 3; i++) {
      a.h.clock.now += 2000;
      await a.settle();
    }
    assert.deepEqual(a.texts(), ['done 1', 'done 2', 'end']);
    assert.equal(a.sent.length, 2);
    await a.h.close();
  });
});

describe('7. optional query inputs', () => {
  it('absent or empty is null', async () => {
    const input = {
      choice: t.choice('a', 'b').optional(), n: t.number().optional(), m: t.money().optional(), d: t.date().optional(),
      at: t.dateTime().optional(), flag: t.bool().optional(), text: t.text().optional(),
    };
    const routes = [route('GET', '/q', { allow: 'anyone', input }, (ctx) => ctx.inputs)];
    const h = await start({ routes });
    const nulls = Object.fromEntries(Object.keys(input).map((key) => [key, null]));
    assert.deepEqual((await h.call('GET', '/q')).body, nulls);
    assert.deepEqual((await h.call('GET', '/q?choice=&n=&m=&d=&at=&flag=&text=')).body, nulls);
    await h.close();
  });
});
