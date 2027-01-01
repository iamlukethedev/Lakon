// One test per finding of the independent review, numbered as in that list.
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { callCustomer, config, orders } from '../example/orders.ts';
import { sqlite } from '../db.ts';
import { createApp, flow, issueToken, route, t, table, type Step, type Steps } from '../index.ts';
import * as outbound from '../outbound.ts';
import * as auth from '../auth.ts';
import { SECRET, start, tempDir, type Harness } from './helpers.ts';

const items = table('items', { status: t.choice('open', 'shipped') });
const mail = (step: Steps<any>, subject: string, options?: { retry?: number; onFail?: Step[] }) =>
  step.email(() => ({ to: 'a@b.co', subject, body: 'b' }), options);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const statuses = (h: Harness) => h.app.runs().map((run) => run.status);
/** Holds the write lock from another connection, as another process would. */
function lock(path: string) {
  const other = new sqlite.DatabaseSync(path);
  other.exec('BEGIN IMMEDIATE');
  return () => {
    other.exec('ROLLBACK');
    other.close();
  };
}

describe('1. retry is a real bound', () => {
  it('a process dying in every attempt sends at most twice, then runs on fail', async () => {
    const temp = tempDir();
    const record = join(temp.dir, 'record.txt');
    const run = () =>
      new Promise<number | null>((done) =>
        fork(join(import.meta.dirname, 'child.ts'), [temp.db, record, 'explode'], { silent: true }).on('exit', done),
      );
    const codes: (number | null)[] = [];
    for (let i = 0; i < 5; i++) codes.push(await run());
    assert.deepEqual(codes, [1, 1, 0, 0, 0]);
    assert.equal(readFileSync(record, 'utf8'), 'boom\nboom\n');
    const marks = new sqlite.DatabaseSync(temp.db);
    assert.match(String(marks.prepare('SELECT data FROM t_marks').get()!.data), /gave up/);
    marks.close();
    temp.remove();
  });

  it('an error that cannot be printed does not send again', async () => {
    let sends = 0;
    const work = flow('work', {}, (step) => [mail(step, 'x')]);
    const h = await start({
      flows: [work],
      sendEmail: () => {
        if (++sends < 5) throw Object.create(null);
      },
    });
    h.app.data((d) => d.run(work, {}));
    await h.app.tick();
    assert.equal(sends, 1);
    assert.deepEqual(statuses(h), ['failed']);
    await h.close();
  });

  it('a locked database after a send repeats the recording, not the send', async () => {
    let sends = 0;
    let unlock: (() => void) | undefined;
    let db = '';
    const work = flow('work', {}, (step) => [mail(step, 'x')]);
    const h = await start({
      flows: [work],
      busyMs: 20,
      sendEmail: () => {
        if (++sends === 1) unlock = lock(db);
      },
    });
    db = h.db;
    h.app.data((d) => d.run(work, {}));
    const ticking = h.app.tick();
    await pause(150);
    unlock!();
    await ticking;
    h.clock.now += 60_000;
    await h.app.tick();
    assert.equal(sends, 1);
    assert.deepEqual(statuses(h), ['done']);
    await h.close();
  });
});

describe('2. a changed flow does not continue', () => {
  async function restarted(before: ReturnType<typeof flow<any>>, later: ReturnType<typeof flow<any>>) {
    const h = await start({ tables: [items], flows: [before] });
    h.app.data((d) => {
      const item = d.add(items, { status: 'open' });
      d.run(before, { order: item, n: 1 });
    });
    await h.app.tick();
    await h.app.close();
    const next = await start({ db: h.db, tables: [items], flows: [later] });
    next.clock.now = h.clock.now + 3_600_000;
    await next.app.tick();
    const [run] = next.app.runs();
    const sent = next.app.outbox().length;
    await next.close();
    await h.close();
    return { status: run!.status, error: run!.error, sent, logs: next.logs.join('\n') };
  }
  const base = { order: items, n: t.number() };
  const make = (params: any, url = 'https://a.example/', role = 'boss', version?: string) =>
    flow('w', params, (step) => [step.wait('1h'), mail(step, 'x'), step.when(() => false, [step.post(url, () => ({})), step.ask(role, () => '?')])],
      version ? { version } : {});

  for (const [what, later] of [
    ['a renamed parameter', make({ item: items, n: t.number() })],
    ['another parameter type', make({ order: items, n: t.text() })],
    ['another URL', make(base, 'https://b.example/')],
    ['another role', make(base, 'https://a.example/', 'clerk')],
  ] as const) {
    it(what, async () => {
      const result = await restarted(make(base), later);
      assert.equal(result.status, 'failed');
      assert.match(result.error!, /changed/);
      assert.match(result.logs, /changed/);
      assert.equal(result.sent, 0);
    });
  }

  it('a new version stamp, when only the code differs', async () => {
    const result = await restarted(make(base, undefined, undefined, 'a1'), make(base, undefined, undefined, 'b2'));
    assert.equal(result.status, 'failed');
    assert.equal(result.sent, 0);
    assert.equal((await restarted(make(base, undefined, undefined, 'a1'), make(base, undefined, undefined, 'a1'))).status, 'done');
  });
});

describe('3. bounds that name other fields', () => {
  it('are checked whatever the declaration order, and wait for missing or bad fields', async () => {
    const h = await start({
      routes: [
        route('POST', '/dates', { allow: 'anyone', input: { end: t.date().min((e) => e.values.start as string), start: t.date().min('2026-01-01') } }, (c) => c.inputs),
        route('POST', '/total', { allow: 'anyone', input: { total: t.number().max((e) => (e.values.a as number) + 1), a: t.number() } }, (c) => c.inputs),
        route('POST', '/maybe', {
          allow: 'anyone',
          input: { end: t.date().optional().min((e) => new Date(e.values.start as string).toISOString().slice(0, 10)), start: t.date().optional() },
        }, (c) => c.inputs),
      ],
    });
    const post = async (path: string, body: unknown) => {
      const reply = await h.call('POST', path, { body });
      return [reply.status, Object.keys(reply.body.fields ?? {})];
    };
    assert.deepEqual(await post('/dates', { end: '2026-02-01', start: '2026-06-01' }), [400, ['end']]);
    assert.deepEqual(await post('/total', { total: 5, a: 'zz' }), [400, ['a']]);
    assert.deepEqual(await post('/total', { total: 5 }), [400, ['a']]);
    assert.deepEqual(await post('/maybe', { end: '2026-01-01' }), [200, []]);
    assert.deepEqual(await post('/maybe', { end: '2026-01-01', start: 'zz' }), [400, ['start']]);
    await h.close();
  });
});

describe('4. stored rows against the current types', () => {
  it('refuses to start, naming the rows', async () => {
    const v1 = table('c', { name: t.text(), when: t.text().optional() });
    const h = await start({ tables: [v1] });
    const ids = h.app.data((d) => Array.from({ length: 30 }, () => d.add(v1, { name: 'a', when: 'soon' }).id));
    await h.app.close();
    const open = (next: ReturnType<typeof table>) => () =>
      createApp({ db: h.db, tables: [next], auth: { secret: SECRET }, pollMs: 0 });
    assert.throws(open(table('c', { name: t.text(), email: t.email() })), (error: Error) => {
      assert.ok(error.message.includes(`c ${ids[0]} email`), error.message);
      assert.match(error.message, /and 20 more/);
      return true;
    });
    assert.throws(open(table('c', { name: t.number() })), /name/);
    assert.throws(open(table('c', { name: t.text(), when: t.date().optional() })), /when/);
    await h.close();
  });

  it('fills missing optional and defaulted fields, and null on a defaulted one', async () => {
    const v1 = table('c', { name: t.text(), n: t.number().optional() });
    const h = await start({ tables: [v1] });
    const id = h.app.data((d) => d.add(v1, { name: 'a' }).id);
    await h.app.close();
    const v2 = table('c', { name: t.text(), n: t.number().default(4), extra: t.text().optional(), tags: t.list(t.text()).default([]) });
    const next = await start({ db: h.db, tables: [v2] });
    next.app.data((d) => {
      assert.deepEqual(d.get(v2, id), { id, name: 'a', n: 4, extra: null, tags: [] });
      assert.equal(d.add(v2, { name: 'b', n: null as unknown as number, tags: [] }).n, 4);
      assert.equal(d.set(v2, d.load(v2, id), { n: null as unknown as number }).n, 4);
    });
    await next.close();
    await h.close();
  });
});

it('5. a default is a fresh value for every request', async () => {
  const h = await start({
    routes: [route('POST', '/d', { allow: 'anyone', input: { tags: t.list(t.text()).default([]) } }, (c) => {
      c.inputs.tags.push('x');
      return c.inputs.tags;
    })],
  });
  await h.call('POST', '/d');
  assert.deepEqual((await h.call('POST', '/d')).body, ['x']);
  await h.close();
});

it('a date and time that leaves the four-digit years is refused', async () => {
  const h = await start({ routes: [route('POST', '/d', { allow: 'anyone', input: { d: t.dateTime() } }, (c) => c.inputs)] });
  assert.equal((await h.call('POST', '/d', { body: { d: '9999-12-31T23:59-23:59' } })).status, 400);
  await h.close();
});

it('close is not held open by a request that was in flight', async () => {
  let go!: () => void;
  const h = await start({
    auth: () => new Promise((done) => (go = () => done({ id: 'a', role: 'b' }))),
    routes: [route('GET', '/a', { allow: 'signedIn' }, () => 1)],
  });
  const reply = fetch(`${h.url}/_api/a`).then((r) => r.status);
  await pause(50);
  const began = Date.now();
  const closing = h.app.close();
  await pause(20);
  go();
  await reply;
  await closing;
  assert.ok(Date.now() - began < 1000, `took ${Date.now() - began} ms`);
  await h.close();
});

describe('6. another writer holding the lock', () => {
  it('GETs and health answer at once; writes give up quickly with 503', async () => {
    const h = await start({
      tables: [items],
      routes: [
        route('GET', '/i', { allow: 'anyone' }, (c) => c.list(items)),
        route('POST', '/i', { allow: 'anyone' }, (c) => c.add(items, { status: 'open' })),
        route('GET', '/write', { allow: 'anyone' }, (c) => c.add(items, { status: 'open' })),
      ],
    });
    const unlock = lock(h.db);
    let began = Date.now();
    assert.equal((await h.call('GET', '/i')).status, 200);
    assert.equal((await h.call('GET', '/_health')).status, 200);
    assert.ok(Date.now() - began < 300, 'reads waited');
    began = Date.now();
    const busy = await h.call('POST', '/i');
    assert.equal(busy.status, 503);
    assert.equal(busy.headers.get('retry-after'), '1');
    assert.ok(Date.now() - began < 2000);
    unlock();
    assert.equal((await h.call('GET', '/write')).status, 500);
    assert.ok(h.logs.some((line) => line.includes('GET handlers cannot change data')));
    assert.deepEqual((await h.call('GET', '/i')).body, []);
    await h.close();
  });
});

describe('7. slots', () => {
  it('a finished run frees its slot at once', async () => {
    const work = flow('w', {}, (step) => [step.do(() => {})]);
    const h = await start({ flows: [work], pollMs: 1000, clock: Date.now });
    const began = Date.now();
    h.app.data((d) => {
      for (let i = 0; i < 60; i++) d.run(work, {});
    });
    while (statuses(h).includes('active') && Date.now() - began < 5000) await pause(20);
    assert.ok(Date.now() - began < 2000, `took ${Date.now() - began} ms`);
    await h.close();
  });

  it('a hung flow does not starve another', async () => {
    const slow = flow('slow', {}, (step) => [step.post('https://x.example/', () => ({}))]);
    const fast = flow('fast', {}, (step) => [step.do(() => {})]);
    const h = await start({ flows: [slow, fast], pollMs: 50, clock: Date.now, timeoutMs: 1500, transport: () => new Promise(() => {}) });
    h.app.data((d) => {
      for (let i = 0; i < 24; i++) d.run(slow, {});
    });
    await pause(100);
    const began = Date.now();
    h.app.data((d) => d.run(fast, {}));
    while (h.app.runs().some((run) => run.flow === 'fast' && run.status === 'active') && Date.now() - began < 5000) await pause(20);
    assert.ok(Date.now() - began < 700, `waited ${Date.now() - began} ms`);
    await h.close();
  });
});

describe('8. 2xx headers are success', () => {
  const temp = tempDir();
  let server: ReturnType<typeof createServer>;
  let base = '';
  let ca = '';
  let calls = 0;
  before(async () => {
    const key = join(temp.dir, 'k.pem');
    const cert = join(temp.dir, 'c.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    ca = readFileSync(cert, 'utf8');
    server = createServer({ key: readFileSync(key), cert: ca }, (request, response) => {
      calls++;
      request.resume();
      response.writeHead(request.url === '/500' ? 500 : 200);
      // A body that never ends.
      response.write('x');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    base = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => {
    server.closeAllConnections();
    server.close();
    temp.remove();
  });

  it('does not wait for the body, and sends once', async () => {
    const transport = outbound.makeTransport({ ca });
    const work = flow('w', {}, (step) => [step.post(`${base}/stall`, () => ({}), { retry: 3 })]);
    const h = await start({ flows: [work], transport, timeoutMs: 1000 });
    h.app.data((d) => d.run(work, {}));
    await h.app.tick();
    assert.equal(calls, 1);
    assert.deepEqual(statuses(h), ['done']);
    await assert.rejects(outbound.post(`${base}/500`, '{}', 'k', { transport, timeoutMs: 1000 }), /answered 500/);
    await h.close();
  });
});

describe('9. dev mode is only for this machine', () => {
  it('refuses anything that came through a proxy', async () => {
    const h = await start({ ...config, auth: { dev: true } });
    const signed = { 'x-user': 'u', 'x-role': 'staff' };
    for (const header of ['forwarded', 'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'via', 'x-real-ip']) {
      const reply = await h.call('GET', '/orders', { role: null, headers: { ...signed, [header]: '203.0.113.9' } });
      assert.equal(reply.status, 403, header);
    }
    assert.equal((await h.call('GET', '/orders', { role: null, headers: signed })).status, 200);
    for (const address of ['127.0.0.1', '127.8.8.8', '::1', '::ffff:127.0.0.1']) assert.equal(auth.isLoopback(address), true, address);
    for (const address of ['10.0.0.1', '203.0.113.9', '::ffff:10.0.0.1', '127.evil', undefined]) assert.equal(auth.isLoopback(address), false, address);
    await h.close();
  });
});

it('10. runs of a flow that is gone are failed at startup and their questions close', async () => {
  const work = flow('gone', {}, (step) => [step.ask('staff', () => 'ok?'), mail(step, 'x')]);
  const h = await start({ flows: [work] });
  h.app.data((d) => d.run(work, {}));
  await h.app.tick();
  const [ask] = (await h.call('GET', '/_asks')).body;
  await h.app.close();
  const next = await start({ db: h.db });
  assert.deepEqual(statuses(next), ['failed']);
  assert.match(next.logs.join('\n'), /gone/);
  assert.deepEqual((await next.call('GET', '/_asks')).body, []);
  assert.equal((await next.call('POST', `/_asks/${ask.id}`, { body: { answer: 'yes' } })).status, 409);
  await next.close();
  await h.close();
});

it('11. only global unicast addresses pass', () => {
  for (const ip of ['::ffff:0:127.0.0.1', '64:ff9b:1::7f00:1', '2001:0:7f00:1::', '100::1', '2001:db8::1', '192.0.2.1',
    '198.51.100.1', '203.0.113.1', '192.88.99.1', 'fe80::1%lo0', '2606:4700::1%lo0', '::127.0.0.1', '5f00::1', '3fff::1', '4000::1']) {
    assert.equal(outbound.isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['1.1.1.1', '2606:4700::1111', '2a00:1450::1', '::ffff:1.1.1.1']) assert.equal(outbound.isPrivateAddress(ip), false, ip);
});

describe('12. small things', () => {
  let h: Harness;
  before(async () => {
    h = await start({
      tables: [items],
      routes: [
        route('POST', '/email', { allow: 'anyone', input: { e: t.email() } }, (c) => c.inputs),
        route('GET', '/n', { allow: 'anyone', input: { n: t.number() } }, (c) => c.inputs),
        route('POST', '/nan', { allow: 'anyone' }, () => ({ avg: 0 / 0 })),
        route('GET', '/inf', { allow: 'anyone' }, () => [1 / 0]),
      ],
    });
  });
  after(() => h.close());

  it('email addresses without control characters', async () => {
    for (const e of ['a\u0000b@x.co', 'a\u001b[31m@x.co', 'a@b..co', 'a\u007f@b.co']) {
      assert.equal((await h.call('POST', '/email', { body: { e } })).status, 400, JSON.stringify(e));
    }
  });

  it('plain decimals in queries', async () => {
    for (const n of ['0x10', '1e3', '0b1', '+1', 'Infinity', '1.']) assert.equal((await h.call('GET', `/n?n=${encodeURIComponent(n)}`)).status, 400, n);
    assert.equal((await h.call('GET', '/n?n=-1.5')).body.n, -1.5);
  });

  it('no non-finite numbers in replies or storage', async () => {
    assert.equal((await h.call('POST', '/nan')).status, 500);
    assert.equal((await h.call('GET', '/inf')).status, 500);
    assert.ok(h.logs.some((line) => line.includes('not a finite number')));
    const work = flow('w', {}, (step) => [step.let('x', () => 0 / 0, (step) => [step.do(() => {})])]);
    const other = await start({ flows: [work] });
    other.app.data((d) => d.run(work, {}));
    await other.app.tick();
    assert.deepEqual(statuses(other), ['failed']);
    await other.close();
  });

  it('a run that ends done carries no old error', async () => {
    let sends = 0;
    const work = flow('w', {}, (step) => [mail(step, 'x', { retry: 2 })]);
    const other = await start({
      flows: [work],
      sendEmail: () => {
        if (!sends++) throw new Error('boom');
      },
    });
    other.app.data((d) => d.run(work, {}));
    await other.app.tick();
    other.clock.now += 5000;
    await other.app.tick();
    assert.deepEqual(other.app.runs().map((r) => [r.status, r.error]), [['done', null]]);
    await other.close();
  });

  it('HEAD answers like GET, without a body', async () => {
    const reply = await fetch(`${h.url}/_api/n?n=1`, { method: 'HEAD' });
    assert.equal(reply.status, 200);
    assert.equal((await fetch(`${h.url}/_health`, { method: 'HEAD' })).status, 200);
  });

  it('a bodiless POST needs the JSON type when auth is custom', async () => {
    const other = await start({
      tables: [items],
      auth: () => ({ id: 'a', role: 'b' }),
      routes: [route('POST', '/a', { allow: 'signedIn' }, (c) => c.add(items, { status: 'open' }))],
    });
    assert.equal((await other.call('POST', '/a', { role: null, headers: { 'content-type': 'text/plain' } })).status, 400);
    assert.equal((await other.call('POST', '/a', { role: null })).status, 400);
    assert.equal((await other.call('POST', '/a', { role: null, headers: { 'content-type': 'application/json' } })).status, 200);
    await other.close();
  });

  it('token lifetimes are finite', () => {
    for (const expiresIn of [Infinity, NaN, -1]) {
      assert.throws(() => issueToken({ id: 'a', role: 'b' }, { expiresIn, secret: SECRET }), /lifetime/);
    }
  });

  it('generator and async functions are refused', () => {
    for (const handler of [function* () {}, async () => 1, async function* () {}]) {
      assert.throws(() => route('POST', '/a', { allow: 'anyone' }, handler), /synchronous/);
    }
    assert.throws(() => flow('w', {}, (step) => [step.do(function* () {} as unknown as () => void)]), /synchronous/);
    assert.throws(() => flow('w', {}, (step) => [step.email((async () => ({ to: '', subject: '', body: '' })) as never)]), /synchronous/);
  });
});

describe('13. for re-checks its condition', () => {
  const shipped = (item: { status: string }) => item.status === 'shipped';
  async function loop(steps: (step: Steps<{ o: { id: string; status: 'open' | 'shipped' } }>) => Step[]) {
    const tidy = flow('tidy', {}, (step) => [
      step.each('o', items, (_, d) => d.list(items).filter(shipped), steps, shipped),
    ]);
    const h = await start({ tables: [items], flows: [tidy] });
    const ids = h.app.data((d) => {
      d.run(tidy, {});
      return [d.add(items, { status: 'shipped' }).id, d.add(items, { status: 'shipped' }).id];
    });
    const reopen = (id: string) => h.app.data((d) => void d.set(items, d.load(items, id), { status: 'open' }));
    const left = () => h.app.data((d) => d.list(items).map((i) => i.id));
    const later = async () => {
      h.clock.now += 3_600_000;
      await h.app.tick();
    };
    return { h, ids, reopen, left, later };
  }

  it('before an item starts', async () => {
    const l = await loop((step) => [step.wait('1h'), step.do(({ o }, d) => d.remove(items, o))]);
    await l.h.app.tick();
    l.reopen(l.ids[1]!);
    await l.later();
    await l.later();
    await l.later();
    assert.deepEqual(l.left(), [l.ids[1]]);
    assert.deepEqual(statuses(l.h), ['done']);
    await l.h.close();
  });

  it('in the transaction of the item’s first database step', async () => {
    const l = await loop((step) => [step.wait('1h'), step.do(({ o }, d) => d.remove(items, o))]);
    await l.h.app.tick();
    l.reopen(l.ids[0]!);
    await l.later();
    await l.later();
    assert.deepEqual(l.left(), [l.ids[0]]);
    await l.h.close();
  });

  it('but not again once the item’s own changes are made', async () => {
    const l = await loop((step) => [
      step.do(({ o }, d) => void d.set(items, o, { status: 'open' })),
      step.wait('1h'),
      step.do(({ o }, d) => d.remove(items, o)),
    ]);
    await l.h.app.tick();
    await l.later();
    await l.later();
    assert.deepEqual(l.left(), []);
    await l.h.close();
  });
});

it('14. finished history is pruned in batches after 30 days', async () => {
  const work = flow('w', {}, (step) => [mail(step, 'x')]);
  const asking = flow('a', {}, (step) => [step.ask('staff', () => '?')]);
  const h = await start({ flows: [work, asking] });
  h.app.data((d) => {
    d.run(asking, {});
    for (let i = 0; i < 250; i++) d.run(work, {});
  });
  await h.app.tick();
  h.clock.now += 29 * 86_400_000;
  await h.app.tick();
  assert.equal(h.app.runs().length, 251);
  h.clock.now += 2 * 86_400_000;
  await h.app.tick();
  assert.equal(h.app.runs().length, 151);
  await h.app.tick();
  await h.app.tick();
  assert.deepEqual(statuses(h), ['asking']);
  assert.equal(h.app.outbox().length, 0);
  assert.equal(h.app.steps(h.app.runs()[0]!.id).length, 1);
  await h.close();
});

it('15. a loop costs the same per row however long it is, even when it waits at every row', async () => {
  const time = async (rows: number) => {
    const tidy = flow('tidy', {}, (step) => [
      step.each('o', items, (_, d) => d.list(items), (step) => [step.wait('1s'), step.do(() => {})]),
    ]);
    const h = await start({ tables: [items], flows: [tidy] });
    h.app.data((d) => {
      for (let i = 0; i < rows; i++) d.add(items, { status: 'open' });
      d.run(tidy, {});
    });
    // CPU time: what grows with the list is work, and waiting for a busy disk would only add noise.
    const began = process.cpuUsage();
    for (let i = 0; i <= rows; i++) {
      await h.app.tick();
      h.clock.now += 1000;
    }
    const used = process.cpuUsage(began);
    const took = (used.user + used.system) / 1000;
    assert.deepEqual(statuses(h), ['done']);
    await h.close();
    return took / rows;
  };
  await time(100);
  const short = await time(150);
  const long = await time(1500);
  assert.ok(long < short * 2.5, `${short.toFixed(3)} ms per row, then ${long.toFixed(3)}`);
});

it('16. the example decides and changes in one transaction', async () => {
  for (const [status, called] of [['shipped', true], ['open', null]] as const) {
    const h = await start(config);
    const order = h.app.data((d) => {
      const order = d.add(orders, { email: 'a@b.co', status: 'shipped', createdAt: d.now });
      d.run(callCustomer, { order });
      return order;
    });
    await h.app.tick();
    // Changed while the question was open.
    h.app.data((d) => void d.set(orders, d.load(orders, order.id), { status }));
    const [ask] = (await h.call('GET', '/_asks', { role: 'dispatcher' })).body;
    await h.call('POST', `/_asks/${ask.id}`, { role: 'dispatcher', body: { answer: 'yes' } });
    await h.app.tick();
    assert.equal(h.app.data((d) => d.load(orders, order.id).called), called);
    await h.close();
  }
});

it('17. one row is one object within a request', async () => {
  const h = await start({ tables: [items] });
  h.app.data((d) => {
    const added = d.add(items, { status: 'open' });
    const a = d.load(items, added.id);
    const b = d.load(items, added.id);
    assert.equal(a, b);
    assert.equal(d.list(items)[0], a);
    assert.equal(a, added);
    d.set(items, { ...a }, { status: 'shipped' });
    assert.equal(b.status, 'shipped');
    d.remove(items, a);
    assert.equal(d.get(items, added.id), null);
  });
  await h.close();
});

it('dev mode refusals also cover raw requests', async () => {
  const h = await start({ auth: { dev: true } });
  const reply = await new Promise<string>((done) => {
    const socket = connect(Number(new URL(h.url).port), '127.0.0.1', () =>
      socket.write('GET /_health HTTP/1.1\r\nhost: localhost\r\nX-Forwarded-For: 1.2.3.4\r\nconnection: close\r\n\r\n'));
    let text = '';
    socket.on('data', (chunk) => (text += chunk));
    socket.on('end', () => done(text));
  });
  assert.match(reply, /^HTTP\/1\.1 403/);
  await h.close();
});
