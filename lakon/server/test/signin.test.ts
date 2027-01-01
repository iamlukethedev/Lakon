import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { config, people } from '../example/signin.ts';
import { addUser, addUserCommand, createApp, flow, issueToken, table, t, webhookEmail, type Config } from '../index.ts';
import { SECRET, start, tempDir } from './helpers.ts';

type Mail = { to: string; subject: string; body: string; key: string };
const { db: _db, ...settings } = config;
const MINUTE = 60_000;
const DAY = 86_400_000;
const codeIn = (text: string) => /\b\d{8}\b/.exec(text)![0];
const not = (code: string) => (code === '00000000' ? '11111111' : '00000000');

async function app(extra: Partial<Config> = {}) {
  const mails: Mail[] = [];
  const h = await start({ ...settings, sendEmail: (mail) => void mails.push(mail), trustProxy: true, sendDelayMs: 0, ...extra });
  const add = (email: string, role: 'admin' | 'driver' = 'driver') => h.app.data((d) => d.add(people, { name: 'N', email, role }));
  const from = (address: string) => ({ 'x-forwarded-for': address });
  const post = (path: string, body: unknown, address = '10.0.0.1') => h.call('POST', path, { role: null, body, headers: from(address) });
  /** Asks for a code: the challenge from the reply, and the code if one was emailed. */
  const request = async (email: string, address?: string) => {
    const before = mails.length;
    const reply = await post('/_signin', { email }, address);
    assert.equal(reply.status, 200);
    assert.deepEqual(Object.keys(reply.body), ['challenge']);
    assert.match(reply.body.challenge, /^[A-Za-z0-9_-]{43}$/);
    await h.app.tick();
    return { challenge: reply.body.challenge as string, code: mails.length > before ? codeIn(mails.at(-1)!.body) : null };
  };
  const verify = (challenge: string, code: string, address?: string) => post('/_signin/verify', { challenge, code }, address);
  const signIn = async (email: string) => {
    const { challenge, code } = await request(email);
    return (await verify(challenge, code!)).body.token as string;
  };
  const as = (token: string, method: string, path: string, body?: unknown) =>
    h.call(method, path, { role: null, body, headers: { authorization: `Bearer ${token}` } });
  return { h, mails, add, post, request, verify, signIn, as };
}

describe('signing in', () => {
  it('tells a person their own name when the users have one, as it is now', async () => {
    const a = await app({ users: { ...config.users!, name: 'name' } });
    const person = a.add('ann@example.com', 'admin');
    a.add('bob@example.com');
    const { challenge, code } = await a.request('ann@example.com');
    const reply = await a.verify(challenge, code!);
    const own = { id: person.id, role: 'admin', email: 'ann@example.com', name: 'N' };
    assert.deepEqual(reply.body.user, own);
    a.h.app.data((d) => void d.set(people, person, { name: 'Ann' }));
    assert.deepEqual((await a.as(reply.body.token, 'GET', '/_me')).body, { ...own, name: 'Ann' });
    await a.h.close();
  });

  it('sends a code, gives a token, and user.id loads the person', async () => {
    const a = await app();
    const person = a.add('Ann@Example.com', 'admin');
    const { challenge, code } = await a.request('  ann@EXAMPLE.com ');
    assert.equal(a.mails[0]!.to, 'ann@example.com');
    // The code works from another network than the one that asked.
    const reply = await a.verify(challenge, code!, '2001:db9::7');
    assert.equal(reply.status, 200);
    // Their own role, email and name, and nothing else of their row.
    assert.deepEqual(reply.body.user, { id: person.id, role: 'admin', email: 'ann@example.com' });
    assert.deepEqual((await a.as(reply.body.token, 'GET', '/_me')).body, reply.body.user);
    assert.equal((await a.as(reply.body.token, 'GET', '/profile')).body.email, 'ann@example.com');
    assert.equal((await a.h.call('GET', '/_me', { role: null })).status, 401);
    assert.equal(a.h.app.outbox().length, 0);
    await a.h.close();
  });

  it('does not say whether an account exists', async () => {
    let slow = true;
    const a = await app({ sendEmail: () => new Promise<void>((done) => setTimeout(done, slow ? 400 : 0)) });
    a.add('real@x.co');
    const timed = async (email: string, i: number) => {
      const began = performance.now();
      const reply = await a.post('/_signin', { email }, `10.1.${i}.1`);
      return { reply, took: performance.now() - began };
    };
    const real = [];
    const fake = [];
    for (let i = 0; i < 4; i++) {
      real.push(await timed('real@x.co', i));
      fake.push(await timed('fake@x.co', i + 10));
    }
    for (const { reply, took } of [...real, ...fake]) {
      assert.deepEqual([reply.status, Object.keys(reply.body), reply.body.challenge.length], [200, ['challenge'], 43]);
      assert.ok(took < 350, `waited for the sender: ${took}`);
    }
    const middle = (list: { took: number }[]) => list.map((x) => x.took).sort((x, y) => x - y)[2]!;
    assert.ok(Math.abs(middle(real) - middle(fake)) < 150, `${middle(real)} against ${middle(fake)}`);
    // The same answers for wrong codes, past the fifth try and into the limit for the address.
    const tries = async (challenge: string, address: string) => {
      const seen = [];
      for (let i = 0; i < 32; i++) {
        const reply = await a.verify(challenge, '00000000', address);
        seen.push([reply.status, reply.body.error]);
      }
      return seen;
    };
    const first = await tries(real[0]!.reply.body.challenge, '10.2.0.1');
    assert.deepEqual(await tries(fake[0]!.reply.body.challenge, '10.2.0.2'), first);
    assert.equal(first.at(-1)![0], 429);
    slow = false;
    await a.h.close();
  });

  it('a code works once, for ten minutes, with its own challenge only', async () => {
    const a = await app();
    a.add('a@x.co');
    const one = await a.request('a@x.co');
    const two = await a.request('a@x.co');
    assert.equal((await a.verify(two.challenge, one.code!)).status, one.code === two.code ? 200 : 400);
    assert.equal((await a.verify(one.challenge, one.code!)).status, 200);
    assert.equal((await a.verify(one.challenge, one.code!)).status, 400);
    assert.equal((await a.verify(two.challenge, two.code!)).status, one.code === two.code ? 400 : 200);
    assert.equal((await a.verify('A'.repeat(43), '00000000')).status, 400);
    const late = await a.request('a@x.co');
    a.h.clock.now += 10 * MINUTE + 1;
    assert.equal((await a.verify(late.challenge, late.code!)).status, 400);
    await a.h.close();
  });

  it('five wrong tries kill one challenge and no other', async () => {
    const a = await app();
    a.add('a@x.co');
    const mine = await a.request('a@x.co');
    const theirs = await a.request('a@x.co', '203.0.113.9');
    for (let i = 0; i < 4; i++) assert.equal((await a.verify(mine.challenge, not(mine.code!))).status, 400);
    for (let i = 0; i < 5; i++) await a.verify(theirs.challenge, not(theirs.code!), '203.0.113.9');
    assert.equal((await a.verify(theirs.challenge, theirs.code!)).status, 400);
    assert.equal((await a.verify(mine.challenge, mine.code!)).status, 200);
    await a.h.close();
  });

  it('after 20 wrong guesses at an account each code gets one try, so its owner still gets in', async () => {
    const a = await app();
    a.add('a@x.co');
    const early = await a.request('a@x.co');
    const typo = await a.request('a@x.co');
    await a.verify(typo.challenge, not(typo.code!));
    for (let i = 0; i < 4; i++) {
      const theirs = await a.request('a@x.co', `203.0.113.${i}`);
      for (let j = 0; j < 5; j++) await a.verify(theirs.challenge, not(theirs.code!), `203.0.113.${i}`);
    }
    // The stranger now has one guess per code.
    const theirs = await a.request('a@x.co', '203.0.113.50');
    await a.verify(theirs.challenge, not(theirs.code!), '203.0.113.50');
    assert.equal((await a.verify(theirs.challenge, theirs.code!, '203.0.113.50')).status, 400);
    // A code already mistyped is spent; an untouched or a new one works first time.
    assert.equal((await a.verify(typo.challenge, typo.code!)).status, 400);
    assert.equal((await a.verify(early.challenge, early.code!)).status, 200);
    const fresh = await a.request('a@x.co');
    assert.equal((await a.verify(fresh.challenge, fresh.code!)).status, 200);
    // A day later the five tries are back.
    a.h.clock.now += 24 * 60 * MINUTE + 1;
    const next = await a.request('a@x.co');
    await a.verify(next.challenge, not(next.code!));
    assert.equal((await a.verify(next.challenge, next.code!)).status, 200);
    await a.h.close();
  });

  it('limits the codes one address can have emailed to an email, and to all', async () => {
    const a = await app();
    for (let i = 0; i < 40; i++) a.add(`p${i}@x.co`);
    let one = 0;
    for (let i = 0; i < 30; i++) one += (await a.request('p0@x.co', '203.0.113.9')).code ? 1 : 0;
    assert.equal(one, 4);
    let many = 0;
    for (let i = 0; i < 40; i++) many += (await a.request(`p${i}@x.co`, `2001:db9:1:2::${i + 1}`)).code ? 1 : 0;
    assert.equal(many, 20);
    let limited = 0;
    for (let i = 0; i < 40; i++) limited += (await a.verify('A'.repeat(43), '00000000', '192.0.2.7')).status === 429 ? 1 : 0;
    assert.equal(limited, 10);
    await a.h.close();
  });

  it('an email gets 12 codes an hour, except on a network its owner has signed in from', async () => {
    const a = await app();
    a.add('a@x.co');
    await a.signIn('a@x.co');
    const flood = async () => {
      for (let i = 0; i < 30; i++) await a.request('a@x.co', `198.51.100.${i}`);
    };
    for (let hour = 0; hour < 3; hour++) {
      await flood();
      // A newcomer network is blocked for as long as the flood lasts; the usual one is not.
      assert.equal((await a.request('a@x.co', '10.0.0.2')).code, null);
      const mine = await a.request('a@x.co', '10.0.0.1');
      assert.equal((await a.verify(mine.challenge, mine.code!)).status, 200);
      a.h.clock.now += 45 * MINUTE;
    }
    a.h.clock.now += 61 * MINUTE;
    assert.ok((await a.request('a@x.co', '10.0.0.2')).code);
    await a.h.close();
  });

  it('keeps only hashes of challenges, codes and tokens', async () => {
    const a = await app();
    a.add('a@x.co');
    const { challenge, code } = await a.request('a@x.co');
    const dump = () => readFileSync(a.h.db).toString('latin1') + readFileSync(`${a.h.db}-wal`).toString('latin1');
    assert.ok(!dump().includes(challenge));
    assert.ok(!new RegExp(`(?<![0-9a-f])${code}(?![0-9a-f])`).test(dump().replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '')));
    const token = (await a.verify(challenge, code!)).body.token as string;
    assert.ok(!dump().includes(token.slice(3)));
    await a.h.close();
  });
});

describe('tokens of people', () => {
  it('follow the row: role changes and removal act at once', async () => {
    const a = await app();
    const person = a.add('a@x.co', 'admin');
    const token = await a.signIn('a@x.co');
    assert.equal((await a.as(token, 'GET', '/people')).status, 200);
    a.h.app.data((d) => void d.set(people, d.load(people, person.id), { role: 'driver' }));
    assert.equal((await a.as(token, 'GET', '/people')).status, 403);
    assert.equal((await a.as(token, 'GET', '/_me')).body.role, 'driver');
    a.h.app.data((d) => d.remove(people, person.id));
    assert.equal((await a.as(token, 'GET', '/_me')).status, 401);
    await a.h.close();
  });

  it('sign out revokes one token; all revokes every one; issueToken does not sign people in', async () => {
    const a = await app();
    const person = a.add('a@x.co');
    const one = await a.signIn('a@x.co');
    const two = await a.signIn('a@x.co');
    assert.equal((await a.as(one, 'POST', '/_signout')).status, 204);
    assert.equal((await a.as(one, 'GET', '/_me')).status, 401);
    assert.equal((await a.as(two, 'GET', '/_me')).status, 200);
    const three = await a.signIn('a@x.co');
    assert.equal((await a.as(two, 'POST', '/_signout', { all: true })).status, 204);
    assert.equal((await a.as(three, 'GET', '/_me')).status, 401);
    const four = await a.signIn('a@x.co');
    a.h.app.revokeTokens(person.id);
    assert.equal((await a.as(four, 'GET', '/_me')).status, 401);
    const signed = issueToken({ id: person.id, role: 'admin' }, { secret: SECRET, expiresIn: 60, now: a.h.clock.now });
    assert.equal((await a.as(signed, 'GET', '/_me')).status, 401);
    await a.h.close();
  });

  it('are not renewed by a request a timer made', async () => {
    const a = await app();
    a.add('a@x.co');
    const token = await a.signIn('a@x.co');
    a.h.clock.now += 16 * DAY;
    const polled = await a.h.call('GET', '/_me', { role: null, headers: { authorization: `Bearer ${token}`, 'x-lakon-poll': '1' } });
    assert.deepEqual([polled.status, polled.headers.get('x-lakon-token')], [200, null]);
    // So the session ends when it would have.
    a.h.clock.now += 15 * DAY;
    assert.equal((await a.h.call('GET', '/_me', { role: null, headers: { authorization: `Bearer ${token}`, 'x-lakon-poll': '1' } })).status, 401);
    await a.h.close();
  });

  it('last 30 days and renew past halfway, in a response header', async () => {
    const a = await app({ cors: ['https://web.example'] });
    a.add('a@x.co');
    const token = await a.signIn('a@x.co');
    a.h.clock.now += 14 * DAY;
    assert.equal((await a.as(token, 'GET', '/_me')).headers.get('x-lakon-token'), null);
    a.h.clock.now += 2 * DAY;
    const renewed = (await a.as(token, 'GET', '/_me')).headers.get('x-lakon-token')!;
    assert.ok(renewed && renewed !== token);
    // Requests with the old one still work, and are offered the same token until it is used.
    const again = await a.as(token, 'GET', '/_me');
    assert.deepEqual([again.status, again.headers.get('x-lakon-token')], [200, renewed]);
    const cross = await a.h.call('GET', '/_me', { role: null, headers: { authorization: `Bearer ${renewed}`, origin: 'https://web.example' } });
    assert.equal(cross.headers.get('access-control-expose-headers'), 'x-lakon-token');
    a.h.clock.now += 16 * DAY;
    assert.equal((await a.as(token, 'GET', '/_me')).status, 401);
    const third = (await a.as(renewed, 'GET', '/_me')).headers.get('x-lakon-token')!;
    assert.match(third, /^s1\./);
    // Signing out with any of them ends the whole chain.
    await a.as(third, 'POST', '/_signout');
    assert.equal((await a.as(renewed, 'GET', '/_me')).status, 401);
    a.h.clock.now += 31 * DAY;
    assert.equal((await a.as(third, 'GET', '/_me')).status, 401);
    await a.h.close();
  });

  it('asks are answered by role', async () => {
    const work = flow('w', {}, (step) => [step.ask('admin', () => 'Go?')]);
    const a = await app({ flows: [work] });
    a.add('boss@x.co', 'admin');
    a.add('d@x.co');
    a.h.app.data((d) => d.run(work, {}));
    await a.h.app.tick();
    const boss = await a.signIn('boss@x.co');
    const [ask] = (await a.as(boss, 'GET', '/_asks')).body;
    assert.deepEqual((await a.as(await a.signIn('d@x.co'), 'GET', '/_asks')).body, []);
    assert.equal((await a.as(boss, 'POST', `/_asks/${ask.id}`, { answer: 'yes' })).status, 204);
    await a.h.close();
  });
});

describe('one email, one person', () => {
  it('duplicates are refused on write, ignoring case', async () => {
    const a = await app();
    a.add('boss@x.co', 'admin');
    const other = a.add('b@x.co');
    const boss = await a.signIn('boss@x.co');
    const twice = await a.as(boss, 'POST', '/people', { name: 'x', email: 'BOSS@x.co', role: 'driver' });
    assert.equal(twice.status, 409);
    assert.match(twice.body.error, /email/i);
    assert.throws(() => a.h.app.data((d) => void d.set(people, d.load(people, other.id), { email: 'Boss@X.co' })), /email/i);
    await a.h.close();
  });

  it('and at startup', async () => {
    const temp = tempDir();
    const open = (extra: Partial<Config>) =>
      createApp({ db: temp.db, tables: [people], auth: { secret: SECRET }, pollMs: 0, sendEmail: () => {}, ...extra });
    const plain = open({});
    plain.data((d) => {
      d.add(people, { name: 'a', email: 'a@x.co', role: 'admin' });
      d.add(people, { name: 'b', email: 'A@x.co', role: 'admin' });
    });
    await plain.close();
    assert.throws(() => open({ users: config.users! }), /same email.*people/s);
    temp.remove();
  });

  it('the users table is checked', () => {
    const temp = tempDir();
    const bad = table('bad', { email: t.text(), role: t.choice('a') });
    const open = (extra: Partial<Config>) => () => createApp({ db: temp.db, auth: { secret: SECRET }, sendEmail: () => {}, ...extra });
    assert.throws(open({ tables: [bad], users: { table: bad, email: 'email', role: 'role' } }), /email: Email/);
    assert.throws(open({ users: config.users! }), /not registered/);
    assert.throws(open({ tables: [people], users: config.users!, auth: () => null }), /authenticate/);
    temp.remove();
  });
});

describe('the first person', () => {
  it('is added from the command line, with other fields', async () => {
    const temp = tempDir();
    const settings = { ...config, db: temp.db };
    const said: string[] = [];
    const run = (...argv: string[]) => {
      const { log, error } = console;
      console.log = console.error = (line: string) => void said.push(line);
      process.exitCode = 0;
      try {
        return [addUserCommand(settings, argv), process.exitCode];
      } finally {
        Object.assign(console, { log, error });
        process.exitCode = 0;
      }
    };
    assert.deepEqual(run('--dev'), [false, 0]);
    assert.deepEqual(run('--add-user', 'a@x.co', 'admin'), [true, 1]);
    assert.match(said.at(-1)!, /name.*--add-user a@x\.co admin --field name="NAME"/s);
    assert.deepEqual(run('--add-user', 'a@x.co', 'chief', '--field', 'name=A'), [true, 1]);
    assert.match(said.at(-1)!, /role.*admin, driver/s);
    assert.deepEqual(run('--add-user', 'a@x.co', 'admin', '--field', 'name=A', '--field', 'shoe=4'), [true, 1]);
    assert.match(said.at(-1)!, /shoe/);
    assert.deepEqual(run('--add-user', 'a@x.co', 'admin', '--field', 'name=A=B', '--field', 'phone=12'), [true, 0]);
    assert.deepEqual(run('--add-user', 'A@X.co', 'admin', '--field', 'name=A'), [true, 1]);
    assert.match(said.at(-1)!, /already/);
    assert.throws(() => addUser(settings, 'nope', 'admin', { name: 'x' }), /email/);
    const made = addUser(settings, 'b@x.co', 'driver', { name: 'B' });
    assert.ok(made.id);
    assert.deepEqual(run('--add-user', 'b@x.co', 'driver', '--empty-list', '--sign-out', 'a@x.co'), [true, 1]);
    assert.deepEqual(run('--sign-out', 'a@x.co'), [true, 0]);
    const check = createApp({ ...settings, auth: { secret: SECRET }, sendEmail: () => {} });
    assert.deepEqual(check.data((d) => d.list(people).map((p) => [p.name, p.phone])), [['A=B', '12'], ['B', null]]);
    await check.close();
    temp.remove();
  });
});

describe('where codes go', () => {
  it('in dev without a sender: the terminal only, and headers still work', async () => {
    delete process.env.LAKON_SECRET;
    const h = await start({ ...settings, auth: { dev: true }, devHeaders: true });
    h.app.data((d) => d.add(people, { name: 'N', email: 'a@x.co', role: 'admin' }));
    const reply = await h.call('POST', '/_signin', { role: null, body: { email: 'a@x.co' } });
    await h.app.tick();
    assert.equal(reply.status, 200);
    const line = h.logs.find((l) => l.includes('a@x.co') && /\d{8}/.test(l))!;
    assert.equal(h.app.outbox().length, 0);
    const verified = await h.call('POST', '/_signin/verify', { role: null, body: { challenge: reply.body.challenge, code: codeIn(line) } });
    assert.equal(verified.status, 200);
    const me = await h.call('GET', '/_me', { role: null, headers: { authorization: `Bearer ${verified.body.token}` } });
    assert.equal(me.status, 200);
    assert.equal((await h.call('GET', '/people', { role: null, headers: { 'x-user': 'u', 'x-role': 'admin' } })).status, 200);
    await h.close();
  });

  it('otherwise a sender is required, and the message says what to configure', () => {
    const temp = tempDir();
    assert.throws(() => createApp({ ...config, db: temp.db, auth: { secret: SECRET } }), /LAKON_EMAIL_WEBHOOK_URL.*LAKON_EMAIL_WEBHOOK_KEY/s);
    process.env.LAKON_EMAIL_WEBHOOK_URL = 'https://mail.example/send';
    assert.throws(() => createApp({ ...config, db: temp.db, auth: { secret: SECRET } }), /LAKON_EMAIL_WEBHOOK_KEY/);
    delete process.env.LAKON_EMAIL_WEBHOOK_URL;
    temp.remove();
  });

  it('the webhook sender posts JSON with a bearer key and follows no redirect', async () => {
    const seen: any[] = [];
    process.env.LAKON_EMAIL_WEBHOOK_URL = 'https://mail.example/send';
    process.env.LAKON_EMAIL_WEBHOOK_KEY = 'k-123';
    const h = await start({
      ...settings,
      transport: async (hop) => {
        seen.push(hop);
        return { status: 200 };
      },
    });
    delete process.env.LAKON_EMAIL_WEBHOOK_URL;
    delete process.env.LAKON_EMAIL_WEBHOOK_KEY;
    h.app.data((d) => d.add(people, { name: 'N', email: 'a@x.co', role: 'admin' }));
    await h.call('POST', '/_signin', { role: null, body: { email: 'a@x.co' } });
    await h.app.tick();
    assert.equal(seen[0].url.href, 'https://mail.example/send');
    assert.equal(seen[0].headers.authorization, 'Bearer k-123');
    assert.deepEqual(Object.keys(JSON.parse(seen[0].body)), ['to', 'subject', 'body']);
    await h.close();
    const moved = webhookEmail({ url: 'https://mail.example/', key: 'k', transport: async () => ({ status: 307, location: 'https://other.example/' }) });
    await assert.rejects(async () => moved({ to: 'a@x.co', subject: 's', body: 'b', key: 'i' }), /307/);
  });

  it('a failing sender logs without the code', async () => {
    let body = '';
    const a = await app({
      sendEmail: (mail) => {
        body = mail.body;
        throw new Error('down');
      },
    });
    a.add('a@x.co');
    assert.equal((await a.post('/_signin', { email: 'a@x.co' })).status, 200);
    await a.h.app.tick();
    const logs = a.h.logs.join('\n');
    assert.match(logs, /down/);
    assert.ok(!logs.includes(codeIn(body)));
    await a.h.close();
  });
});

it('two processes share codes, limits and tokens', async () => {
  const temp = tempDir();
  const record = join(temp.dir, 'codes.txt');
  const children = [0, 1].map(() => fork(join(import.meta.dirname, 'signin-child.ts'), [temp.db, record, SECRET]));
  const [one, two] = await Promise.all(children.map((child) => new Promise<string>((done) => child.once('message', (m) => done(m as string)))));
  addUser({ ...config, db: temp.db }, 'a@x.co', 'admin', { name: 'A' });
  const post = (base: string, path: string, body: unknown) =>
    fetch(`${base}/_api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const codes = () => (existsSync(record) ? readFileSync(record, 'utf8').match(/\b\d{8}\b/g)! : []);
  const waitFor = async (n: number) => {
    while (codes().length < n) await new Promise((done) => setTimeout(done, 10));
  };
  const { challenge } = (await (await post(one!, '/_signin', { email: 'a@x.co' })).json()) as { challenge: string };
  await waitFor(1);
  // The same code to both at once: exactly one gets in.
  const replies = await Promise.all([one!, two!, one!, two!].map((base) => post(base, '/_signin/verify', { challenge, code: codes()[0] })));
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 400, 400, 400]);
  const { token } = (await replies.find((r) => r.status === 200)!.json()) as { token: string };
  const me = (base: string) => fetch(`${base}/_api/_me`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.status);
  assert.equal(await me(two!), 200);
  // The limit is shared too: four codes an hour for one email from one address.
  for (let i = 0; i < 10; i++) await post(i % 2 ? one! : two!, '/_signin', { email: 'a@x.co' });
  await waitFor(4);
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(codes().length, 4);
  await fetch(`${two}/_api/_signout`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  assert.equal(await me(one!), 401);
  const exits = children.map((child) => new Promise((done) => child.on('exit', done)));
  for (const child of children) child.send('stop');
  await Promise.all(exits);
  temp.remove();
});

it('add-user distinguishes empty lists from literal text and checks the list rules', async () => {
  const temp = tempDir();
  const accounts = table('accounts', { email: t.email(), role: t.choice('member'), tags: t.list(t.text()), days: t.list(t.number()), names: t.list(t.text()).min(1) });
  const settings = { db: temp.db, tables: [accounts], users: { table: accounts, email: 'email', role: 'role' } };
  const output: string[] = [];
  const run = (...fields: string[]) => {
    const { log, error } = console;
    const old = process.exitCode;
    try {
      console.log = console.error = (line: string) => void output.push(line);
      process.exitCode = 0;
      addUserCommand(settings, ['--add-user', 'a@x.co', 'member', '--field', 'tags=[]', ...fields]);
      return process.exitCode;
    } finally {
      Object.assign(console, { log, error });
      process.exitCode = old;
    }
  };
  try {
    assert.equal(run('--field', 'names=Lee'), 1);
    assert.match(output.at(-1)!, /--empty-list days/);
    assert.equal(run('--empty-list', 'days', '--empty-list', 'names'), 1);
    assert.equal(run('--empty-list', 'days', '--field', 'days=2', '--field', 'names=Lee'), 1);
    assert.equal(run('--field', 'days=2', '--empty-list', 'days', '--field', 'names=Lee'), 1);
    assert.equal(run('--empty-list', 'email', '--empty-list', 'days', '--field', 'names=Lee'), 1);
    assert.equal(run('--empty-list', 'days', '--field', 'names=Lee'), 0);
    const check = createApp({ ...settings, auth: { secret: SECRET }, sendEmail: () => {} });
    try {
      assert.deepEqual(check.data(d => d.list(accounts).map(p => [p.tags, p.days, p.names])), [[['[]'], [], ['Lee']]]);
    } finally {
      await check.close();
    }
  } finally {
    temp.remove();
  }
});
