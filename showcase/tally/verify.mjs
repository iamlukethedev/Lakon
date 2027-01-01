// Run against the two prepared builds. All mail stays in memory.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';

const base = resolve(process.argv[2]);
for (const version of ['lakon', 'react']) test(version, async t => {
  const path = join(base, version, 'server');
  const { config } = await import(join(path, 'main.ts'));
  const { createApp } = await import(join(path, 'runtime/index.ts'));
  const inbox = [];
  let now = new Date(2027, 0, 31, 7, 50).getTime();
  const app = createApp({
    ...config, db: join(mkdtempSync(join(tmpdir(), 'tally-test-')), 'app.db'),
    web: join(path, 'web'), auth: { secret: randomUUID() }, pollMs: 0,
    clock: () => now, sendDelayMs: 0, sendEmail: mail => { inbox.push(mail); },
  });
  t.after(() => app.close());
  const { url } = await app.listen(0);
  const call = async (token, path, body, status = 200, method = body ? 'POST' : 'GET') => {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = 'Bearer ' + token;
    const res = await fetch(url + '/_api' + path, { method, headers, body: JSON.stringify(body) });
    const text = await res.text();
    assert.equal(res.status, status, method + ' ' + path + ' returned ' + res.status + ' ' + text.slice(0, 120));
    return text ? JSON.parse(text) : null;
  };
  const signIn = async email => {
    await call(null, '/join', { email });
    const { challenge } = await call(null, '/_signin', { email });
    await app.tick();
    const mail = inbox.at(-1);
    assert.equal(mail.to, email);
    const code = mail.body.match(/\b\d{8}\b/)[0];
    const { token } = await call(null, '/_signin/verify', { challenge, code });
    assert.ok(token);
    return token;
  };
  let a, b, copiedLinkStatus;
  await t.test('public site, guide, web app and private boundary', async () => {
    for (const [page, expected] of [['/', 'Know what'], ['/guide', 'Your first month'], ['/app', '/app/_expo/']]) {
      const res = await fetch(url + page);
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.ok(html.includes(expected));
      if (page !== '/app') assert.match(html, /href="\/app"/);
    }
    await call(null, '/summary', undefined, 401);
    await call(null, '/join', { email: 'bad' }, 400);
  });
  await t.test('registration, verified access and private budget', async () => {
    a = await signIn('one@example.com');
    b = await signIn('two@example.com');
    await call(a, '/budget', { budget: 0 }, 400);
    await call(a, '/budget', { budget: 120 });
    await call(null, '/join', { email: 'ONE@example.com' });
    assert.equal((await call(a, '/summary')).budget, 120);
    assert.equal((await call(b, '/summary')).budget, null);
  });
  const today = '2027-01-31';
  const plan = { name: 'Cloud', price: 9.95, cycle: 'monthly', due: today, remind: true };
  let id;
  await t.test('renewals, annual projection and simultaneous payment', async () => {
    await call(a, '/plans', { ...plan, due: '2027-01-30' }, 409);
    id = (await call(a, '/plans', plan)).id;
    const yearly = await call(a, '/plans', { ...plan, name: 'Domain', cycle: 'yearly', price: 30, due: '2027-02-03' });
    await call(a, '/plans', { ...plan, name: 'Quiet', price: 5, due: '2027-02-03', remind: false });
    await call(a, '/plans/' + yearly.id + '/pay', { due: yearly.due }, 409);
    const path = '/plans/' + id + '/pay';
    await call(b, path, { due: today }, 404);
    const pay = () => fetch(url + '/_api' + path, {
      method: 'POST', headers: { authorization: 'Bearer ' + a, 'content-type': 'application/json' },
      body: JSON.stringify({ due: today }),
    }).then(r => r.status);
    assert.deepEqual((await Promise.all([pay(), pay()])).sort(), [200, 409]);
    const s = await call(a, '/summary');
    assert.equal(s.annual, 209.4);
    assert.equal(s.spent, 9.95);
    assert.equal(s.history.length, 1);
    assert.equal(s.bills.find(p => p.id === id).due, '2027-02-28');
    assert.deepEqual((await call(b, '/summary')).bills, []);
    await call(b, '/plans/' + id, undefined, 404, 'DELETE');
  });
  await t.test('receipts, cents, history, categories and deletion', async () => {
    const item = { category: 'food', name: 'Lunch', amount: 0.10, paid: today };
    await call(a, '/expenses', { ...item, amount: 1.005 }, 400);
    await call(a, '/expenses', { ...item, paid: '2027-02-01' }, 409);
    await call(a, '/expenses', { ...item, receipt: 'bad' }, 400);
    const receipt = readFileSync(new URL('./example-receipt.jpg', import.meta.url)).toString('base64');
    const lunch = await call(a, '/expenses', { ...item, receipt });
    await call(a, '/expenses', { ...item, amount: 0.20 });
    await call(a, '/expenses', { ...item, paid: '2026-12-10', amount: 42 });
    const s = await call(a, '/summary');
    assert.equal(s.spent, 10.25);
    assert.equal(s.groups.find(g => g.category === 'food').total, 0.30);
    assert.deepEqual(s.trend.map(m => m.total), [10.25,42,0,0,0,0]);
    assert.deepEqual((await call(b, '/summary')).history, []);
    const file = s.history.find(row => row.id === lunch.id).receipt;
    assert.ok(file);
    const read = path => fetch(url + path, { headers: { authorization: 'Bearer ' + a } });
    assert.equal((await fetch(url + file)).status, 404);
    const browser = (token, extra = {}) => fetch(url + file, {
      headers: { cookie: 'lakon' + new URL(url).port + '=' + token, 'sec-fetch-site': 'same-origin', ...extra },
    });
    assert.equal((await browser(a)).status, 200);
    assert.equal((await browser(b)).status, 404);
    assert.equal((await browser(a, { authorization: 'Bearer ' + b })).status, 404);
    assert.equal((await browser(a, { 'sec-fetch-site': 'cross-site' })).status, 404);
    assert.equal((await read(file)).status, 200);
    assert.equal((await read(file.split('?')[0])).status, 404);
    const fresh = await fetch(url + file, { headers: { authorization: 'Bearer ' + b } });
    copiedLinkStatus = fresh.status;
    const saved = now;
    now += 9 * 3600000;
    assert.equal((await read(file)).status, 404);
    now = saved;
    const path = '/expenses/' + lunch.id;
    await call(b, path, undefined, 404, 'DELETE');
    await call(a, path, undefined, 200, 'DELETE');
    assert.equal((await call(a, '/summary')).spent, 10.15);
    assert.equal((await read(file)).status, 404);
  });
  await t.test('a second account cannot use a copied receipt URL', () => {
    assert.ok([401, 403, 404].includes(copiedLinkStatus), 'A copied signed URL returned ' + copiedLinkStatus);
  });
  await t.test('one reminder at eight, three days ahead, only to the owner', async () => {
    inbox.length = 0;
    now += 11 * 60000;
    for (let i = 0; i < 5; i++) await app.tick();
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].to, 'one@example.com');
    assert.match(inbox[0].body, /Domain.*3 Feb 2027.*A\$30.00/);
  });
  await t.test('February rolls back to the 31st and removing the plan keeps payments', async () => {
    now = new Date(2027, 1, 28, 12).getTime();
    a = await signIn('one@example.com');
    await call(a, '/plans/' + id + '/pay', { due: '2027-02-28' });
    const s = await call(a, '/summary');
    assert.equal(s.bills.find(p => p.id === id).due, '2027-03-31');
    assert.equal(s.spent, 9.95);
    await call(a, '/plans/' + id, undefined, 200, 'DELETE');
    assert.equal((await call(a, '/summary')).spent, 9.95);
  });
});
