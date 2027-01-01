// Sign-in by password, attacked over real HTTP.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { inspect } from 'node:util';
import { addUser, addUserCommand, createApp, flow, route, seed, t, table, type Config } from '../index.ts';
import { page, site, view as v } from '../site/index.ts';
import { Busy, Password } from '../password.ts';
import { addUsername } from '../signin.ts';
import { SECRET, start, tempDir } from './helpers.ts';

const people = table('people', { name: t.text(), email: t.email(), role: t.choice('admin', 'member') });
type Mail = { to: string; subject: string; body: string; key: string };
type Person = { id: string; name: string; email: string; role: 'admin' | 'member' };

const added = (role: 'admin' | 'member') => (ctx: any) => ctx.add(people, { name: ctx.inputs.name, email: ctx.inputs.email, role }, ctx.inputs.password);
const input = { name: t.text(), email: t.email(), password: t.password() };
const routes = [
  route('POST', '/register', { allow: 'anyone', input }, (ctx) => {
    ctx.require(!ctx.list(people).some((p) => p.email === ctx.inputs.email), 'That email is already registered.');
    added('member')(ctx);
    return { ok: true };
  }),
  route('POST', '/people', { allow: ['admin'], input }, added('member')),
  route('GET', '/people', { allow: ['admin'] }, (ctx) => ctx.list(people)),
];
const USERS = { table: people, email: 'email', role: 'role', password: 'password' };

const codeIn = (text: string) => /\b\d{8}\b/.exec(text)![0];
const MINUTE = 60_000;

// A failed assertion must not leave a listening server keeping the test process alive.
// Some tests also close early to reopen the same database. Both closes are idempotent.
const servers = new Set<Awaited<ReturnType<typeof start>>>();
afterEach(async () => {
  const open = [...servers];
  servers.clear();
  await Promise.all(open.map((h) => h.close()));
});

async function app(extra: Partial<Config> = {}) {
  const mails: Mail[] = [];
  const replies: string[] = [];
  const h = await start({ tables: [people], routes, users: USERS, sendEmail: (mail) => void mails.push(mail), trustProxy: true, sendDelayMs: 0, openWrites: false, ...extra });
  servers.add(h);
  const post = async (path: string, body: unknown, address = '10.0.0.1', headers: Record<string, string> = {}) => {
    const reply = await h.call('POST', path, { role: null, body, headers: { 'x-forwarded-for': address, ...headers } });
    replies.push(JSON.stringify([reply.body, [...reply.headers]]));
    return reply;
  };
  /** The code of the mail sent since `before` mails, if one was. */
  const mailed = async (before: number) => {
    await h.app.tick();
    return mails.length > before ? codeIn(mails.at(-1)!.body) : null;
  };
  const ask = async (path: string, body: object, address?: string) => {
    const before = mails.length;
    const reply = await post(path, body, address);
    return { reply, challenge: reply.body?.challenge as string, code: await mailed(before) };
  };
  const byCode = (email: string, address?: string) => ask('/_signin', { email }, address);
  const byPassword = (email: string, password: string, address?: string) => ask('/_signin/password', { email, password }, address);
  const verify = (challenge: string, code: string, address?: string, password?: string) =>
    post('/_signin/verify', password === undefined ? { challenge, code } : { challenge, code, password }, address);
  const register = (email: string, password: string, address?: string) => post('/register', { name: 'N', email, password }, address);
  /** Registers and confirms: the person ends up signed in. */
  const join = async (email: string, password: string, address?: string) => {
    assert.equal((await register(email, password, address)).status, 200);
    const sent = await byPassword(email, password, address);
    const done = await verify(sent.challenge, sent.code!, address);
    assert.equal(done.status, 200);
    return done.body.token as string;
  };
  const as = (token: string, method: string, path: string, body?: unknown) => h.call(method, path, { role: null, body, headers: { authorization: `Bearer ${token}` } });
  const person = (email: string) => h.app.data((d) => d.list(people)).find((p) => p.email === email) as Person;
  return { h, mails, replies, post, byCode, byPassword, verify, register, join, as, person };
}
type App = Awaited<ReturnType<typeof app>>;

/** Whether this password signs in, from a network of its own. */
let networks = 0;
const signsIn = async (a: App, email: string, password: string, address = `10.99.${++networks}.1`) => !!(await a.byPassword(email, password, address)).reply.body.token;

const SECRETLY = 'correct horse battery';

describe('registering and signing in with a password', () => {
  it('goes on to a code the first time, and by password from then on', async () => {
    const a = await app();
    assert.equal((await a.register('ann@x.co', SECRETLY)).status, 200);
    const first = await a.byPassword('ann@x.co', SECRETLY);
    assert.deepEqual(Object.keys(first.reply.body), ['challenge']);
    assert.ok(first.code, 'a code is emailed');
    const done = await a.verify(first.challenge, first.code);
    assert.equal(done.status, 200);
    assert.deepEqual(Object.keys(done.body.user), ['id', 'role', 'email']);
    const again = await a.byPassword('  ANN@x.co ', SECRETLY, '10.3.0.1');
    assert.equal(again.code, null);
    assert.deepEqual(Object.keys(again.reply.body).sort(), ['token', 'user']);
    assert.equal((await a.as(again.reply.body.token, 'GET', '/_me')).status, 200);
  });

  it('keeps the browser token in a cookie that no script reads', async () => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY);
    const reply = await a.post('/_signin/password', { email: 'ann@x.co', password: SECRETLY }, '10.0.0.1', { 'x-lakon-client': 'web', 'sec-fetch-site': 'same-origin' });
    assert.equal(reply.status, 200);
    assert.deepEqual(Object.keys(reply.body), ['user']);
    assert.match(reply.headers.get('set-cookie')!, /HttpOnly/);
    // And a page of another site gets nothing.
    assert.equal((await a.post('/_signin/password', { email: 'ann@x.co', password: SECRETLY }, '10.0.0.1', { 'sec-fetch-site': 'cross-site' })).status, 403);
  });

  it('takes a password as it was typed, spaces and all, in either spelling of an accent', async () => {
    const a = await app();
    const typed = '  caf\u00e9 au lait  ';
    await a.join('ann@x.co', typed);
    assert.ok(await signsIn(a, 'ann@x.co', typed));
    assert.ok(await signsIn(a, 'ann@x.co', typed.normalize('NFD')));
    assert.ok(!(await signsIn(a, 'ann@x.co', typed.trim())));
    assert.ok(!(await signsIn(a, 'ann@x.co', typed.toUpperCase())));
  });

  it('counts code points: 8 to 200, nothing common, not their email', async () => {
    const a = await app();
    const sent = async (password: unknown, email = 'n@x.co') => {
      const reply = await a.post('/register', { name: 'N', email, password }, `10.4.${++networks}.1`);
      return reply.status === 200 ? 'ok' : (reply.body.fields?.password as string);
    };
    assert.equal(await sent('\u{1F600}\u{1F601}\u{1F602}\u{1F603}\u{1F604}\u{1F605}\u{1F606}'), 'Use 8 characters or more');
    assert.equal(await sent('\u{1F600}\u{1F601}\u{1F602}\u{1F603}\u{1F604}\u{1F605}\u{1F606}\u{1F607}', 'e@x.co'), 'ok');
    assert.equal(await sent('ab'.repeat(100), 'long@x.co'), 'ok');
    assert.equal(await sent(`${'ab'.repeat(100)}c`), 'Use 200 characters or fewer');
    assert.equal(await sent('x'.repeat(10_000)), 'Use 200 characters or fewer');
    assert.equal(await sent('PassWord123'), 'That password is too common');
    assert.equal(await sent('aaaaaaaaaa'), 'That password is too common');
    assert.equal(await sent('abc\ud800defgh'), 'Not valid text');
    assert.equal(await sent(123456789), 'Enter text');
    assert.equal(await sent(''), 'Required');
    assert.equal(await sent('Same@X.co', 'same@x.co'), 'Use something other than your email');
    assert.equal(a.person('same@x.co'), undefined);
    assert.equal((await a.h.call('GET', `/people?password=${SECRETLY}`, { role: null })).status, 401);
  });
});

describe('taking over an account', () => {
  it('by registering first: the owner signing in by code drops the password', async () => {
    const a = await app();
    await a.register('victim@x.co', 'attackers own one', '10.6.0.1');
    const owner = await a.byCode('victim@x.co');
    assert.equal((await a.verify(owner.challenge, owner.code!)).status, 200);
    const later = await a.byPassword('victim@x.co', 'attackers own one', '10.6.0.1');
    assert.equal(later.reply.body.token, undefined);
    assert.equal(later.code, null, 'the password is gone, so nothing is sent for it');
  });

  it('by a manager: a starting password does not work without the emailed code, and a code for something else drops it', async () => {
    const a = await app();
    a.h.app.data((d) => d.add(people, { name: 'Boss', email: 'boss@x.co', role: 'admin' }));
    const boss = await a.byCode('boss@x.co');
    const token = (await a.verify(boss.challenge, boss.code!)).body.token;
    const made = await a.as(token, 'POST', '/people', { name: 'N', email: 'new@x.co', password: 'starting one 1' });
    assert.equal(made.status, 200);
    assert.deepEqual(Object.keys(made.body).sort(), ['email', 'id', 'name', 'role']);
    assert.ok(!(await signsIn(a, 'new@x.co', 'starting one 1')), 'not without the code');
    const own = await a.byCode('new@x.co');
    await a.verify(own.challenge, own.code!, undefined, 'one of their own');
    const after = await a.byPassword('new@x.co', 'starting one 1', '10.6.1.1');
    assert.equal(after.reply.body.token, undefined);
    assert.equal(after.code, null);
  });

  it('by starting a sign-in with the password: the code of another sign-in does not confirm it', async () => {
    const a = await app();
    await a.register('victim@x.co', 'attackers own one', '10.6.2.1');
    const theirs = await a.byPassword('victim@x.co', 'attackers own one', '10.6.2.1');
    const owner = await a.byCode('victim@x.co');
    assert.equal((await a.verify(owner.challenge, owner.code!)).status, 200);
    // Their own challenge and code are still good for them alone, and confirm nothing now.
    assert.ok(!(await signsIn(a, 'victim@x.co', 'attackers own one')));
    assert.ok(theirs.challenge);
  });

  it('with a code sent to an address the person has since left: nothing is confirmed, nobody signed in', async () => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY);
    const annRow = a.person('ann@x.co');
    a.h.app.data((d) => void d.set(people, annRow, { email: 'tmp@x.co' }));
    const sent = await a.byPassword('tmp@x.co', SECRETLY, '10.6.4.1');
    const tmpRow = a.person('tmp@x.co');
    a.h.app.data((d) => void d.set(people, tmpRow, { email: 'new@x.co' }));
    const used = await a.verify(sent.challenge, sent.code!, '10.6.4.1');
    assert.equal(used.status, 400);
    assert.ok(!(await signsIn(a, 'new@x.co', SECRETLY)));
  });

  it('by changing the address: confirmation does not follow it, nor come back', async () => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY);
    const ann = a.person('ann@x.co');
    a.h.app.data((d) => void d.set(people, ann, { email: 'other@x.co' }));
    assert.ok(!(await signsIn(a, 'other@x.co', SECRETLY)));
    const moved = a.person('other@x.co');
    a.h.app.data((d) => void d.set(people, moved, { email: 'ann@x.co' }));
    assert.ok(!(await signsIn(a, 'ann@x.co', SECRETLY)));
    // The one who knows the password and reads the address confirms it again.
    const sent = await a.byPassword('ann@x.co', SECRETLY, '10.6.3.1');
    await a.verify(sent.challenge, sent.code!, '10.6.3.1');
    assert.ok(await signsIn(a, 'ann@x.co', SECRETLY));
  });
});

describe('guessing', () => {
  it('answers an unknown address, a wrong password and an unconfirmed one alike, and as slowly', async () => {
    const a = await app();
    await a.join('known@x.co', SECRETLY);
    await a.register('new@x.co', SECRETLY);
    const measure = async (email: string, password: string, i: number) => {
      const began = performance.now();
      const reply = await a.post('/_signin/password', { email, password }, `10.7.${i}.1`);
      const took = performance.now() - began;
      assert.deepEqual([reply.status, Object.keys(reply.body), reply.body.challenge.length], [200, ['challenge'], 43]);
      return took;
    };
    const times: Record<string, number[]> = { unknown: [], wrong: [], unconfirmed: [] };
    for (let i = 0; i < 5; i++) {
      times.unknown!.push(await measure(`nobody${i}@x.co`, SECRETLY, i));
      times.wrong!.push(await measure('known@x.co', 'not the password', 10 + i));
      times.unconfirmed!.push(await measure('new@x.co', 'not the password', 20 + i));
    }
    const middle = Object.values(times).map((list) => list.sort((x, y) => x - y)[2]!);
    console.log(`# hash-bound replies, median ms: unknown ${middle[0]!.toFixed(0)}, wrong ${middle[1]!.toFixed(0)}, unconfirmed ${middle[2]!.toFixed(0)}`);
    assert.ok(Math.max(...middle) - Math.min(...middle) < 100, String(middle));
  });

  it('gives 50 guesses sent at once no more tries than one after another', async () => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY);
    const statuses = async (address: (i: number) => string) => {
      const all = await Promise.all(Array.from({ length: 50 }, (_, i) => a.post('/_signin/password', { email: 'ann@x.co', password: `guess number ${i}` }, address(i))));
      return all.map((reply) => reply.status);
    };
    const one = await statuses(() => '10.8.0.1');
    assert.equal(one.filter((s) => s === 200).length, 5);
    assert.equal(one.filter((s) => s === 429).length, 45);
    a.h.clock.now += 61 * MINUTE;
    const many = await statuses((i) => `10.8.${i + 1}.1`);
    // Ten an hour for the address, however many networks, and three kept for networks that are new to it.
    assert.ok(many.filter((s) => s === 200).length <= 13, String(many));
    assert.ok(many.every((s) => [200, 429, 503].includes(s)), String(many));
  });

  it('stops one network that tries many addresses', async () => {
    const a = await app();
    const seen = [];
    for (let i = 0; i < 25; i++) seen.push((await a.post('/_signin/password', { email: `p${i}@x.co`, password: SECRETLY }, '10.9.0.1')).status);
    assert.equal(seen.filter((s) => s === 200).length, 20);
    assert.equal(seen.at(-1), 429);
  });

  it('cannot shut the owner out: their known network keeps its own allowance, and the code always works', async () => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY, '10.10.0.1');
    a.h.clock.now += 61 * MINUTE;
    let last = 0;
    for (let i = 0; i < 40; i++) {
      if (i % 8 === 0) a.h.clock.now += 61 * MINUTE;
      last = (await a.post('/_signin/password', { email: 'ann@x.co', password: `guess number ${i}` }, `10.10.${i + 1}.1`)).status;
    }
    assert.equal(last, 429, 'the day is spent for strangers');
    assert.ok(await signsIn(a, 'ann@x.co', SECRETLY, '10.10.0.1'));
    assert.equal((await a.post('/_signin/password', { email: 'ann@x.co', password: SECRETLY }, '10.10.200.1')).status, 429);
    const code = await a.byCode('ann@x.co', '10.10.200.1');
    assert.equal((await a.verify(code.challenge, code.code!, '10.10.200.1')).status, 200);
    assert.ok(await signsIn(a, 'ann@x.co', SECRETLY, '10.10.200.1'), 'and that network is known now');
  });

  it('keeps a confirmed password when the server starts again with another secret', async () => {
    const temp = tempDir();
    const a = await app({ db: temp.db });
    await a.join('ann@x.co', SECRETLY);
    await a.h.close();
    const b = await app({ db: temp.db, auth: { secret: `another-${SECRET}` } });
    assert.ok(await signsIn(b, 'ann@x.co', SECRETLY));
    const code = await b.byCode('ann@x.co', '10.19.0.1');
    await b.verify(code.challenge, code.code!, '10.19.0.1');
    assert.ok(await signsIn(b, 'ann@x.co', SECRETLY), 'and a code does not drop it');
    await b.h.close();
    temp.remove();
  });

  it('keeps its counts over a restart', async () => {
    const temp = tempDir();
    const a = await app({ db: temp.db });
    for (let i = 0; i < 5; i++) await a.post('/_signin/password', { email: 'ann@x.co', password: SECRETLY }, '10.11.0.1');
    await a.h.close();
    const b = await app({ db: temp.db });
    assert.equal((await b.post('/_signin/password', { email: 'ann@x.co', password: SECRETLY }, '10.11.0.1')).status, 429);
    await b.h.close();
    temp.remove();
  });

  it('turns a flood away with 503 and a time to come back, keeps answering, and charges nothing for those', async (t) => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY);
    // Hold the requests just before the real queue. HTTP arrivals can be farther
    // apart than a hash takes, in which case another request legitimately fits.
    const count = 90;
    const matches = Password.prototype.matches;
    let arrived = 0;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { release = resolve; });
    const gate = t.mock.method(Password.prototype, 'matches', async function (this: Password, ...args: Parameters<typeof matches>) {
      if (++arrived === count) release();
      await ready;
      return matches.apply(this, args);
    });
    const health: number[] = [];
    let flooding = true;
    const watch = (async () => {
      while (flooding) {
        const began = performance.now();
        await a.h.call('GET', '/_health', { role: null });
        health.push(performance.now() - began);
        await new Promise((next) => setTimeout(next, 20));
      }
    })();
    const began = performance.now();
    const request = (i: number) => a.post('/_signin/password', { email: `f${i}@x.co`, password: SECRETLY }, `10.12.${i}.1`);
    // An early HTTP error must also release anyone already waiting.
    const all = await Promise.all(Array.from({ length: count }, (_, i) => request(i).finally(release))).finally(async () => {
      flooding = false;
      await watch;
      gate.mock.restore();
    });
    const took = performance.now() - began;
    assert.equal(arrived, count);
    assert.ok(all.every((reply) => reply.status === 200 || reply.status === 503));
    const busy = all.filter((reply) => reply.status === 503);
    // Two at once and 64 in line.
    assert.equal(busy.length, 24, String(all.map((reply) => reply.status)));
    assert.ok(busy.every((reply) => reply.headers.get('retry-after') === '1'));
    console.log(`# flood of 90 networks: 66 hashed in ${took.toFixed(0)} ms, 24 turned away; slowest health check ${Math.max(...health).toFixed(0)} ms`);
    assert.ok(Math.max(...health) < 500);
    // Refunded: the one turned away has as many tries left as before.
    const refused = all.findIndex((reply) => reply.status === 503);
    for (let i = 0; i < 5; i++) assert.equal((await request(refused)).status, 200);
    assert.equal((await request(refused)).status, 429);
  });
});

describe('a new password', () => {
  it('comes with a code, ends every other session, and tells them', async () => {
    const a = await app();
    const token = await a.join('ann@x.co', SECRETLY);
    const other = (await a.byPassword('ann@x.co', SECRETLY, '10.13.0.1')).reply.body.token;
    const waiting = await a.byCode('ann@x.co', '10.13.0.2');
    const sent = await a.byCode('ann@x.co', '10.13.0.3');
    // Neither a short one nor their own email spends the code.
    for (const bad of ['short', 'ann@x.co']) {
      const reply = await a.verify(sent.challenge, sent.code!, '10.13.0.3', bad);
      assert.equal(reply.status, 400);
      assert.ok(reply.body.fields.password, String(reply.body.error));
    }
    const done = await a.verify(sent.challenge, sent.code!, '10.13.0.3', 'a brand new one');
    assert.equal(done.status, 200);
    await a.h.app.tick();
    assert.equal(a.mails.at(-1)!.subject, 'Your password was changed');
    assert.ok(!a.mails.at(-1)!.body.includes('a brand new one'));
    for (const old of [token, other]) assert.equal((await a.as(old, 'GET', '/_me')).status, 401);
    assert.equal((await a.as(done.body.token, 'GET', '/_me')).status, 200);
    assert.equal((await a.verify(waiting.challenge, waiting.code!, '10.13.0.2')).status, 400, 'a code on its way is ended too');
    assert.ok(!(await signsIn(a, 'ann@x.co', SECRETLY)));
    assert.ok(await signsIn(a, 'ann@x.co', 'a brand new one'));
  });

  it('is not taken with a wrong code, which counts as a try and costs no hashing', async () => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY);
    const sent = await a.byCode('ann@x.co', '10.14.0.1');
    const wrong = sent.code === '00000000' ? '11111111' : '00000000';
    const began = performance.now();
    for (let i = 0; i < 5; i++) assert.equal((await a.verify(sent.challenge, wrong, '10.14.0.1', 'a brand new one')).status, 400);
    assert.ok(performance.now() - began < 400);
    assert.equal((await a.verify(sent.challenge, sent.code!, '10.14.0.1', 'a brand new one')).status, 400, 'the tries are spent');
    assert.ok(await signsIn(a, 'ann@x.co', SECRETLY));
  });

  it('sent twice at once is set once', async () => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY);
    const sent = await a.byCode('ann@x.co', '10.15.0.1');
    const both = await Promise.all(['the first of two', 'the second of two'].map((password) => a.verify(sent.challenge, sent.code!, '10.15.0.1', password)));
    assert.deepEqual(both.map((reply) => reply.status).sort(), [200, 400]);
  });
});

describe('what changes while a password is being hashed', () => {
  const during = async (change: (a: App, ann: Person) => void) => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY);
    const ann = a.person('ann@x.co');
    const pending = a.post('/_signin/password', { email: 'ann@x.co', password: SECRETLY }, '10.16.0.1');
    await new Promise((next) => setTimeout(next, 50));
    change(a, ann);
    const reply = await pending;
    assert.equal(reply.body.token, undefined, JSON.stringify(reply.body));
    await a.h.close();
  };

  it('a removed person is not signed in', () => during((a, ann) => a.h.app.data((d) => d.remove(people, ann))));
  it('nor one whose address changed', () => during((a, ann) => a.h.app.data((d) => void d.set(people, ann, { email: 'new@x.co' }))));
});

describe('what never leaves or stays', () => {
  it('is no field: rows cannot be given or changed one, and command lines refuse it', async () => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY);
    const ann = a.person('ann@x.co');
    assert.deepEqual(Object.keys(ann).sort(), ['email', 'id', 'name', 'role']);
    assert.throws(() => a.h.app.data((d) => void d.set(people, ann, { password: 'x' } as never)), /no field password/);
    const config = { db: a.h.db, tables: [people], users: USERS };
    assert.throws(() => addUser(config, 'b@x.co', 'member', { name: 'B', password: SECRETLY }), /add-user takes no password/);
    assert.throws(() => seed(config, { people: [{ name: 'B', email: 'b@x.co', role: 'member', password: SECRETLY }] }), /cannot be seeded/);
    // Without one they are added as before, and sign in by code.
    addUser(config, 'b@x.co', 'member', { name: 'B' });
    seed(config, { people: [{ name: 'C', email: 'c@x.co', role: 'member' }] });
    assert.ok((await a.byCode('b@x.co')).code);
  });

  it('is opaque on the server', async () => {
    const password = new Password(SECRETLY, 'password');
    assert.throws(() => String(password), /cannot be read/);
    assert.throws(() => `${password}`, /cannot be read/);
    assert.throws(() => '' + password, /cannot be read/);
    assert.equal(JSON.stringify({ password }), '{"password":null}');
    assert.ok(!inspect(password, { showHidden: true, depth: 5 }).includes(SECRETLY));
  });

  it('goes with the person', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const a = await app();
    await a.join('ann@x.co', SECRETLY);
    const ann = a.person('ann@x.co');
    a.h.app.data((d) => d.remove(people, ann));
    const db = new DatabaseSync(a.h.db);
    assert.equal((db.prepare('SELECT count(*) AS n FROM lk_passwords').get() as { n: number }).n, 0);
    db.close();
  });

  it('is in no reply, log, mail, table or file', async () => {
    const canary = 'canary-5f1c9e-zebra';
    const fresh = 'canary-9a2d7b-otter';
    const temp = tempDir();
    const a = await app({ db: temp.db });
    await a.join('ann@x.co', canary);
    await a.byPassword('ann@x.co', canary, '10.17.0.1');
    await a.byPassword('ann@x.co', `${canary}-wrong`, '10.17.0.2');
    await a.register('ann@x.co', canary);
    await a.post('/register', { name: 'N', email: 'bad', password: canary });
    await a.post('/register', { name: 'N', email: 'q@x.co', password: canary, extra: 1 });
    await a.post('/_signin/password', `{"email":"ann@x.co","password":"${canary}"`);
    const sent = await a.byCode('ann@x.co', '10.17.0.3');
    await a.verify(sent.challenge, sent.code!, '10.17.0.3', fresh);
    await a.h.app.tick();
    const places = [a.replies.join('\n'), a.h.logs.join('\n'), JSON.stringify(a.mails)];
    for (const file of [temp.db, `${temp.db}-wal`]) if (existsSync(file)) places.push(readFileSync(file, 'latin1'));
    for (const place of places) assert.ok(!place.includes('canary-'), place.slice(Math.max(0, place.indexOf('canary-') - 80), place.indexOf('canary-') + 40));
    await a.h.close();
    assert.ok(!readFileSync(temp.db, 'latin1').includes('canary-'));
    temp.remove();
  });

  it('is not put in a page or an address: a website form cannot reach such a route, and a query is not read', async () => {
    const canary = 'canary-77b0aa-heron';
    const form = v.form('Join', { send: '/register', toast: 'Done' }, [{ name: 'name', type: 'text', label: 'Name' }, { name: 'email', type: 'email', label: 'Email' }]);
    const a = await app({ site: site({ name: 'S', pages: [page({ path: '/', title: 'Join', render: () => form })] }) });
    const html = await (await fetch(a.h.url)).text();
    const key = /name="_send" value="([\w-]+)"/.exec(html)![1]!;
    const posted = await fetch(a.h.url, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' },
      body: new URLSearchParams({ _send: key, name: 'N', email: 'page@x.co', password: canary }).toString(),
    });
    assert.equal(posted.status, 404);
    const said = [await posted.text(), JSON.stringify([...posted.headers])];
    assert.equal(a.person('page@x.co'), undefined);
    for (const path of ['/register', '/_signin/password', '/_signin/verify']) {
      const reply = await a.post(`${path}?password=${canary}`, { name: 'N', email: 'bad' });
      assert.equal(reply.status, 400);
      said.push(JSON.stringify([reply.body, [...reply.headers]]));
    }
    for (const place of [...said, a.h.logs.join('\n'), JSON.stringify(a.mails)]) assert.ok(!place.includes(canary), place.slice(0, 200));
  });

  it('is deleted when the option is turned off, and stays deleted when it is turned on again', async () => {
    const temp = tempDir();
    // Made before there was any option.
    const plain = { db: temp.db, tables: [people], users: { table: people, email: 'email', role: 'role' }, auth: { secret: SECRET }, sendEmail: () => {}, pollMs: 0 } satisfies Config;
    const old = createApp(plain);
    old.data((d) => d.add(people, { name: 'Old', email: 'old@x.co', role: 'member' }));
    await old.close();
    const on = await app({ db: temp.db });
    await on.join('ann@x.co', SECRETLY);
    const reset = await on.byCode('old@x.co', '10.18.0.1');
    assert.equal((await on.verify(reset.challenge, reset.code!, '10.18.0.1', 'old but now with one')).status, 200);
    assert.ok(await signsIn(on, 'old@x.co', 'old but now with one'));
    await on.h.close();
    const logs: string[] = [];
    const off = createApp({ ...plain, log: (line) => logs.push(line) });
    await off.close();
    assert.match(logs.join('\n'), /2 stored passwords were deleted/);
    const again = await app({ db: temp.db });
    assert.ok(!(await signsIn(again, 'ann@x.co', SECRETLY)));
    assert.ok(!(await signsIn(again, 'old@x.co', 'old but now with one')));
    await again.h.close();
    temp.remove();
  });

  it('is not there to be tried without the option', async () => {
    const a = await app({ users: { table: people, email: 'email', role: 'role' }, routes: [] });
    assert.equal((await a.post('/_signin/password', { email: 'a@x.co', password: SECRETLY })).status, 404);
    const sent = await a.byCode('a@x.co');
    assert.equal((await a.verify(sent.challenge, '00000000', undefined, SECRETLY)).body.fields.password, 'Unknown field');
    await a.h.close();
    assert.throws(() => createApp({ db: ':memory:', tables: [people], routes, users: { table: people, email: 'email', role: 'role' }, auth: { secret: SECRET }, sendEmail: () => {} }), /names no password field/);
  });
});

// What an independent review of the built code found. Each of these failed on it.

/** Everything the database has on disk. */
const onDisk = (db: string) => [db, `${db}-wal`].map((file) => (existsSync(file) ? readFileSync(file, 'latin1') : '')).join('');

describe('after the review: limits and the line for hashing', () => {
  it('does not count right sign-ins as wrong ones when the clock moves between two readings', async () => {
    let readings = 0;
    // The real clock, and no two readings alike.
    const a = await app({ clock: () => Date.now() + readings++ });
    await a.join('ann@x.co', SECRETLY);
    for (let i = 0; i < 40; i++) assert.ok(await signsIn(a, 'ann@x.co', SECRETLY, '10.20.0.1'), `sign-in ${i + 1}`);
  });

  it('limits right sign-ins from one network too', async () => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY, '10.21.0.1');
    let done = 0;
    while (done < 120 && (await signsIn(a, 'ann@x.co', SECRETLY, '10.21.0.1'))) done++;
    // A hundred in ten minutes, the first one included.
    assert.equal(done, 99);
    a.h.clock.now += 11 * MINUTE;
    assert.ok(await signsIn(a, 'ann@x.co', SECRETLY, '10.21.0.1'));
  });

  const crowd = async (a: App, size: number) => {
    for (let i = 0; i < size; i++) await a.join(`p${i}@x.co`, SECRETLY, `10.22.${i}.1`);
  };

  it('lets 20 people behind one address all sign in at once', async () => {
    const a = await app();
    await crowd(a, 20);
    a.h.clock.now += 61 * MINUTE;
    const all = await Promise.all(Array.from({ length: 20 }, (_, i) => a.post('/_signin/password', { email: `p${i}@x.co`, password: SECRETLY }, '10.23.0.1')));
    assert.deepEqual(all.map((reply) => !!reply.body.token), Array(20).fill(true), String(all.map((reply) => reply.status)));
  });

  /** Someone signs in while `flood` keeps asking. */
  const during = async (a: App, flood: (i: number) => Promise<unknown>, loops: number) => {
    let on = true;
    const all = Array.from({ length: loops }, async (_, i) => {
      while (on) await flood(i);
    });
    await new Promise((next) => setTimeout(next, 400));
    const seen: number[] = [];
    for (let i = 0; i < 5; i++) seen.push((await a.post('/_signin/password', { email: 'me@x.co', password: SECRETLY }, '10.24.200.1')).status);
    on = false;
    await Promise.all(all);
    assert.deepEqual(seen, [200, 200, 200, 200, 200]);
  };

  it('keeps room for a sixth network while five flood with right passwords', async () => {
    const a = await app();
    await a.join('me@x.co', SECRETLY, '10.24.200.1');
    await crowd(a, 5);
    await during(a, (i) => a.post('/_signin/password', { email: `p${i % 5}@x.co`, password: SECRETLY }, `10.25.${i % 5}.1`), 60);
  });

  it('keeps a line for signing in apart from the one for registering', async () => {
    const a = await app();
    await a.join('me@x.co', SECRETLY, '10.24.200.1');
    let n = 0;
    await during(a, () => a.post('/register', { name: 'N', email: 'me@x.co', password: SECRETLY }, `10.26.${n++ % 90}.1`), 90);
  });

  it('keeps a few tries for a network that has made none, when strangers have filled the limits of an address', async () => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY, '10.27.0.1');
    for (let i = 0; i < 40; i++) {
      if (i % 8 === 0) a.h.clock.now += 61 * MINUTE;
      await a.post('/_signin/password', { email: 'ann@x.co', password: `guess number ${i}` }, `10.27.${i + 1}.1`);
    }
    a.h.clock.now += 61 * MINUTE;
    assert.ok(await signsIn(a, 'ann@x.co', SECRETLY, '10.27.200.1'));
  });
});

describe('after the review: a changed address ends what was open', () => {
  const email = { email: t.email() };
  const moved = [
    route('POST', '/me/email', { allow: 'signedIn', input: email }, (ctx) => void ctx.set(people, ctx.load(people, ctx.user.id!), { email: ctx.inputs.email })),
    route('POST', '/people/{id}/email', { allow: ['admin'], input: email }, (ctx) => void ctx.set(people, ctx.load(people, ctx.params.id), { email: ctx.inputs.email })),
  ];
  const move = flow('move', { person: people, to: t.text() }, (step) => [step.do(({ person, to }, d) => void d.set(people, person, { email: to }))]);
  const config = { routes: moved, flows: [move], users: { table: people, email: 'email', role: 'role' } };

  const signedIn = async (a: App, email: string, role: 'admin' | 'member' = 'member') => {
    a.h.app.data((d) => d.add(people, { name: 'N', email, role }));
    const sent = await a.byCode(email, `10.28.${++networks}.1`);
    return (await a.verify(sent.challenge, sent.code!, `10.28.${networks}.1`)).body.token as string;
  };

  const ways: [string, (a: App, token: string) => Promise<unknown>][] = [
    ['by their own request, which is signed out too', (a, token) => a.as(token, 'POST', '/me/email', { email: 'victim@x.co' })],
    ['by a manager', async (a) => a.as(await signedIn(a, 'boss@x.co', 'admin'), 'POST', `/people/${a.person('evil@x.co').id}/email`, { email: 'victim@x.co' })],
    ['by a flow', async (a) => {
      const person = a.person('evil@x.co');
      a.h.app.data((d) => d.run(move, { person, to: 'victim@x.co' }));
    }],
  ];
  for (const [how, change] of ways) {
    it(how, async () => {
      // Without passwords: this was so before them.
      const a = await app(config);
      const token = await signedIn(a, 'evil@x.co');
      const waiting = await a.byCode('evil@x.co', '10.29.0.1');
      await change(a, token);
      await a.h.app.tick();
      assert.ok(a.person('victim@x.co'), 'the address is changed');
      assert.equal((await a.as(token, 'GET', '/_me')).status, 401);
      assert.equal((await a.verify(waiting.challenge, waiting.code!, '10.29.0.1')).status, 400);
      const sent = await a.byCode('victim@x.co', '10.29.0.2');
      assert.equal((await a.verify(sent.challenge, sent.code!, '10.29.0.2')).status, 200, 'and the new address signs in');
      await a.h.close();
    });
  }

  it('not when only its letters change case, which is no other address', async () => {
    const a = await app(config);
    const token = await signedIn(a, 'ann@x.co');
    await a.as(token, 'POST', '/me/email', { email: 'ANN@x.co' });
    assert.equal((await a.as(token, 'GET', '/_me')).status, 200);
  });

  it('when seeding gives a row another address', async () => {
    const a = await app(config);
    const token = await signedIn(a, 'ann@x.co');
    const { id } = a.person('ann@x.co');
    seed({ db: a.h.db, tables: [people], users: config.users }, { people: [{ id, name: 'N', email: 'new@x.co', role: 'member' }] });
    assert.equal((await a.as(token, 'GET', '/_me')).status, 401);
  });
});

describe('after the review: a password set by someone else', () => {
  const given = 'starting kettle one';
  const added = async () => {
    const a = await app();
    a.h.app.data((d) => d.add(people, { name: 'Boss', email: 'boss@x.co', role: 'admin' }));
    const boss = await a.byCode('boss@x.co', '10.30.0.1');
    const token = (await a.verify(boss.challenge, boss.code!, '10.30.0.1')).body.token;
    assert.equal((await a.as(token, 'POST', '/people', { name: 'N', email: 'new@x.co', password: given })).status, 200);
    return a;
  };

  it('signs nobody in until the person, with their first code, chooses their own', async () => {
    const a = await added();
    const sent = await a.byPassword('new@x.co', given, '10.30.1.1');
    assert.equal(sent.reply.body.token, undefined);
    const try_ = (password?: string) => a.verify(sent.challenge, sent.code!, '10.30.1.1', password);
    const asked = await try_();
    assert.equal(asked.status, 400);
    assert.equal(asked.body.fields.password, 'Choose your own password');
    assert.equal(asked.body.token, undefined);
    assert.equal((await try_('short')).status, 400);
    assert.equal((await try_(given)).body.fields.password, 'Choose a different one from the one you were given');
    // None of those used the code up.
    const done = await try_('a password of my own');
    assert.equal(done.status, 200);
    assert.ok(!(await signsIn(a, 'new@x.co', given)), 'whoever set the first one is shut out');
    assert.ok(await signsIn(a, 'new@x.co', 'a password of my own'));
  });

  it('is asked for on an emailed code too, and still after the address changes', async () => {
    const a = await added();
    const row = a.person('new@x.co');
    a.h.app.data((d) => void d.set(people, row, { email: 'moved@x.co' }));
    const sent = await a.byCode('moved@x.co', '10.30.2.1');
    assert.equal((await a.verify(sent.challenge, sent.code!, '10.30.2.1')).status, 400);
    assert.ok(!(await signsIn(a, 'moved@x.co', given)));
  });

  it('but not one a person chose by registering themselves', async () => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY);
    assert.ok(await signsIn(a, 'ann@x.co', SECRETLY));
  });
});

describe('after the review: the log and the file', () => {
  it('says once that a proxy header is ignored, whichever it is', async () => {
    const a = await app({ trustProxy: false });
    for (let i = 0; i < 3; i++) await a.post('/_signin', { email: 'a@x.co' }, undefined, { 'x-forwarded-for': '', 'x-real-ip': '10.1.1.1' });
    assert.equal(a.h.logs.filter((line) => line.includes('which is ignored')).length, 1, a.h.logs.join('\n'));
  });

  const plain = { users: { table: people, email: 'email', role: 'role' }, routes: [] };

  it('holds no hash once the option is turned off, while the server still runs', async () => {
    const temp = tempDir();
    const a = await app({ db: temp.db });
    await a.join('ann@x.co', SECRETLY);
    await a.h.close();
    const hashes = () => onDisk(temp.db).split('scrypt$').length - 1;
    assert.ok(hashes() > 0);
    const b = await app({ db: temp.db, ...plain });
    assert.equal(hashes(), 0);
    await b.h.close();
    temp.remove();
  });

  it('loses the plain text a field of the same name held before it became a Password', async () => {
    const temp = tempDir();
    const before = table('people', { name: t.text(), email: t.email(), role: t.choice('admin', 'member'), password: t.text() });
    const old = await app({ db: temp.db, tables: [before], routes: [], users: { table: before, email: 'email', role: 'role' } });
    old.h.app.data((d) => d.add(before, { name: 'L', email: 'l@x.co', role: 'member', password: 'legacy-plain-canary' }));
    await old.h.close();
    const a = await app({ db: temp.db });
    assert.ok(!onDisk(temp.db).includes('legacy-plain-canary'));
    assert.match(a.h.logs.join('\n'), /Removed what 1 row of people still held in password/);
    assert.ok(a.person('l@x.co'));
    await a.h.close();
    temp.remove();
  });
});

// From the second review.

describe('after the second review', () => {
  const email = { email: t.email() };
  const config = {
    routes: [route('POST', '/me/email', { allow: 'signedIn', input: email }, (ctx) => void ctx.set(people, ctx.load(people, ctx.user.id!), { email: ctx.inputs.email }))],
    flows: [flow('move', { person: people, to: t.text() }, (step) => [step.do(({ person, to }, d) => void d.set(people, person, { email: to }))])],
    users: { table: people, email: 'email', role: 'role' },
  };
  const move = (a: App, from: string, to: string) => {
    const person = a.person(from);
    a.h.app.data((d) => void d.set(people, person, { email: to }));
  };
  const notices = (a: App) => a.mails.filter((mail) => mail.subject === 'Your email address was changed');
  const settle = () => new Promise((next) => setTimeout(next, 20));

  it('tells the old address of a changed one, whoever changed it, and never the new one', async () => {
    const a = await app(config);
    a.h.app.data((d) => d.add(people, { name: 'N', email: 'old@x.co', role: 'member' }));
    const sent = await a.byCode('old@x.co', '10.40.0.1');
    const token = (await a.verify(sent.challenge, sent.code!, '10.40.0.1')).body.token;
    assert.equal((await a.as(token, 'POST', '/me/email', { email: 'fresh-one@x.co' })).status, 204);
    await settle();
    assert.equal(notices(a).length, 1);
    const [mail] = notices(a);
    assert.equal(mail!.to, 'old@x.co');
    assert.ok(!`${mail!.subject} ${mail!.body}`.includes('fresh-one'), mail!.body);
    assert.match(mail!.body, /changed on 2026-05-01 12:00 UTC.*no longer signs in.*contact whoever runs the app/);
    const person = a.person('fresh-one@x.co');
    a.h.app.data((d) => d.run(config.flows[0]!, { person, to: 'third@x.co' }));
    await a.h.app.tick();
    await settle();
    assert.deepEqual(notices(a).map((one) => one.to), ['old@x.co', 'fresh-one@x.co']);
    // Only its letters: no other address.
    move(a, 'third@x.co', 'THIRD@x.co');
    await settle();
    assert.equal(notices(a).length, 2);
  });

  it('only tells addresses that belonged to an account before the transaction and changed by commit', async () => {
    const a = await app(config);
    const add = (email: string) => a.h.app.data((d) => d.add(people, { name: 'N', email, role: 'member' }));
    const same = add('same@x.co');
    const moved = add('old@x.co');
    a.h.app.data((d) => {
      d.set(people, same, { email: 'brief@x.co' });
      d.set(people, same, { email: 'same@x.co' });
      d.set(people, moved, { email: 'between@x.co' });
      d.set(people, moved, { email: 'final@x.co' });
      const fresh = d.add(people, { name: 'N', email: 'first@x.co', role: 'member' });
      d.set(people, fresh, { email: 'new@x.co' });
    });
    await settle();
    assert.deepEqual(notices(a).map((mail) => mail.to), ['old@x.co']);
  });

  it('tells nothing of a change that did not happen, and one address only so often', async () => {
    const a = await app(config);
    a.h.app.data((d) => d.add(people, { name: 'N', email: 'me@x.co', role: 'member' }));
    const row = a.person('me@x.co');
    assert.throws(() => a.h.app.data((d) => {
      d.set(people, row, { email: 'undone@x.co' });
      throw new Error('no');
    }));
    await settle();
    assert.equal(notices(a).length, 0);
    for (let i = 0; i < 6; i++) {
      move(a, 'me@x.co', 'victim@x.co');
      move(a, 'victim@x.co', 'me@x.co');
    }
    await settle();
    assert.equal(notices(a).filter((mail) => mail.to === 'victim@x.co').length, 3);
  });

  it('keeps the change when the notice cannot be sent, and says so without an address', async () => {
    const a = await app({ ...config, sendEmail: (mail) => { throw new Error(`no route to <${mail.to.toUpperCase()}>`); } });
    a.h.app.data((d) => d.add(people, { name: 'N', email: 'gone@x.co', role: 'member' }));
    move(a, 'gone@x.co', 'next@x.co');
    await settle();
    assert.ok(a.person('next@x.co'));
    assert.match(a.h.logs.join('\n'), /Could not send the notice of a changed address/);
    assert.ok(!/(gone|next)@x\.co/i.test(a.h.logs.join('\n')), a.h.logs.join('\n'));
  });

  it('empties the log at every start, so a crash after deleting the hashes leaves none', async () => {
    const temp = tempDir();
    const a = await app({ db: temp.db });
    await a.join('ann@x.co', SECRETLY);
    await a.h.close();
    // As after a stop between deleting and emptying: the rows are gone, the bytes are not.
    const stopped = new DatabaseSync(temp.db);
    stopped.exec('PRAGMA secure_delete = ON; DELETE FROM lk_passwords');
    assert.ok(onDisk(temp.db).includes('scrypt$'));
    const b = await app({ db: temp.db, users: config.users, routes: [] });
    assert.ok(!onDisk(temp.db).includes('scrypt$'));
    await b.h.close();
    stopped.close();
    temp.remove();
  });

  it('gives no turn to a caller who has hung up', async (t) => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY);
    const hung = new AbortController();
    // More than two workers, fewer than the queue limit. Observe the real calls so that
    // a slow hash cannot be mistaken for a caller still waiting in line.
    const count = 16;
    const matches = Password.prototype.matches;
    const outcomes: Promise<boolean>[] = [];
    const watch = t.mock.method(Password.prototype, 'matches', function (this: Password, ...args: Parameters<typeof matches>) {
      const pending = matches.apply(this, args);
      outcomes.push(pending.then(() => false, (error) => error instanceof Busy && args[2]?.aborted === true));
      if (outcomes.length === count) hung.abort();
      return pending;
    });
    await Promise.all(Array.from({ length: count }, (_, i) =>
      fetch(`${a.h.url}/_api/_signin/password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.41.${i}.1` },
        body: JSON.stringify({ email: `h${i}@x.co`, password: SECRETLY }),
        signal: hung.signal,
      }).catch((error) => assert.equal(error.name, 'AbortError')),
    ));
    watch.mock.restore();
    assert.equal(outcomes.length, count);
    const cancelled = await Promise.all(outcomes);
    assert.ok(cancelled.filter(Boolean).length >= count - 2, String(cancelled));
    assert.ok(await signsIn(a, 'ann@x.co', SECRETLY, '10.41.200.1'));
  });

  it('says to try again in a moment when the tries in the way are its own, still being worked on', async () => {
    const a = await app();
    await a.join('ann@x.co', SECRETLY);
    const all = await Promise.all(Array.from({ length: 25 }, () => a.post('/_signin/password', { email: 'ann@x.co', password: SECRETLY }, '10.42.0.1')));
    const refused = all.filter((reply) => reply.status === 429);
    assert.ok(refused.length);
    for (const reply of refused) assert.match(reply.body.error, /Try again in a moment/);
    for (let i = 0; i < 5; i++) await a.post('/_signin/password', { email: 'ann@x.co', password: 'not the password' }, '10.42.1.1');
    assert.match((await a.post('/_signin/password', { email: 'ann@x.co', password: SECRETLY }, '10.42.1.1')).body.error, /Wait a while/);
  });
});

it('username accounts use passwords immediately, reject duplicates and have no email fallback', async () => {
  const staff = table('staff', { username: t.text(), role: t.choice('worker') });
  const a = await app({
    tables: [staff], users: { table: staff, email: 'username', username: true, role: 'role', password: 'password' },
    sendEmail: undefined,
    routes: [route('POST', '/join', { allow: 'anyone', input: { username: t.text(), password: t.password() } },
      (ctx) => ctx.add(staff, { username: ctx.inputs.username, role: 'worker' }, ctx.inputs.password))],
  });
  const path = '/_signin/password';
  const body = { username: 'Sky', password: 'sample for tests only' };
  assert.equal((await a.post('/join', body)).status, 200);
  assert.ok((await a.post('/join', { ...body, username: 'sky' })).status >= 400);
  const bad = await a.post(path, { ...body, password: 'not the sample' });
  const absent = await a.post(path, { ...body, username: 'River' });
  assert.equal(bad.status, 401);
  assert.deepEqual(absent.body, bad.body);
  const login = await a.post(path, { ...body, username: 'SKY' });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.username, 'Sky');
  assert.equal(login.body.user.email, undefined);
  assert.equal((await a.as(login.body.token, 'GET', '/_me')).body.username, 'Sky');
  assert.equal((await a.post('/_signin', { email: 'a@example.com' })).status, 404);
  assert.equal((await a.post('/_signin/verify', { challenge: 'x', code: '12345678' })).status, 404);
  assert.equal(a.mails.length, 0);
});

it('creates the first username without putting the password in account data or command arguments', async () => {
  const staff = table('staff', { username: t.text(), role: t.choice('owner') });
  const config = { tables: [staff], users: { table: staff, email: 'username', username: true, role: 'role', password: 'password' }, routes: [] };
  const a = await app(config);
  const local = { ...config, db: a.h.db };
  assert.throws(() => addUser(local, 'Sky', 'owner'), /Pipe a password/);
  await assert.rejects(addUsername(local, 'Sky', 'owner', {}, 'short'), /8 characters/);
  await addUsername(local, 'Sky', 'owner', {}, SECRETLY);
  const body = { username: 'sky', password: SECRETLY };
  const login = await a.post('/_signin/password', body);
  assert.equal(login.status, 200);
  assert.ok(!JSON.stringify(login.body).includes(SECRETLY));
  const row = a.h.app.data((d) => d.list(staff))[0]!;
  assert.throws(() => a.h.app.data((d) => d.set(staff, row, { username: 'Sky2' })), /original username/);
  a.h.app.data((d) => d.remove(staff, row));
  assert.equal((await a.post('/_signin/password', body)).status, 401);
  assert.equal((await a.as(login.body.token, 'GET', '/_me')).status, 401);
});

it('keeps username accounts out of seeds and prevents changing sign-in mode under active sessions', async () => {
  const staff = table('staff', { username: t.text(), role: t.choice('worker') });
  const config = { tables: [staff], users: { table: staff, email: 'username', username: true, role: 'role', password: 'password' }, routes: [] };
  const a = await app(config);
  const local = { ...config, db: a.h.db };
  assert.throws(() => seed(local, { staff: [{ username: 'Brook', role: 'worker' }] }), /add-user/);
  assert.throws(() => addUser({ db: a.h.db, tables: [people], users: USERS }, 'x@example.com', 'admin', { name: 'Example' }), /sign-in mode/);
  const b = await app();
  await assert.rejects(addUsername({ ...config, db: b.h.db }, 'Brook', 'worker', {}, SECRETLY), /sign-in mode/);
});

it('rejects computed usernames that could never be typed at sign-in', async () => {
  const staff = table('staff', { username: t.text(), role: t.choice('owner') });
  const a = await app({ tables: [staff], users: { table: staff, email: 'username', username: true, role: 'role', password: 'password' }, routes: [] });
  for (const username of ['', ' Sky ', '\ud800', 'Sky\nDesk', 'x'.repeat(101)]) {
    const password = new Password(SECRETLY, 'password');
    await password.hash('write', 'test');
    assert.throws(() => a.h.app.data((d) => d.add(staff, { username, role: 'owner' }, password)), /username/);
  }
  assert.equal(a.h.app.data((d) => d.list(staff)).length, 0);
});

it('requires an email-shaped username without treating it as a verified mailbox', async () => {
  const staff = table('staff', { username: t.email(), role: t.choice('owner') });
  const config = { tables: [staff], users: { table: staff, email: 'username', username: true, role: 'role', password: 'password' }, routes: [] };
  const a = await app(config);
  const local = { ...config, db: a.h.db };
  await assert.rejects(addUsername(local, 'Sky', 'owner', {}, SECRETLY), /username/);
  await addUsername(local, 'sky@example.org', 'owner', {}, SECRETLY);
  const login = await a.post('/_signin/password', { username: 'Sky@example.org', password: SECRETLY });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.username, 'sky@example.org');
  assert.equal(login.body.user.email, undefined);
  assert.equal((await a.post('/_signin', { email: 'sky@example.org' })).status, 404);
  assert.equal(a.mails.length, 0);
});

it('locks a username after five consecutive failures across networks and releases it at the deadline', async () => {
  const staff = table('staff', { username: t.email(), role: t.choice('owner') });
  const lock = { minutes: 10, message: 'Wait ten minutes.' };
  const config = { tables: [staff], users: { table: staff, email: 'username', username: true, role: 'role', password: 'password', lock }, routes: [] };
  const a = await app(config);
  await addUsername({ ...config, db: a.h.db }, 'sky@example.test', 'owner', {}, SECRETLY);
  const login = (n: number, password = 'example error', username = 'SKY@example.test') =>
    a.post('/_signin/password', { username, password }, '10.' + n + '.1.1');
  for (let i = 1; i <= 4; i++) assert.equal((await login(i)).status, 401);
  assert.equal((await login(5, SECRETLY)).status, 200);
  for (const name of ['sky@example.test', 'absent@example.test']) {
    for (let i = 1; i <= 5; i++) assert.equal((await login(i, undefined, name)).status, 401);
    const blocked = await login(6, SECRETLY, name);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error, lock.message);
  }
  a.h.clock.now += 10 * MINUTE - 1;
  assert.equal((await login(5, SECRETLY)).status, 429);
  a.h.clock.now++;
  assert.equal((await login(5, SECRETLY)).status, 200);
});

it('a delayed password check cannot issue a session during a newer account lock', async (context) => {
  const staff = table('staff', { username: t.text(), role: t.choice('worker') });
  const lock = { minutes: 10, message: 'Wait ten minutes.' };
  const config = { tables: [staff], users: { table: staff, email: 'username', username: true, role: 'role', password: 'password', lock }, routes: [] };
  const a = await app(config);
  await addUsername({ ...config, db: a.h.db }, 'Sky', 'worker', {}, SECRETLY);
  const matches = Password.prototype.matches;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let started!: () => void;
  const ready = new Promise<void>((resolve) => { started = resolve; });
  context.mock.method(Password.prototype, 'matches', async function (this: Password, ...args: Parameters<typeof matches>) {
    started();
    await held;
    return matches.apply(this, args);
  }, { times: 1 });
  const login = (password: string) => a.post('/_signin/password', { username: 'Sky', password });
  const delayed = login(SECRETLY).finally(started);
  try {
    await ready;
    a.h.clock.now += 11 * MINUTE;
    const attempts = await Promise.all(Array.from({ length: 6 }, () => login('example error')));
    assert.equal(attempts.filter(r => r.status === 401).length, 5);
    assert.equal(attempts.filter(r => r.status === 429).length, 1);
  } finally {
    release();
  }
  const reply = await delayed;
  assert.equal(reply.status, 429);
  assert.equal(reply.body.error, lock.message);
  assert.equal(reply.body.token, undefined);
});

it('exact username sign-in requires the stored case and spaces while sharing the account lock', async () => {
  const staff = table('staff', { username: t.text(), role: t.choice('worker') });
  const a = await app({
    tables: [staff],
    users: { table: staff, email: 'username', username: true, exactUsername: true, role: 'role', password: 'password', lock: { minutes: 10, message: 'Please wait' } },
    sendEmail: undefined,
    routes: [route('POST', '/join', { allow: 'anyone', input: { username: t.text(), password: t.password() } },
      (ctx) => ctx.add(staff, { username: ctx.inputs.username, role: 'worker' }, ctx.inputs.password))],
  });
  const body = { username: 'Sky', password: 'sample for tests only' };
  assert.equal((await a.post('/join', body)).status, 200);
  const login = (username: string) => a.post('/_signin/password', { ...body, username });
  const unknown = await login('River');
  assert.equal(unknown.status, 401);
  for (const name of ['Sky ', ' Sky', 'SKY']) {
    const failed = await login(name);
    assert.equal(failed.status, 401);
    assert.deepEqual(failed.body, unknown.body);
  }
  assert.equal((await login('Sky')).status, 200);
  for (const name of ['sky', 'sKy', 'SKy', 'skY', 'sKY']) assert.equal((await login(name)).status, 401);
  assert.equal((await login('Sky')).status, 429);
  assert.equal(a.mails.length, 0);
});

it('preserves username spaces while sharing case-insensitive login and lockout', async () => {
  const staff = table('staff', { username: t.text(), role: t.choice('worker') });
  const a = await app({
    tables: [staff],
    users: { table: staff, email: 'username', username: true, exactUsername: 'spaces', role: 'role', password: 'password', lock: { minutes: 10, message: 'Please wait' } },
    sendEmail: undefined,
    routes: [route('POST', '/join', { allow: 'anyone', input: { username: t.text().exact(), password: t.password() } },
      (ctx) => ctx.add(staff, { username: ctx.inputs.username, role: 'worker' }, ctx.inputs.password))],
  });
  const body = { username: 'Lake', password: 'sample for tests only' };
  assert.equal((await a.post('/join', body)).status, 200);
  const login = (username: string, password = body.password) => a.post('/_signin/password', { username, password });
  assert.equal((await login('LAKE')).status, 200);
  for (const name of ['Lake ', ' Lake', ' lake ']) assert.equal((await login(name)).status, 401);
  for (const name of ['LAKE', 'lake', 'LaKe', 'Lake', 'lAke']) assert.equal((await login(name, 'wrong')).status, 401);
  assert.equal((await login('laKe')).status, 429);
  assert.equal(a.mails.length, 0);
});

it('distinct username accounts have separate credentials, locks and sessions', async () => {
  const staff = table('staff', { username: t.text(), role: t.choice('owner', 'worker') });
  const users = { table: staff, email: 'username', username: true, exactUsername: 'distinct' as const, role: 'role', password: 'password' };
  const config = { tables: [staff], users, routes: [] };
  const a = await app({
    ...config, users: { ...users, lock: { minutes: 10, message: 'Please wait' } },
    sendEmail: undefined,
    routes: [route('POST', '/join', { allow: 'anyone', input: { username: t.text().exact(), password: t.password() } },
      (ctx) => ctx.add(staff, { username: ctx.inputs.username, role: 'worker' }, ctx.inputs.password))],
  });
  const local = { ...config, db: a.h.db };
  await addUsername(local, 'Brook', 'owner', {}, SECRETLY);
  const other = SECRETLY + '2';
  const join = () => a.post('/join', { username: 'brook', password: other });
  const attempts = await Promise.all([join(), join()]);
  assert.equal(attempts.filter(reply => reply.status === 200).length, 1);
  assert.equal(a.h.app.data(d => d.list(staff)).length, 2);
  const login = (username: string, password: string) => a.post('/_signin/password', { username, password });
  for (const username of ['BROOK', 'Brook ', ' Brook']) assert.equal((await login(username, SECRETLY)).status, 401);
  assert.equal((await login('Brook', other)).status, 401);
  assert.equal((await login('brook', SECRETLY)).status, 401);
  const owner = await login('Brook', SECRETLY);
  const worker = await login('brook', other);
  assert.equal(owner.body.user.role, 'owner');
  assert.equal(worker.body.user.role, 'worker');
  assert.notEqual(owner.body.user.id, worker.body.user.id);
  for (let i = 0; i < 5; i++) assert.equal((await login('Brook', other)).status, 401);
  assert.equal((await login('Brook', SECRETLY)).status, 429);
  assert.equal((await login('brook', other)).status, 200);
  assert.equal(addUserCommand(local, ['--sign-out', 'Brook']), true);
  assert.equal((await a.as(owner.body.token, 'GET', '/_me')).status, 401);
  assert.equal((await a.as(worker.body.token, 'GET', '/_me')).body.username, 'brook');
});

it('distinct username databases cannot switch account matching in either direction', async () => {
  const staff = table('staff', { username: t.text(), role: t.choice('owner') });
  const users = { table: staff, email: 'username', username: true, role: 'role', password: 'password' };
  const standard = { tables: [staff], users, routes: [] };
  const distinct = { ...standard, users: { ...users, exactUsername: 'distinct' as const } };
  for (const [from, to] of [[standard, distinct], [distinct, standard]] as const) {
    const a = await app(from);
    await assert.rejects(addUsername({ ...to, db: a.h.db }, 'Brook', 'owner', {}, SECRETLY), /sign-in mode/);
    await addUsername({ ...from, db: a.h.db }, 'Brook', 'owner', {}, SECRETLY);
  }
});

it('distinct username databases are refused by both legacy sign-in mode checks', async () => {
  const staff = table('staff', { username: t.text(), role: t.choice('owner') });
  const a = await app({ tables: [staff], routes: [], users: { table: staff, email: 'username', username: true, exactUsername: 'distinct', role: 'role', password: 'password' } });
  const db = new DatabaseSync(a.h.db, { readOnly: true });
  try {
    const priorCheck = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name GLOB ?");
    for (const other of ['lk_email_*', 'lk_username_*']) assert.ok(priorCheck.get(other), other);
  } finally {
    db.close();
  }
});
