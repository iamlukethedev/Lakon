// Generated servers, started and called.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';

import { compile } from '../src/compile.ts';
import { lakon, sharedRuntime, SPEC_PROGRAM, SPEC_TYPES, withUsers, writeServer } from './server-support.ts';

const scratch = mkdtempSync(join(tmpdir(), 'lakon-server-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const shared = sharedRuntime(scratch);
const SECRET = 'test-secret-test-secret-test-secret!';

type Reply = { status: number; body: any };
type Mail = { to: string; subject: string; body: string };

/** Builds the program and runs its server on a free port with a clock the test moves. */
async function start(name: string, sources: { file: string; text: string }[], extra: Record<string, unknown> = {}) {
  const { diagnostics, server } = compile(withUsers(sources));
  assert.deepEqual(diagnostics, []);
  const folder = join(scratch, name);
  writeServer(folder, shared, server);
  const { config } = await import(join(folder, 'main.ts'));
  const runtime = await import(join(folder, 'runtime/index.ts'));
  const tables = await import(join(folder, 'tables.ts'));
  const clock = { now: Date.parse('2026-05-01T01:00:00Z') };
  const mails: Mail[] = [];
  const posts: { url: string; body: any }[] = [];
  const failing = { mail: false, post: false };
  const app = runtime.createApp({
    ...config,
    db: join(folder, 'test.db'),
    // With sign-in, only a signed token names a caller unless a test asks dev mode to believe headers.
    auth: config.users ? { dev: true as const } : { secret: SECRET },
    devHeaders: true,
    clock: () => clock.now,
    pollMs: 0,
    backoffMs: 1000,
    log: () => {},
    sendEmail: (mail: Mail) => {
      if (failing.mail) throw new Error('mail down');
      mails.push(mail);
    },
    transport: async (hop: { url: URL; body: string }) => {
      if (failing.post) return { status: 500 };
      posts.push({ url: hop.url.href, body: JSON.parse(hop.body) });
      return { status: 200 };
    },
    ...extra,
  });
  const { url } = await app.listen(0);
  const call = async (method: string, path: string, role: string | null = 'staff', body?: unknown, user = `${role}-1`): Promise<Reply> => {
    const headers: Record<string, string> = {};
    if (role && config.users) Object.assign(headers, { 'x-user': user, 'x-role': role });
    else if (role) headers.authorization = `Bearer ${runtime.issueToken({ id: user, role }, { secret: SECRET, expiresIn: 3600, now: clock.now })}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${url}/_api${path}`, { method, headers, body: body === undefined ? null : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  };
  const pass = async (ms: number) => {
    clock.now += ms;
    await app.tick();
  };
  return { app, call, clock, pass, mails, posts, failing, tables, url };
}

const SPEC = [
  { file: 'types.lakon', text: SPEC_TYPES },
  { file: 'api.lakon', text: SPEC_PROGRAM },
];

describe('the examples of the spec', () => {
  test('orders: list, filter, create, ship, permissions, and the flows behind them', async () => {
    const s = await start('spec', SPEC);
    try {
      assert.equal((await s.call('GET', '/orders', null)).status, 401);
      assert.equal((await s.call('GET', '/orders', 'dispatcher')).status, 403);
      assert.equal((await s.call('POST', '/orders', 'staff', { email: 'nope' })).status, 400);
      assert.equal((await s.call('POST', '/orders', 'staff', { email: 'a@b.co', notes: 'x'.repeat(501) })).status, 400);
      const first = (await s.call('POST', '/orders', 'staff', { email: 'a@b.co' })).body;
      s.clock.now += 1000;
      const second = (await s.call('POST', '/orders', 'staff', { email: 'c@d.co', notes: ' door ' })).body;
      assert.deepEqual([first.status, first.notes, second.notes], ['open', null, 'door']);

      assert.equal((await s.call('POST', `/orders/${first.id}/ship`, 'staff')).status, 403);
      assert.equal((await s.call('POST', `/orders/nothing/ship`, 'admin')).status, 404);
      assert.equal((await s.call('POST', `/orders/${first.id}/ship`, 'dispatcher')).body.status, 'shipped');
      assert.deepEqual(await s.call('POST', `/orders/${first.id}/ship`, 'admin'), { status: 409, body: { error: 'Order is not open' } });

      const ids = async (query: string) => (await s.call('GET', `/orders${query}`)).body.map((o: any) => o.id);
      assert.deepEqual(await ids(''), [second.id, first.id]);
      assert.deepEqual(await ids('?status=shipped'), [first.id]);
      assert.deepEqual(await ids('?status=open'), [second.id]);

      // notify waits ten minutes, fails to send four times, then hands over to a person.
      s.failing.mail = true;
      await s.pass(0);
      await s.pass(10 * 60_000);
      for (let i = 0; i < 6; i++) await s.pass(60_000);
      const asks = (await s.call('GET', '/_asks', 'dispatcher')).body;
      assert.deepEqual(asks.map((a: any) => a.question), ['Email failed. Have you called a@b.co?']);
      await s.call('POST', `/_asks/${asks[0].id}`, 'dispatcher', { answer: 'yes' });
      await s.pass(0);
      assert.equal((await s.call('GET', '/orders?status=shipped')).body[0].called, true);

      // tidy runs a day after the start and removes shipped orders.
      await s.pass(24 * 3_600_000);
      assert.deepEqual(await ids(''), [second.id]);
    } finally {
      await s.app.close();
    }
  });
});

describe('every statement', () => {
  const source = [{ file: 'server.lakon', text: readFileSync(join(lakon, 'test/fixtures/server.lakon'), 'utf8') }];

  test('inputs, permissions, conditions, filters and rollback', async () => {
    const s = await start('every', source);
    const logs = async () => (await s.call('GET', '/logs', 'admin')).body.map((l: any) => l.text);
    try {
      const made = async (body: object, role = 'staff') => s.call('POST', '/jobs', role, { email: 'a@b.co', tags: [], ...body });
      for (const [bad, field] of [
        [{ title: 'a' }, 'title'],
        [{ title: 'ok', price: 0 }, 'price'],
        [{ title: 'ok', price: 1001 }, 'price'],
        [{ title: 'ok', due: '2026-04-30' }, 'due'],
        [{ title: 'ok', note: 'x'.repeat(21) }, 'note'],
        [{ title: 'ok', tags: ['a', 'b', 'c', 'd'] }, 'tags'],
        [{ title: 'ok', other: 1 }, 'other'],
      ] as const) {
        const reply = await made(bad);
        assert.deepEqual([reply.status, Object.keys(reply.body.fields)], [400, [field]], JSON.stringify(bad));
      }
      const plain = (await made({ title: 'Paint', tags: ['x', 'y'] })).body;
      assert.deepEqual([plain.owner, plain.price, plain.state, plain.urgent, plain.tries, plain.note], ['staff-1', 10, 'draft', false, 2, null]);
      assert.equal(plain.due, '2026-05-01');
      assert.deepEqual(await logs(), []);
      const urgent = (await made({ title: 'Roof', price: 500, urgent: true }, 'admin')).body;
      assert.deepEqual(await logs(), ['added Roof for £500.00 due 1 May 2026']);

      const titles = async (query: string, role = 'admin') => {
        const reply = await s.call('GET', `/jobs${query}`, role);
        assert.equal(reply.status, 200, query + JSON.stringify(reply.body));
        return reply.body.map((j: any) => j.title);
      };
      assert.deepEqual(await titles(''), ['Roof', 'Paint']);
      assert.deepEqual(await titles('', 'staff'), ['Paint']);
      assert.deepEqual(await titles('?cheap=true'), ['Paint']);
      assert.deepEqual(await titles('?over=100'), ['Roof']);
      assert.deepEqual(await titles(`?only=${plain.id}&only=${urgent.id}`), ['Roof', 'Paint']);
      assert.deepEqual(await titles(`?only=${plain.id}`), ['Paint']);
      assert.deepEqual(await titles('?state=done'), []);
      assert.equal((await s.call('GET', '/jobs?state=lost', 'admin')).status, 400);

      assert.equal((await s.call('GET', `/jobs/${plain.id}`, null)).status, 200);
      assert.deepEqual((await s.call('GET', `/jobs/${urgent.id}`, null)).body, { error: 'Sign in to see Roof' });
      assert.equal((await s.call('GET', `/jobs/${urgent.id}`)).status, 200);

      assert.deepEqual((await s.call('GET', '/summary', null)).body, { open: 2, total: 510, first: '2 jobs', who: null, today: '2026-05-01', kind: 'draft' });
      assert.equal((await s.call('GET', '/summary')).body.who, 'staff-1');

      assert.deepEqual((await s.call('POST', `/jobs/${urgent.id}/ready`)).body, { error: 'Not yours' });
      // A failed `require` undoes what came before it, and the flow it started.
      assert.deepEqual((await s.call('POST', `/jobs/${plain.id}/fail`)).body, { error: 'Rolled back' });
      await s.pass(0);
      assert.equal((await s.call('GET', `/jobs/${plain.id}`)).body.state, 'draft');
      assert.equal((await logs()).length, 1);

      assert.deepEqual((await s.call('POST', `/jobs/${plain.id}/maybe`, 'admin', {})).status, 204);
      assert.equal((await s.call('POST', `/jobs/${plain.id}/maybe`, 'admin', { bill: 3 })).body.amount, 3);
      assert.equal((await s.call('PUT', `/jobs/${urgent.id}/check`, 'admin')).body, null);
      assert.equal((await s.call('PUT', `/jobs/${plain.id}/check`, 'admin')).body, true);

      assert.equal((await s.call('DELETE', `/jobs/${urgent.id}`, 'staff')).status, 403);
      assert.deepEqual((await s.call('DELETE', `/jobs/${urgent.id}`, 'admin')).body, { error: 'Not done', fields: { force: 'Not done' } });
      assert.equal((await s.call('DELETE', `/jobs/${urgent.id}?force=true`, 'admin')).status, 204);
      assert.equal((await s.call('GET', `/jobs/${urgent.id}`)).status, 404);
    } finally {
      await s.app.close();
    }
  });

  test('flows: wait, send, POST, on fail, ask, let, for, add and every', async () => {
    const s = await start('flows', source);
    const logs = async (): Promise<[string, number | null][]> => (await s.call('GET', '/logs', 'admin')).body.map((l: any) => [l.text, l.amount]);
    try {
      const make = async (title: string, extra = {}) => (await s.call('POST', '/jobs', 'staff', { title, email: 'a@b.co', tags: [], ...extra })).body;
      const job = await make('Paint');
      await s.call('POST', `/jobs/${job.id}/ready`);
      await s.pass(0);
      assert.equal(s.mails.length, 0, 'waits ten minutes unless urgent');
      await s.pass(10 * 60_000);
      assert.deepEqual(s.mails.map((m) => [m.to, m.subject, m.body]), [['a@b.co', 'Ready: Paint', 'Paint costs £10.00, due 1 May 2026']]);
      assert.deepEqual(s.posts, [{ url: 'https://hooks.example.com/jobs', body: { id: job.id, state: 'ready', price: 10 } }]);
      assert.deepEqual(await logs(), [['followed Paint', 2]]);

      // Both calls fail: each is retried once, then its `on fail` runs and the flow goes on.
      s.failing.mail = s.failing.post = true;
      const roof = await make('Roof', { urgent: true });
      await s.call('POST', `/jobs/${roof.id}/ready`);
      for (let i = 0; i < 6; i++) await s.pass(60_000);
      assert.deepEqual((await logs()).map(([text]) => text).filter((t) => t.includes('failed')), ['hook failed', 'mail failed for Roof']);
      const [ask] = (await s.call('GET', '/_asks', 'admin')).body;
      assert.equal(ask.question, 'Did you call about Roof?');
      await s.call('POST', `/_asks/${ask.id}`, 'admin', { answer: 'yes' });
      await s.pass(0);
      assert.equal((await s.call('GET', `/jobs/${roof.id}`)).body.checked, true);

      // archive: rows kept by `let` are read fresh, lines of the item are looped over, and it is removed.
      await s.call('POST', `/jobs/${job.id}/fail`);
      s.app.data((data: any) => {
        const row = data.load(s.tables.jobs, job.id);
        data.set(s.tables.jobs, row, { state: 'done', lines: [{ name: 'nails', qty: 7 }] });
      });
      await s.call('PUT', `/jobs/${job.id}/check`, 'admin');
      await s.pass(0);
      assert.equal((await s.call('GET', `/jobs/${job.id}`)).status, 404);
      const after = await logs();
      assert.deepEqual(after.filter(([text]) => text === 'followed Paint' || text === 'nails'), [['followed Paint', 0], ['nails', 7]]);

      // sweep runs a day after the server started.
      const old = await make('Old');
      s.app.data((data: any) => data.set(s.tables.jobs, data.load(s.tables.jobs, old.id), { state: 'done' }));
      await s.pass(24 * 3_600_000);
      assert.equal((await s.call('GET', `/jobs/${old.id}`)).status, 404);
      assert.ok((await logs()).some(([text]) => text === 'swept Old'));
    } finally {
      await s.app.close();
    }
  });
});

test('`limit` cuts what is returned, looped over and removed, and no more', async () => {
  const s = await start('limit', [
    {
      file: 'a.lakon',
      text: `type Item
  id: Id
  n: Number
  done: Bool

table items: Item

api POST /items
  allow anyone
  input n: Number
  add item: Item = {n: n, done: false}

api GET /top
  allow anyone
  return i in items sort i.n desc limit 2

api GET /all
  allow anyone
  return i in items sort i.n

flow mark
  for i in items where not i.done sort i.n limit 2
    set i.done = true

api POST /mark
  allow anyone
  run mark()

api POST /prune
  allow anyone
  remove i in items where i.n > 1 limit 1

screen S
  text "a"
`,
    },
  ]);
  for (const n of [3, 1, 4, 2]) await s.call('POST', '/items', null, { n });
  const values = async (path: string) => (await s.call('GET', path, null)).body.map((i: { n: number }) => i.n);
  assert.deepEqual(await values('/top'), [4, 3]);
  await s.call('POST', '/mark', null);
  await s.pass(1000);
  assert.deepEqual((await s.call('GET', '/all', null)).body.map((i: { done: boolean }) => i.done), [true, true, false, false]);
  await s.call('POST', '/prune', null);
  assert.equal((await values('/all')).length, 3);
  await s.app.close();
});

test('the backend of the example screens answers every path they use', async () => {
  const folder = join(lakon, 'examples/server');
  const files = ['../types.lakon', 'tables.lakon', 'orders.lakon', 'deliveries.lakon', 'drivers.lakon', 'customers.lakon', 'issues.lakon'];
  const s = await start('examples', files.map((file) => ({ file, text: readFileSync(join(folder, file), 'utf8') })));
  const t = s.tables;
  try {
    const ids = s.app.data((data: any) => ({
      driver: data.add(t.drivers, { name: 'Priya', phone: '1', available: true, vehicle: 'van' }).id,
      customer: data.add(t.customers, { name: 'Acme', email: 'a@acme.example', tier: 'plus', marketing: true }).id,
      issue: data.add(t.issues, { title: 'Flat', body: 'b', severity: 'high', resolved: false, createdAt: data.now }).id,
      delivery: data.add(t.deliveries, { orderId: 'o', customer: 'Acme', driver: 'Priya', dueAt: data.now, status: 'onRoute' }).id,
      later: data.add(t.deliveries, { orderId: 'o', customer: 'Acme', driver: 'Priya', dueAt: '2027-01-01T10:00:00Z', status: 'pending' }).id,
    }));
    const get = async (path: string) => (await s.call('GET', path, null)).body;
    const send = (method: string, path: string, body?: unknown) => s.call(method, path, null, body);
    const order = (await send('POST', '/orders', { customer: 'Acme', email: 'a@acme.example', deliveryDate: '2026-05-02', priority: 'express', notes: null })).body;
    assert.equal((await get('/orders')).length, 1);
    assert.equal((await get(`/orders/${order.id}`)).customer, 'Acme');
    assert.equal((await get('/stats')).openOrders, 1);
    assert.equal((await send('POST', `/orders/${order.id}/ship`)).body.status, 'shipped');
    assert.equal((await send('POST', `/orders/${order.id}/cancel`)).status, 409);

    assert.equal((await get('/deliveries')).length, 2);
    assert.equal((await get('/deliveries?day=today')).length, 1);
    assert.equal((await send('POST', `/deliveries/${ids.delivery}/complete`, { outcome: 'delivered' })).status, 409);
    assert.equal((await send('POST', `/deliveries/${ids.delivery}/complete`, { outcome: 'delivered', recipient: 'Sam' })).body.status, 'delivered');
    await s.pass(0);
    const stats = await get('/stats');
    assert.deepEqual([stats.deliveredToday, stats.onTimeRate, stats.week.map((d: any) => [d.day, d.delivered])], [1, 1, [['2026-05-01', 1]]]);

    assert.equal((await get('/drivers')).length, 1);
    assert.equal((await send('PATCH', `/drivers/${ids.driver}`, { available: false })).body.available, false);
    assert.equal((await get(`/drivers/${ids.driver}`)).available, false);
    assert.equal((await get(`/drivers/${ids.driver}/deliveries`)).length, 2);

    const customer = { name: 'Acme 2', email: 'b@acme.example', phone: null, tier: 'basic', marketing: false };
    assert.equal((await send('PUT', `/customers/${ids.customer}`, customer)).status, 200);
    assert.equal((await get(`/customers/${ids.customer}`)).name, 'Acme 2');
    assert.equal((await send('DELETE', `/customers/${ids.customer}`)).status, 204);
    assert.equal((await s.call('GET', `/customers/${ids.customer}`, null)).status, 404);

    assert.equal((await get('/issues')).length, 1);
    assert.equal((await send('POST', `/issues/${ids.issue}/resolve`)).body.resolved, true);
    await s.pass(0);
    assert.equal(s.mails.length, 1);
  } finally {
    await s.app.close();
  }
});
