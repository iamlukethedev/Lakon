import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { config, orders } from '../example/orders.ts';
import { flow, route, t, table, type Config, type Data, type Flow, type SendEmail, type Step, type Steps } from '../index.ts';
import { start, type Harness } from './helpers.ts';

const items = table('items', { name: t.text() });
const log = table('log', { text: t.text() });

/** Runs one flow over one item and returns the harness. */
async function running(steps: (step: Steps<{ item: { id: string; name: string }; label: string }>) => Step[], extra: Partial<Config> = {}) {
  const work = flow('work', { item: items, label: t.text() }, steps);
  const h = await start({ tables: [items, log], flows: [work], ...extra });
  const item = h.app.data((d) => {
    const item = d.add(items, { name: 'one' });
    d.run(work, { item, label: 'L' });
    return item;
  });
  return { h, item };
}
const lines = (h: Harness) => h.app.data((d) => d.list(log).map((l) => l.text));
const status = (h: Harness) => h.app.runs()[0]!.status;
const note = (step: Steps<any>, text: string) => step.do((_, d) => void d.add(log, { text }));

describe('flows', () => {
  it('the example: ship, wait, email, on fail ask, answer', async () => {
    const sent: string[] = [];
    let broken = true;
    const h = await start({
      ...config,
      sendEmail: (mail) => {
        sent.push(mail.key);
        if (broken) throw new Error('smtp down');
      },
    });
    const made = await h.call('POST', '/orders', { body: { email: 'a@b.co' } });
    assert.equal((await h.call('POST', `/orders/${made.body.id}/ship`, { role: 'staff' })).status, 403);
    const shipped = await h.call('POST', `/orders/${made.body.id}/ship`, { role: 'dispatcher' });
    assert.equal(shipped.body.status, 'shipped');
    assert.equal((await h.call('POST', `/orders/${made.body.id}/ship`, { role: 'admin' })).status, 409);

    await h.app.tick();
    assert.equal(sent.length, 0);
    h.clock.now += 9 * 60_000;
    await h.app.tick();
    assert.equal(sent.length, 0);
    h.clock.now += 60_000;
    await h.app.tick();
    assert.equal(sent.length, 1);
    // retry 3 means three more attempts, after 1s, 2s, 4s.
    for (const wait of [1000, 2000, 4000]) {
      h.clock.now += wait - 1;
      await h.app.tick();
      const count: number = sent.length;
      h.clock.now += 1;
      await h.app.tick();
      assert.equal(sent.length, count + 1);
    }
    assert.equal(new Set(sent).size, 1);
    assert.equal(sent.length, 4);
    const [notify, call] = h.app.runs();
    assert.deepEqual([notify!.flow, notify!.status, call!.flow, call!.status], ['notify', 'done', 'callCustomer', 'asking']);
    assert.equal(notify!.error, null);
    assert.match(h.app.steps(notify!.id)[1]!.error!, /smtp down/);
    assert.deepEqual(h.app.steps(notify!.id).map((s) => [s.kind, s.status]), [['wait', 'done'], ['email', 'failed'], ['do', 'done']]);

    assert.deepEqual((await h.call('GET', '/_asks', { role: 'staff' })).body, []);
    assert.equal((await h.call('GET', '/_asks', { role: null })).status, 401);
    const asks = (await h.call('GET', '/_asks', { role: 'dispatcher' })).body;
    assert.equal(asks[0].question, 'Email failed. Have you called a@b.co?');
    const answer = (role: string, body: unknown) => h.call('POST', `/_asks/${asks[0].id}`, { role, body });
    assert.equal((await answer('staff', { answer: 'yes' })).status, 403);
    assert.equal((await answer('dispatcher', { answer: 'maybe' })).status, 400);
    assert.equal((await answer('dispatcher', { answer: 'yes' })).status, 204);
    assert.equal((await answer('dispatcher', { answer: 'yes' })).status, 409);
    await h.app.tick();
    assert.equal(h.app.runs()[1]!.status, 'done');
    assert.equal(h.app.data((d) => d.get(orders, made.body.id))!.called, true);
    broken = false;
    await h.close();
  });

  it('the default sender only writes to the log and the outbox', async () => {
    const { h } = await running((step) => [step.email(({ item }) => ({ to: 'x@y.co', subject: `Hi\r\nBcc: z@z.co`, body: item.name }))]);
    await h.app.tick();
    assert.equal(h.app.outbox().length, 1);
    assert.equal(h.app.outbox()[0]!.subject, 'Hi Bcc: z@z.co');
    assert.ok(h.logs.some((l) => l.includes('kept in outbox')));
    await h.close();
  });

  it('no stops the flow', async () => {
    const { h } = await running((step) => [step.ask('boss', () => 'Go?'), note(step, 'after')]);
    await h.app.tick();
    const [ask] = (await h.call('GET', '/_asks', { role: 'boss' })).body;
    await h.call('POST', `/_asks/${ask.id}`, { role: 'boss', body: { answer: 'no' } });
    await h.app.tick();
    assert.equal(status(h), 'stopped');
    assert.deepEqual(lines(h), []);
    assert.deepEqual((await h.call('GET', '/_asks', { role: 'boss' })).body, []);
    await h.close();
  });

  it('reads the item again at each step and stops when it is gone', async () => {
    const steps = (step: Steps<any>) => [
      step.do(({ item }, d) => void d.add(log, { text: item.name })),
      step.wait('1s'),
      step.do(({ item }, d) => void d.add(log, { text: item.name })),
    ];
    const first = await running(steps);
    await first.h.app.tick();
    first.h.app.data((d) => d.set(items, first.item, { name: 'two' }));
    first.h.clock.now += 1000;
    await first.h.app.tick();
    assert.deepEqual(lines(first.h), ['one', 'two']);
    await first.h.close();

    const second = await running(steps);
    await second.h.app.tick();
    second.h.app.data((d) => d.remove(items, second.item));
    second.h.clock.now += 1000;
    await second.h.app.tick();
    assert.equal(status(second.h), 'stopped');
    assert.deepEqual(lines(second.h), ['one']);
    await second.h.close();
  });

  it('records when, let and for decisions', async () => {
    let flag = true;
    const { h } = await running((step) => [
      step.let('started', (_, d) => d.now, (step) => [
        step.when(() => flag, [note(step, 'yes'), step.wait('1m'), note(step, 'still yes')]),
        step.when(() => !flag, [note(step, 'no')]),
        step.values('n', () => ['a', 'b'], (step) => [step.do(({ n, started }, d) => void d.add(log, { text: `${n} ${started}` }))]),
      ]),
    ]);
    const began = new Date(h.clock.now).toISOString();
    await h.app.tick();
    flag = false;
    h.clock.now += 60_000;
    await h.app.tick();
    // The first `when` keeps its decision; the second is decided when reached.
    assert.deepEqual(lines(h), ['yes', 'still yes', 'no', `a ${began}`, `b ${began}`]);
    await h.close();
  });

  it('for over rows: added rows are not picked up, removed rows are skipped', async () => {
    const { h } = await running((step) => [
      step.each('row', items, (_, d) => d.list(items), (step) => [
        step.wait('1s'),
        step.do(({ row }, d) => {
          d.add(log, { text: row.name });
          d.remove(items, row);
        }),
        note(step, 'unreachable after remove'),
      ]),
      note(step, 'end'),
    ]);
    const extra = h.app.data((d) => [d.add(items, { name: 'two' }), d.add(items, { name: 'three' })]);
    await h.app.tick();
    h.app.data((d) => d.add(items, { name: 'late' }));
    h.app.data((d) => d.remove(items, extra[0]!));
    for (let i = 0; i < 5; i++) {
      h.clock.now += 1000;
      await h.app.tick();
    }
    // Only a step that reads a removed item is affected; `note` reads none. The removed `two` got no turn.
    assert.deepEqual(lines(h), ['one', 'unreachable after remove', 'three', 'unreachable after remove', 'end']);
    assert.equal(status(h), 'done');
    await h.close();
  });

  it('a failing database step rolls back, retries, then stops the flow', async () => {
    let attempts = 0;
    const { h } = await running((step) => [
      step.do((_, d) => {
        attempts++;
        d.add(log, { text: 'partial' });
        throw new Error('bad step');
      }, { retry: 1 }),
      note(step, 'never'),
    ]);
    await h.app.tick();
    h.clock.now += 1000;
    await h.app.tick();
    h.clock.now += 100_000;
    await h.app.tick();
    assert.equal(attempts, 2);
    assert.equal(status(h), 'failed');
    assert.deepEqual(lines(h), []);
    const [run] = h.app.runs();
    assert.deepEqual(h.app.steps(run!.id).map((s) => [s.status, s.attempts, s.error]), [['failed', 2, 'bad step']]);
    await h.close();
  });

  it('the message is fixed at the first attempt', async () => {
    const bodies: string[] = [];
    let body = 'first';
    let ready = false;
    const send: SendEmail = (mail) => {
      bodies.push(mail.body);
      if (bodies.length < 2) throw new Error('down');
    };
    const { h } = await running((step) => [
      step.email(() => {
        if (!ready) throw new Error('not ready');
        return { to: 'a@b.co', subject: 's', body };
      }, { retry: 5 }),
    ], { sendEmail: send });
    await h.app.tick();
    ready = true;
    h.clock.now += 1000;
    await h.app.tick();
    body = 'second';
    h.clock.now += 2000;
    await h.app.tick();
    assert.deepEqual(bodies, ['first', 'first']);
    assert.equal(status(h), 'done');
    await h.close();
  });

  it('a sender that never answers times out', async () => {
    const { h } = await running((step) => [step.email(() => ({ to: 'a@b.co', subject: 's', body: 'b' }))],
      { sendEmail: () => new Promise(() => {}), timeoutMs: 50 });
    await h.app.tick();
    assert.equal(status(h), 'failed');
    assert.match(h.app.runs()[0]!.error!, /timed out/);
    await h.close();
  });

  it('a pending wait and a pending question survive a restart', async () => {
    const work = flow('work', {}, (step) => [step.wait('1h'), step.ask('boss', () => 'Go?'), note(step, 'done')]);
    const app = { tables: [log], flows: [work] };
    const first = await start(app);
    first.app.data((d) => d.run(work, {}));
    await first.app.tick();
    await first.app.close();

    const second = await start({ ...app, db: first.db });
    await second.app.tick();
    assert.equal(second.app.steps(second.app.runs()[0]!.id)[0]!.status, 'waiting');
    second.clock.now += 3_600_000;
    await second.app.tick();
    await second.app.close();

    const third = await start({ ...app, db: first.db });
    const [ask] = (await third.call('GET', '/_asks', { role: 'boss' })).body;
    await third.call('POST', `/_asks/${ask.id}`, { role: 'boss', body: { answer: 'yes' } });
    await third.app.tick();
    assert.deepEqual(lines(third), ['done']);
    await third.close();
    await second.close();
    await first.close();
  });

  it('refuses to continue into a changed flow', async () => {
    const before = flow('work', {}, (step) => [step.wait('1s')]);
    const h = await start({ flows: [before] });
    h.app.data((d) => d.run(before, {}));
    await h.app.tick();
    await h.app.close();
    const after = flow('work', {}, (step) => [step.wait('1s'), step.wait('1s')]);
    const next = await start({ db: h.db, flows: [after] });
    next.clock.now = h.clock.now + 5000;
    await next.app.tick();
    assert.equal(next.app.runs()[0]!.status, 'failed');
    assert.match(next.app.runs()[0]!.error!, /changed/);
    await next.close();
    await h.close();
  });

  it('every: on time, without doubling or catching up', async () => {
    const h = await start(config);
    const hour = 3_600_000;
    await h.app.tick();
    assert.equal(h.app.runs().length, 0);
    const order = h.app.data((d) => d.add(orders, { email: 'a@b.co', status: 'shipped', createdAt: d.now }));
    h.clock.now += 24 * hour;
    await h.app.tick();
    assert.equal(h.app.runs().length, 1);
    assert.equal(h.app.data((d) => d.get(orders, order.id)), null);
    h.clock.now += 24 * 10 * hour;
    await h.app.tick();
    await h.app.tick();
    assert.equal(h.app.runs().length, 2);
    await h.close();
  });

  it('a flow start from a request runs without tick when polling is on', async () => {
    const quick = flow('quick', {}, (step) => [note(step, 'ran')]);
    const h = await start({
      tables: [log], flows: [quick], pollMs: 60_000,
      routes: [route('POST', '/go', { allow: 'anyone' }, (ctx) => ctx.run(quick, {}))],
    });
    await h.call('POST', '/go');
    for (let i = 0; i < 100 && !lines(h).length; i++) await new Promise((done) => setTimeout(done, 10));
    assert.deepEqual(lines(h), ['ran']);
    await h.close();
  });

  it('close waits for the step in progress and records it', async () => {
    let release!: () => void;
    let entered!: () => void;
    const inside = new Promise<void>((done) => (entered = done));
    const work = flow('slow', {}, (step) => [step.email(() => ({ to: 'a@b.co', subject: 's', body: 'b' })), step.wait('1s')]);
    const h = await start({ flows: [work], sendEmail: () => new Promise<void>((done) => ((release = done), entered())) });
    h.app.data((d) => d.run(work, {}));
    const ticking = h.app.tick();
    await inside;
    let closed = false;
    const closing = h.app.close().then(() => (closed = true));
    await new Promise((done) => setTimeout(done, 30));
    assert.equal(closed, false);
    release();
    await closing;
    await ticking;
    const again = await start({ db: h.db, flows: [work] });
    assert.deepEqual(again.app.steps(again.app.runs()[0]!.id).map((s) => s.status), ['done']);
    await again.close();
    await h.close();
  });
});

describe('a row removed as its flow is run', () => {
  type Item = { id: string; name: string };
  const passed = async (work: ReturnType<typeof flow<any>>, more: Flow<any>[], step: (d: Data, item: Item) => void) => {
    const h = await start({ tables: [items, log], flows: [work, ...more] });
    h.app.data((d) => d.add(items, { name: 'one' }));
    h.app.data((d) => step(d, d.list(items)[0]!));
    for (let i = 0; i < 3; i++) await h.app.tick();
    return h;
  };
  const work = flow('work', { item: items }, (step) => [step.wait('1s'), step.do(({ item }, d) => void d.add(log, { text: item.name }))]);

  it('reads what it held, removed before the run or after it', async () => {
    for (const step of [
      (d: Data, item: Item) => {
        d.run(work, { item });
        d.set(items, item, { name: 'two' });
        d.remove(items, item.id);
      },
      (d: Data, item: Item) => {
        d.remove(items, item);
        d.run(work, { item });
      },
    ]) {
      const h = await passed(work, [], step);
      h.clock.now += 2000;
      await h.app.tick();
      assert.match(lines(h)[0]!, /^(one|two)$/);
      assert.equal(status(h), 'done');
      await h.close();
    }
  });

  it('can hand it to another flow', async () => {
    const after = flow('after', { item: items }, (step) => [step.do(({ item }, d) => void d.add(log, { text: `then ${item.name}` }))]);
    const first = flow('first', { item: items }, (step) => [step.do(({ item }, d) => d.run(after, { item }))]);
    const h = await passed(first, [after], (d, item) => {
      d.run(first, { item });
      d.remove(items, item);
    });
    assert.deepEqual(lines(h), ['then one']);
    await h.close();
  });

  it('a row removed later, by another request, still stops the flow', async () => {
    const h = await passed(work, [], (d, item) => d.run(work, { item }));
    h.app.data((d) => d.remove(items, d.list(items)[0]!));
    h.clock.now += 2000;
    await h.app.tick();
    assert.deepEqual(lines(h), []);
    assert.equal(status(h), 'stopped');
    await h.close();
  });
});
