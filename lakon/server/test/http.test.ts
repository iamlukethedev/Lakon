import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { config, orders } from '../example/orders.ts';
import { createApp, flow, route, t, table, type Context } from '../index.ts';
import { SECRET, start, tempDir, type Harness } from './helpers.ts';

const notes = table('notes', {
  title: t.text().max(20),
  tags: t.list(t.text()).optional(),
  meta: t.object({ stars: t.number().min(1).max(5), seen: t.bool().optional() }).optional(),
});
const ping = flow('ping', {}, (step) => [step.wait('1h')]);
const boom = flow('boom', { note: notes }, (step) => [step.wait('1h')]);

const routes = [
  route('POST', '/notes', {
    allow: 'signedIn',
    input: {
      title: t.text().max(20),
      tags: t.list(t.text().min(2)).max(2).optional(),
      meta: t.object({ stars: t.number().min(1).max(5), seen: t.bool().optional() }).optional(),
      price: t.money().min(0).default(3),
      due: t.date().min((env) => env.today).optional(),
      start: t.date().optional(),
      end: t.date().min((env) => env.values.start as string | null).optional(),
      at: t.dateTime().optional(),
      owner: t.id().optional(),
      mail: t.email().optional(),
      kind: t.choice('a', 'b').default('a'),
    },
  }, (ctx) => ({ ...ctx.inputs, note: ctx.add(notes, { title: ctx.inputs.title, tags: ctx.inputs.tags, meta: ctx.inputs.meta }) })),
  route('GET', '/notes', {
    allow: 'anyone',
    input: { limit: t.number().default(10), done: t.bool().optional(), tag: t.list(t.text()).optional(), q: t.text().optional() },
  }, (ctx) => ({ inputs: ctx.inputs, user: ctx.user, rows: ctx.list(notes).slice(0, ctx.inputs.limit) })),
  route('GET', '/notes/{id}', { allow: 'anyone' }, (ctx) => ({ which: 'param', id: ctx.params.id })),
  route('GET', '/notes/new', { allow: 'anyone' }, () => ({ which: 'literal' })),
  route('GET', '/a/{x}/c', { allow: 'anyone' }, () => 'second-param'),
  route('GET', '/a/b/{y}', { allow: 'anyone' }, () => 'first-literal'),
  route('DELETE', '/notes/{id}', { allow: ['admin'] }, (ctx) => ctx.remove(notes, ctx.load(notes, ctx.params.id))),
  route('POST', '/fail/{how}', { allow: 'anyone' }, (ctx) => {
    const note = ctx.add(notes, { title: 'kept?' });
    ctx.run(ping, {});
    ctx.run(boom, { note });
    if (ctx.params.how === 'require') ctx.require(false, 'Nope');
    if (ctx.params.how === 'crash') throw new Error('secret internal detail');
    if (ctx.params.how === 'missing') ctx.load(notes, 'no-such-id');
    if (ctx.params.how === 'invalid') ctx.set(notes, note, { title: null as unknown as string });
    if (ctx.params.how === 'nan') ctx.add(notes, { title: 'x', meta: { stars: 0 / 0, seen: null } });
    if (ctx.params.how === 'unserialisable') return 1n;
    if (ctx.params.how === 'promise') return Promise.resolve(1);
    return ctx.params.how === 'none' ? undefined : null;
  }),
];

describe('http', () => {
  let h: Harness;
  before(async () => {
    h = await start({ tables: [notes], routes, flows: [ping, boom], cors: ['https://ok.example'], bodyLimit: 2000 });
  });
  after(() => h.close());
  const post = (body: unknown) => h.call('POST', '/notes', { body });
  const count = () => h.app.data((d) => d.list(notes).length);

  it('health and statuses', async () => {
    assert.deepEqual((await h.call('GET', '/_health', { role: null })).body, { ok: true });
    assert.equal((await h.call('GET', '/nothing')).status, 404);
    assert.equal((await h.call('GET', '/notes/')).status, 404);
    const wrong = await h.call('PUT', '/notes/1');
    assert.equal(wrong.status, 405);
    assert.equal(wrong.headers.get('allow'), 'GET, DELETE, HEAD');
    assert.equal((await h.call('POST', '/notes', { role: null, body: {} })).status, 401);
    assert.equal((await h.call('DELETE', '/notes/x')).status, 403);
    assert.equal((await h.call('DELETE', '/notes/x', { role: 'admin' })).status, 404);
    assert.equal((await h.call('POST', '/fail/none', { role: null })).status, 204);
    const nothing = await h.call('POST', '/fail/null', { role: null });
    assert.deepEqual([nothing.status, nothing.body], [200, null]);
  });

  it('the most specific route wins', async () => {
    assert.equal((await h.call('GET', '/notes/new')).body.which, 'literal');
    assert.equal((await h.call('GET', '/notes/a%2Fb%20c')).body.id, 'a/b c');
    assert.equal((await h.call('GET', '/a/b/c')).body, 'first-literal');
  });

  it('validates and tidies the body', async () => {
    const ok = await post({ title: '  hi  ', at: '2026-05-01T10:00:00+02:00', meta: { stars: 2 }, owner: 'x' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.title, 'hi');
    assert.equal(ok.body.price, 3);
    assert.equal(ok.body.kind, 'a');
    assert.equal(ok.body.at, '2026-05-01T08:00:00.000Z');
    assert.deepEqual(ok.body.note.meta, { stars: 2, seen: null });
    assert.equal(ok.body.note.tags, null);

    const bad = await post({
      title: '   ', tags: ['a', 'bb', 'cc'], meta: { stars: 9, extra: 1 }, price: -1, due: '2020-01-01',
      start: '2026-06-02', end: '2026-06-01', at: '2026-05-01T10:00:00', mail: 'no', kind: 'z', surprise: 1,
    });
    assert.equal(bad.status, 400);
    assert.deepEqual(Object.keys(bad.body.fields).sort(),
      ['at', 'due', 'end', 'kind', 'mail', 'meta.extra', 'meta.stars', 'price', 'surprise', 'tags', 'tags.0', 'title']);
    assert.equal(bad.body.fields.title, 'Required');
    assert.equal(bad.body.fields.surprise, 'Unknown field');
    assert.equal((await post({ title: 'x', due: '2026-02-30' })).status, 400);
    const long = await post({ title: 'x'.repeat(21), tags: ['aa', 'bb', 'cc'] });
    assert.deepEqual(long.body.fields, { title: 'Use at most 20 characters', tags: 'Use at most 2 items' });
    // A bound naming a bad field waits instead of crashing.
    const waiting = await post({ title: 'x', start: 'bad', end: '2026-06-01' });
    assert.deepEqual(Object.keys(waiting.body.fields), ['start']);
  });

  it('validates the query', async () => {
    const ok = await h.call('GET', '/notes?limit=1&done=false&tag=a&tag=b&q=+x%20y+&other=1', { role: null });
    assert.deepEqual(ok.body.inputs, { limit: 1, done: false, tag: ['a', 'b'], q: 'x y' });
    assert.deepEqual(ok.body.user, { id: null, role: null });
    for (const query of ['limit=abc', 'done=yes', 'limit=1&limit=2', 'limit=Infinity', 'q=%zz', '%E0%A4=1']) {
      assert.equal((await h.call('GET', `/notes?${query}`)).status, 400, query);
    }
    assert.equal((await h.call('GET', '/notes/%zz')).status, 400);
    assert.equal((await h.call('GET', '/notes/%C0%AF')).status, 400);
  });

  it('survives hostile input', async () => {
    for (const body of ['{"__proto__":{"admin":true},"title":"x"}', '{"constructor":1,"title":"x"}', '{"toString":1,"title":"x"}',
      '{"title":"x","meta":{"stars":1,"__proto__":{}}}', '{bad', '[1]', '"x"', 'null', '{"title":1e999}',
      '['.repeat(1000) + ']'.repeat(1000)]) {
      const reply = await post(body);
      assert.equal(reply.status, 400, body.slice(0, 40));
    }
    assert.equal(({} as { admin?: boolean }).admin, undefined);
    const fields = (await post('{"__proto__":1,"title":"x"}')).body.fields;
    assert.ok(Object.hasOwn(fields, '__proto__'));
    assert.equal((await h.call('POST', '/notes', { body: 'title=x', headers: { 'content-type': 'text/plain' } })).status, 400);
    const sql = `'; DROP TABLE t_notes; --`.slice(0, 20);
    assert.equal((await post({ title: sql })).body.note.title, sql);
    assert.equal((await h.call('GET', `/notes/${encodeURIComponent("' OR 1=1 --")}`)).status, 200);
    assert.equal((await h.call('DELETE', `/notes/${encodeURIComponent("' OR 1=1 --")}`, { role: 'admin' })).status, 404);
    assert.ok(count() > 0);
  });

  it('refuses bodies over the limit, declared or streamed', async () => {
    assert.equal((await post({ title: 'x'.repeat(5000) })).status, 413);
    const port = Number(new URL(h.url).port);
    const token = (await import('../index.ts')).issueToken({ id: 'u', role: 'staff' }, { secret: SECRET, expiresIn: 60, now: h.clock.now });
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.write(`POST /_api/notes HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${token}\r\ncontent-type: application/json\r\ntransfer-encoding: chunked\r\n\r\n`);
        for (let i = 0; i < 5; i++) socket.write(`3e8\r\n${'x'.repeat(1000)}\r\n`);
      });
      let text = '';
      socket.on('data', (chunk) => {
        text += chunk;
        if (text.includes('\r\n\r\n')) {
          resolve(text);
          socket.destroy();
        }
      });
      socket.on('error', reject);
    });
    assert.match(reply, /^HTTP\/1\.1 413/);
    assert.equal((await h.call('GET', '/_health')).status, 200);
  });

  it('a request is all or nothing, flow starts included', async () => {
    const before = count();
    const runs = h.app.runs().length;
    for (const [how, status] of [['require', 409], ['crash', 500], ['missing', 404], ['invalid', 500], ['nan', 500],
      ['unserialisable', 500], ['promise', 500]] as const) {
      const reply = await h.call('POST', `/fail/${how}`);
      assert.equal(reply.status, status, how);
      if (status === 500) assert.deepEqual(reply.body, { error: 'Something went wrong' });
      if (how === 'require') assert.deepEqual(reply.body, { error: 'Nope' });
    }
    assert.equal(count(), before);
    assert.equal(h.app.runs().length, runs);
    assert.ok(h.logs.some((line) => line.includes('secret internal detail')));
    assert.equal((await h.call('POST', '/fail/none')).status, 204);
    assert.equal(h.app.runs().length, runs + 2);
  });

  it('CORS only for listed origins', async () => {
    const ok = await fetch(`${h.url}/notes`, { method: 'OPTIONS', headers: { origin: 'https://ok.example' } });
    assert.equal(ok.status, 204);
    assert.equal(ok.headers.get('access-control-allow-origin'), 'https://ok.example');
    const no = await h.call('GET', '/notes', { headers: { origin: 'https://evil.example' } });
    assert.equal(no.headers.get('access-control-allow-origin'), null);
  });
});

describe('route order', () => {
  it('does not depend on the order or on routes of other lengths', async () => {
    const at = (path: string) => route('GET', path, { allow: 'anyone' }, () => path);
    for (const paths of [
      ['/notes/{id}', '/notes', '/notes/new', '/a/{x}/c', '/a', '/a/b/{y}'],
      ['/a/b/{y}', '/a', '/a/{x}/c', '/notes/new', '/notes', '/notes/{id}'],
    ]) {
      const h = await start({ routes: paths.map(at) });
      assert.equal((await h.call('GET', '/notes/new')).body, '/notes/new');
      assert.equal((await h.call('GET', '/notes/7')).body, '/notes/{id}');
      assert.equal((await h.call('GET', '/a/b/c')).body, '/a/b/{y}');
      await h.close();
    }
  });
});

describe('startup rules', () => {
  const temp = tempDir();
  after(() => temp.remove());
  const base = { db: temp.db, auth: { secret: SECRET } };

  it('needs a secret unless another way to sign in is given', () => {
    delete process.env.LAKON_SECRET;
    assert.throws(() => createApp({ db: temp.db }), /LAKON_SECRET/);
    assert.throws(() => createApp({ db: temp.db, auth: { secret: 'short' } }), /32 characters/);
    assert.throws(() => createApp({ db: temp.db, auth: { dev: false as unknown as true } }), /LAKON_SECRET/);
  });

  it('a route without access cannot exist', () => {
    // @ts-expect-error allow is required
    assert.throws(() => route('GET', '/x', {}, () => 1), /allow/);
    // @ts-expect-error an empty role list allows nobody and is a mistake
    assert.throws(() => route('GET', '/x', { allow: [] }, () => 1), /allow/);
    const handMade = { method: 'GET' as const, path: '/x', input: {}, handler: () => 1 };
    // @ts-expect-error allow is required on hand-made routes too
    assert.throws(() => createApp({ ...base, routes: [handMade] }), /allow/);
    assert.throws(() => route('GET', '/x', { allow: 'anyone' }, async () => 1), /synchronous/);
  });

  it('refuses reserved, duplicate and unregistered things', () => {
    const one = route('GET', '/x/{a}', { allow: 'anyone' }, () => 1);
    const two = route('GET', '/x/{b}', { allow: 'anyone' }, () => 1);
    assert.throws(() => createApp({ ...base, routes: [one, two] }), /Two routes/);
    assert.throws(() => createApp({ ...base, routes: [route('GET', '/_asks', { allow: 'anyone' }, () => 1)] }), /reserved/);
    assert.throws(() => createApp({ ...base, flows: config.flows }), /not registered/);
    assert.throws(() => createApp({ ...base, tables: [orders, table('Orders', {})] }), /Two tables/);
    assert.throws(() => table('a"; --', {}), /Bad table name/);
  });

  it('dev mode: headers, loopback only, never in production', async () => {
    assert.throws(() => createApp({ db: temp.db, auth: { dev: true }, host: '0.0.0.0' }), /127\.0\.0\.1/);
    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    assert.throws(() => createApp({ db: temp.db, auth: { dev: true } }), /production/);
    if (saved === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved;

    const h = await start({ ...config, auth: { dev: true } });
    const headers = { 'x-user': 'u1', 'x-role': 'staff' };
    assert.equal((await h.call('GET', '/orders', { role: null, headers })).status, 200);
    assert.equal((await h.call('GET', '/orders', { role: null })).status, 401);
    const { port } = new URL(h.url);
    const reply = await new Promise<string>((resolve) => {
      const socket = connect(Number(port), '127.0.0.1', () =>
        socket.write('GET /_health HTTP/1.1\r\nhost: evil.example\r\nconnection: close\r\n\r\n'));
      let text = '';
      socket.on('data', (chunk) => (text += chunk));
      socket.on('end', () => resolve(text));
    });
    assert.match(reply, /^HTTP\/1\.1 403/);
    await h.close();
  });

  it('a custom authenticate is used, and its mistakes are 500', async () => {
    const h = await start({
      ...config,
      auth: (request) => {
        if (request.headers['x-break']) throw new Error('directory down');
        return { id: 'z', role: 'staff' };
      },
    });
    assert.equal((await h.call('GET', '/orders', { role: null })).status, 200);
    assert.equal((await h.call('GET', '/orders', { role: null, headers: { 'x-break': '1' } })).status, 500);
    await h.close();
  });
});

describe('before', () => {
  it('answers after allow and ahead of bad input, and its 404 wins over the 400', async () => {
    let ran = 0;
    const open = route('POST', '/notes/{id}/tag', {
      allow: ['staff'],
      input: { tag: t.text().max(5) },
      before: (ctx) => {
        ran++;
        ctx.load(notes, ctx.params.id);
      },
    }, (ctx) => ({ tag: ctx.inputs.tag }));
    const make = route('POST', '/notes', { allow: 'signedIn', input: { title: t.text() } }, (ctx) => ctx.add(notes, { title: ctx.inputs.title, tags: null, meta: null }));
    const h = await start({ tables: [notes], routes: [open, make] });
    const bad = { tag: 'too long' };
    assert.equal((await h.call('POST', '/notes/none/tag', { role: null, body: bad })).status, 401);
    assert.equal((await h.call('POST', '/notes/none/tag', { role: 'other', body: bad })).status, 403);
    assert.equal(ran, 0);
    assert.equal((await h.call('POST', '/notes/none/tag', { body: bad })).status, 404);
    assert.equal((await h.call('POST', '/notes/none/tag', { body: { tag: 'ok' } })).status, 404);
    const id = (await h.call('POST', '/notes', { body: { title: 'a' } })).body.id;
    assert.equal((await h.call('POST', `/notes/${id}/tag`, { body: bad })).status, 400);
    assert.deepEqual((await h.call('POST', `/notes/${id}/tag`, { body: { tag: 'ok' } })).body, { tag: 'ok' });
    await h.close();
  });
});

describe('before, typed', () => {
  it('hands a helper typed `(ctx: Context)` a context it takes, with no inputs to read', async () => {
    const seen: unknown[] = [];
    const find = (ctx: Context, id: string) => {
      seen.push(ctx.inputs);
      return ctx.load(notes, id);
    };
    const open = route('POST', '/notes/{id}/x', { allow: ['staff'], input: { tag: t.text() }, before: (ctx) => void find(ctx, ctx.params.id) }, () => null);
    const h = await start({ tables: [notes], routes: [open] });
    assert.equal((await h.call('POST', '/notes/none/x', { body: {} })).status, 404);
    assert.deepEqual(seen, [{}]);
    await h.close();
  });
});
