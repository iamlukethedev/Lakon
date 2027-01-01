// An independent security review's findings.
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { config, people } from '../example/signin.ts';
import { createApp, flow, route, table, t, type Config } from '../index.ts';
import { network } from '../auth.ts';
import { sqlite } from '../db.ts';
import { SECRET, start, tempDir } from './helpers.ts';

const { db: _db, ...settings } = config;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const codeIn = (text: string) => /\b\d{8}\b/.exec(text)![0];
const not = (code: string) => (code === '00000000' ? '11111111' : '00000000');

async function app(extra: Partial<Config> = {}) {
  const mails: { to: string; body: string }[] = [];
  const h = await start({ ...settings, sendEmail: (mail) => void mails.push(mail), trustProxy: true, sendDelayMs: 0, ...extra });
  const add = (email: string, role: 'admin' | 'driver' = 'driver') => h.app.data((d) => d.add(people, { name: 'N', email, role }));
  const post = (path: string, body: unknown, address = '10.0.0.1') =>
    h.call('POST', path, { role: null, body, headers: { 'x-forwarded-for': address } });
  const request = async (email: string, address?: string) => {
    const before = mails.length;
    const reply = await post('/_signin', { email }, address);
    await h.app.tick();
    return { challenge: reply.body.challenge as string, code: mails.length > before ? codeIn(mails.at(-1)!.body) : null };
  };
  const verify = (challenge: string, code: string, address?: string) => post('/_signin/verify', { challenge, code }, address);
  const signIn = async (email: string, address?: string) => {
    const { challenge, code } = await request(email, address);
    return (await verify(challenge, code!, address)).body.token as string;
  };
  const as = (token: string, method: string, path: string, body?: unknown) =>
    h.call(method, path, { role: null, body, headers: { authorization: `Bearer ${token}` } });
  const query = <T>(sql: string): T[] => {
    const db = new sqlite.DatabaseSync(h.db);
    try {
      return db.prepare(sql).all() as T[];
    } finally {
      db.close();
    }
  };
  return { h, mails, add, post, request, verify, signIn, as, query };
}

/** Sends the headers and the first byte, lets `meanwhile` happen, then sends the rest. */
function held(url: string, path: string, headers: Record<string, string>, body: string, meanwhile: () => unknown) {
  return new Promise<{ status: number }>((resolve, reject) => {
    const outgoing = httpRequest(
      `${url}/_api${path}`,
      { method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'content-length': String(body.length) } },
      (response) => {
        response.resume();
        resolve({ status: response.statusCode! });
      },
    );
    outgoing.on('error', reject);
    outgoing.write(body.slice(0, 1));
    setTimeout(async () => {
      await meanwhile();
      outgoing.end(body.slice(1));
    }, 150);
  });
}

describe('1. who is calling is decided again after the body', () => {
  it('a demoted admin cannot finish a request begun as admin', async () => {
    const a = await app();
    const boss = a.add('a@x.co', 'admin');
    const token = await a.signIn('a@x.co');
    const reply = await held(
      a.h.url,
      '/people',
      { authorization: `Bearer ${token}` },
      JSON.stringify({ name: 'x', email: 'new@x.co', role: 'admin' }),
      () => a.h.app.data((d) => void d.set(people, d.load(people, boss.id), { role: 'driver' })),
    );
    assert.equal(reply.status, 403);
    assert.equal(a.h.app.data((d) => d.list(people).length), 1);
    await a.h.close();
  });

  it('nor one signed out meanwhile', async () => {
    const a = await app();
    const boss = a.add('a@x.co', 'admin');
    const token = await a.signIn('a@x.co');
    const reply = await held(a.h.url, '/people', { authorization: `Bearer ${token}` },
      JSON.stringify({ name: 'x', email: 'new@x.co', role: 'admin' }), () => a.h.app.revokeTokens(boss.id));
    assert.equal(reply.status, 401);
    await a.h.close();
  });

  it('a custom authenticate is asked again too', async () => {
    let role = 'admin';
    let ran = 0;
    const routes = [route('POST', '/x', { allow: ['admin'], input: { a: t.text() } }, () => void ran++)];
    for (const authenticate of [() => ({ id: 'u', role }), async () => ({ id: 'u', role })]) {
      role = 'admin';
      const h = await start({ routes, auth: authenticate });
      assert.equal((await held(h.url, '/x', {}, '{"a":"b"}', () => (role = 'driver'))).status, 403);
      await h.close();
    }
    assert.equal(ran, 0);
  });

  it('a slow body is cut off', async () => {
    const routes = [route('POST', '/x', { allow: 'anyone', input: { a: t.text() } }, () => {})];
    const h = await start({ routes, bodyMs: 200 });
    const began = Date.now();
    const reply = await held(h.url, '/x', {}, '{"a":"b"}', () => new Promise((done) => setTimeout(done, 1500)));
    assert.equal(reply.status, 408);
    assert.ok(Date.now() - began < 1500);
    await h.close();
  });
});

describe('2. the built-in webhook sends from another thread', () => {
  it('the server thread makes no HTTPS call, and unknown addresses get no mail', async () => {
    const temp = tempDir();
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(temp.dir, 'k.pem'), '-out',
      join(temp.dir, 'c.pem'), '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    const child = fork(join(import.meta.dirname, 'security-child.ts'), [temp.dir, temp.db, SECRET], {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: join(temp.dir, 'c.pem') },
    });
    const result = await new Promise<{ onServerThread: number; received: string[] }>((resolve, reject) => {
      child.once('message', (m) => resolve(m as never));
      child.once('exit', (code) => reject(new Error(`child exited ${code}`)));
    });
    assert.equal(result.received.length, 1);
    assert.equal(JSON.parse(result.received[0]!).to, 'a@x.co');
    assert.match(result.received[0]!, /Never share this code/);
    assert.equal(result.onServerThread, 0);
    temp.remove();
  });
});

describe('3. dev mode with people ignores x-user', () => {
  const headers = { 'x-user': 'u', 'x-role': 'admin' };

  it('unless devHeaders is set', async () => {
    for (const [devHeaders, status] of [[undefined, 401], [true, 200]] as const) {
      const h = await start({ ...settings, auth: { dev: true }, cors: ['https://web.example'], ...(devHeaders ? { devHeaders } : {}) });
      assert.equal((await h.call('GET', '/people', { role: null, headers })).status, status);
      const preflight = await h.call('OPTIONS', '/people', { role: null, headers: { origin: 'https://web.example' } });
      assert.equal(preflight.headers.get('access-control-allow-headers')!.includes('x-user'), devHeaders === true);
      await h.close();
    }
  });

  it('without people it warns at start', async () => {
    const h = await start({ auth: { dev: true } });
    assert.match(h.logs.join('\n'), /dev mode.*anyone.*admin/is);
    await h.close();
  });

  it('the missing-email message does not send servers to --dev', () => {
    const temp = tempDir();
    assert.throws(() => createApp({ ...config, db: temp.db, auth: { secret: SECRET } }), /never.*--dev.*server/is);
    temp.remove();
  });
});

describe('4 and 7. what counts as one caller', () => {
  it('ports are dropped, IPv6 is a /56, and junk is one caller', () => {
    assert.equal(network('203.0.113.7:5123'), '203.0.113.7');
    assert.equal(network('[2001:db8:1:200::9]:443'), network('2001:db8:1:200::9'));
    assert.equal(network('[::ffff:203.0.113.7]:443'), '203.0.113.7');
    assert.equal(network('::ffff:cb00:7107'), '203.0.113.7');
    assert.equal(network('2001:db8:1:2ff::1'), network('2001:db8:1:200::2'));
    assert.notEqual(network('2001:db8:1:200::1'), network('2001:db8:1:300::1'));
    assert.equal(new Set(['unknown', '', 'abc', '1.2.3.4.5', '999.1.1.1', '1.2.3.4:x', 'junk-2'].map(network)).size, 1);
  });
});

describe('5 and 9. one email, however it is written', () => {
  it('the index follows the field, and the old one is dropped', async () => {
    const temp = tempDir();
    const two = table('two', { email: t.email(), work: t.email(), role: t.choice('a') });
    const open = (email: string) =>
      createApp({ db: temp.db, tables: [two], users: { table: two, email, role: 'role' }, auth: { secret: SECRET }, sendEmail: () => {} });
    const first = open('email');
    first.data((d) => d.add(two, { email: 'a@x.co', work: 'w@x.co', role: 'a' }));
    await first.close();
    const second = open('work');
    // The old field may repeat now, and the new one may not.
    second.data((d) => d.add(two, { email: 'a@x.co', work: 'v@x.co', role: 'a' }));
    assert.throws(() => second.data((d) => d.add(two, { email: 'b@x.co', work: 'W@x.co', role: 'a' })), /email/i);
    await second.close();
    temp.remove();
  });

  it('accents and capitals beyond ASCII are the same person', async () => {
    const a = await app();
    a.add('Jos\u00e9@Ex\u00e9mple.co');
    assert.throws(() => a.add('JOSE\u0301@EX\u00c9MPLE.CO'), /email/i);
    const { code } = await a.request('jose\u0301@EX\u00c9MPLE.co');
    assert.ok(code);
    await a.h.close();
  });
});

describe('6. a renewed token is offered until it is used', () => {
  it('again and again, then not', async () => {
    const a = await app();
    a.add('a@x.co');
    const old = await a.signIn('a@x.co');
    a.h.clock.now += 16 * DAY;
    const offer = async (token: string) => (await a.as(token, 'GET', '/_me')).headers.get('x-lakon-token');
    const first = await offer(old);
    assert.match(first!, /^s1\./);
    assert.equal(await offer(old), first);
    assert.equal(a.query('SELECT 1 FROM lk_sessions').length, 2);
    assert.equal(await offer(first!), null);
    assert.equal(await offer(old), null);
    assert.equal((await a.as(old, 'GET', '/_me')).status, 200);
    await a.h.close();
  });
});

describe('7. guesses across the whole app are capped', () => {
  it('past 200 wrong in a day: one try each, fewer codes, one log line, and a right first try still works', async () => {
    const a = await app();
    for (let i = 0; i < 12; i++) a.add(`p${i}@x.co`);
    a.add('me@x.co');
    let n = 0;
    const net = () => `11.${Math.floor(n / 200)}.${n++ % 200}.1`;
    const mine = await a.request('me@x.co', net());
    for (let p = 0; p < 11; p++) {
      for (let c = 0; c < 4; c++) {
        const theirs = await a.request(`p${p}@x.co`, net());
        for (let i = 0; i < 5; i++) await a.verify(theirs.challenge, not(theirs.code!), net());
      }
    }
    assert.equal(a.h.logs.filter((line) => /wrong sign-in codes/i.test(line)).length, 1);
    // One try per challenge now, even for an account nobody had guessed at.
    const theirs = await a.request('p11@x.co', net());
    await a.verify(theirs.challenge, not(theirs.code!), net());
    assert.equal((await a.verify(theirs.challenge, theirs.code!, net())).status, 400);
    assert.equal((await a.verify(mine.challenge, mine.code!, net())).status, 200);
    let sent = 0;
    for (let i = 0; i < 30; i++) sent += (await a.request('p11@x.co', net())).code ? 1 : 0;
    assert.ok(sent <= 4, `${sent} codes`);
    await a.h.close();
  });
});

describe('8. a flood does not shut out a first sign-in', () => {
  it('a network that has asked for nothing still gets a code, up to a reserve', async () => {
    const a = await app();
    a.add('new@x.co');
    let flood = 0;
    // Three networks, four codes each: the hour's 12.
    for (let i = 0; i < 30; i++) flood += (await a.request('new@x.co', `198.51.100.${i % 3}`)).code ? 1 : 0;
    assert.equal(flood, 12);
    const mine = await a.request('new@x.co', '192.0.2.55');
    assert.ok(mine.code);
    // The reserve is small: further new networks use it up, and then it is full for them as well.
    let more = 0;
    for (let i = 0; i < 20; i++) more += (await a.request('new@x.co', `203.0.113.${i}`)).code ? 1 : 0;
    assert.equal(more, 3);
    a.h.clock.now += HOUR + 1;
    assert.ok((await a.request('new@x.co', '192.0.2.56')).code);
    await a.h.close();
  });
});

describe('9. smaller things', () => {
  it('revoking also ends codes on their way, and addresses are not stored', async () => {
    const a = await app();
    const person = a.add('a@x.co');
    await a.signIn('a@x.co', '203.0.113.77');
    const pending = await a.request('a@x.co', '203.0.113.77');
    a.h.app.revokeTokens(person.id);
    assert.equal((await a.verify(pending.challenge, pending.code!, '203.0.113.77')).status, 400);
    const rows = [...a.query('SELECT * FROM lk_limits'), ...a.query('SELECT * FROM lk_known')];
    assert.ok(rows.length > 2);
    assert.ok(!JSON.stringify(rows).includes('203.0.113.77'));
    await a.h.close();
  });

  it('the proxy warning says when trusting is safe', async () => {
    const a = await app({ trustProxy: false });
    await a.post('/_signin', { email: 'a@x.co' });
    assert.match(a.h.logs.join('\n'), /only if.*proxy/is);
    await a.h.close();
  });
});

describe('10. an added condition changes an unversioned flow', () => {
  const notes = table('notes', { text: t.text() });
  const build = (when: boolean, version?: string) =>
    flow('f', {}, (step) => [step.add('n', notes, () => ({ text: 'x' }), () => [], when ? { when: () => true } : {})],
      version ? { version } : {}).signature;

  it('unless a version speaks for it', () => {
    assert.notEqual(build(true), build(false));
    assert.equal(build(true, 'v'), build(false, 'v'));
    // Flows that had no condition keep the signature they had, so their runs survive the upgrade.
    assert.equal(build(false), '[null,[],[["add",0,null,null,null,"n","notes",null,[],null]]]');
  });
});
