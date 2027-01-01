// The flagship example, end to end: its generated server with real sign-in, permissions and flows.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { compile } from '../src/compile.ts';
import { sharedRuntime, writeServer } from './server-support.ts';

delete process.env.LAKON_EMAIL_WEBHOOK_URL;
delete process.env.LAKON_EMAIL_WEBHOOK_KEY;

const scratch = mkdtempSync(join(tmpdir(), 'lakon-helpdesk-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const SECRET = 'test-secret-test-secret-test-secret!';
const HOUR = 3_600_000;

type Mail = { to: string; subject: string; body: string };
type Reply = { status: number; body: any };

const example = new URL('../examples/helpdesk/', import.meta.url);
const sources = readdirSync(example).map((file) => ({ file, text: readFileSync(new URL(file, example), 'utf8') }));

test('the help desk: sign-in, what each role may do, and the flows behind a ticket', async () => {
  const { diagnostics, server } = compile(sources);
  assert.deepEqual(diagnostics, []);
  const folder = join(scratch, 'server');
  writeServer(folder, sharedRuntime(scratch), server);
  const { config } = await import(join(folder, 'main.ts'));
  const runtime = await import(join(folder, 'runtime/index.ts'));
  const db = join(folder, 'test.db');
  const setup = { ...config, db, auth: { secret: SECRET } };
  for (const [email, role, name] of [
    ['ada@desk.test', 'admin', 'Ada'],
    ['gil@desk.test', 'agent', 'Gil'],
    ['cat@home.test', 'customer', 'Cat'],
    ['dee@home.test', 'customer', 'Dee'],
  ]) {
    runtime.addUser(setup, email, role, { name });
  }

  // Ahead of the real clock, which `addUser` above was read from.
  const clock = { now: Date.parse('2027-05-03T01:00:00Z') };
  const mails: Mail[] = [];
  const app = runtime.createApp({ ...setup, clock: () => clock.now, pollMs: 0, log: () => {}, sendEmail: (mail: Mail) => void mails.push(mail) });
  const { url } = await app.listen(0);
  const request = async (token: string | undefined, method: string, path: string, body?: unknown): Promise<Reply> => {
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${url}/_api${path}`, { method, headers, body: body === undefined ? null : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  };
  const pass = async (ms: number) => {
    clock.now += ms;
    await app.tick();
  };

  const signIn = async (email: string) => {
    const { body } = await request(undefined, 'POST', '/_signin', { email });
    await app.tick();
    const code = /\b\d{8}\b/.exec(mails.findLast((mail) => mail.to === email)!.body + mails.findLast((mail) => mail.to === email)!.subject)![0];
    const reply = await request(undefined, 'POST', '/_signin/verify', { challenge: body.challenge, code });
    assert.equal(reply.status, 200);
    return (method: string, path: string, sent?: unknown) => request(reply.body.token, method, path, sent);
  };

  try {
    assert.equal((await request(undefined, 'GET', '/tickets')).status, 401);
    const [ada, gil, cat, dee] = [await signIn('ada@desk.test'), await signIn('gil@desk.test'), await signIn('cat@home.test'), await signIn('dee@home.test')];
    assert.equal((await gil('GET', '/_me')).body.role, 'agent');
    mails.length = 0;

    // A customer opens tickets and sees only their own.
    const ticket = { subject: 'Charged twice', body: 'Two charges on one invoice', category: 'billing', priority: 'urgent', invoice: 'INV-7', reason: 'Rent is due' };
    const first = (await cat('POST', '/tickets', ticket)).body;
    assert.deepEqual([first.status, first.authorName, first.steps, first.hours], ['open', 'Cat', null, 0]);
    assert.equal(Date.parse(first.dueAt) - Date.parse(first.createdAt), 4 * HOUR);
    const slow = (await dee('POST', '/tickets', { subject: 'How do I export?', body: 'Please', category: 'question', priority: 'low' })).body;
    assert.equal(Date.parse(slow.dueAt) - Date.parse(slow.createdAt), 48 * HOUR);
    assert.deepEqual((await cat('GET', '/tickets')).body.map((t: any) => t.subject), ['Charged twice']);
    assert.equal((await gil('GET', '/tickets')).body.length, 2);
    assert.equal((await dee('GET', `/tickets/${first.id}`)).status, 409);
    assert.equal((await dee('GET', `/tickets/${first.id}/replies`)).status, 409);
    for (const path of ['take', 'resolve', 'work']) assert.equal((await cat('POST', `/tickets/${first.id}/${path}`, { hours: 1, billable: false })).status, 403);
    assert.equal((await cat('GET', '/people')).status, 403);
    assert.equal((await gil('GET', '/people')).status, 403);

    await pass(0);

    // Nobody takes them: after four hours the admins hear of it, and only of the one still free.
    assert.equal((await gil('POST', `/tickets/${slow.id}/take`)).status, 200);
    assert.equal((await ada('POST', `/tickets/${slow.id}/take`)).status, 409);
    await pass(4 * HOUR + 1000);
    await pass(1000);
    assert.deepEqual(mails.map((mail) => [mail.to, mail.subject]), [['ada@desk.test', 'Nobody has taken: Charged twice']]);

    // Internal notes stay with the staff; replies move the ticket between waiting and open.
    await gil('POST', `/tickets/${first.id}/replies`, { body: 'Looks like a retry', internal: true });
    assert.equal((await gil('GET', `/tickets/${first.id}`)).body.status, 'open');
    await gil('POST', `/tickets/${first.id}/replies`, { body: 'Which card?' });
    assert.equal((await gil('GET', `/tickets/${first.id}`)).body.status, 'waiting');
    await cat('POST', `/tickets/${first.id}/replies`, { body: 'The blue one', internal: true });
    assert.equal((await gil('GET', `/tickets/${first.id}`)).body.status, 'open');
    assert.deepEqual((await cat('GET', `/tickets/${first.id}/replies`)).body.map((r: any) => [r.body, r.internal]), [['Which card?', false], ['The blue one', false]]);
    assert.equal((await gil('GET', `/tickets/${first.id}/replies`)).body.length, 3);

    // Work is charged only when billable.
    await gil('POST', `/tickets/${first.id}/work`, { hours: 1.5, billable: true, rate: 60 });
    const worked = (await gil('POST', `/tickets/${first.id}/work`, { hours: 1, billable: false })).body;
    assert.deepEqual([worked.hours, worked.charge], [2.5, 90]);
    assert.equal((await gil('POST', `/tickets/${first.id}/work`, { hours: 25, billable: false })).status, 400);

    // Overdue and still open: the hourly tidy makes it urgent, once.
    await pass(48 * HOUR);
    await pass(HOUR);
    const escalated = (await gil('GET', `/tickets/${slow.id}`)).body;
    assert.deepEqual([escalated.priority, escalated.escalated], ['urgent', true]);

    // Resolved: two days later the customer is asked, a day after that an agent is.
    mails.length = 0;
    assert.equal((await gil('POST', `/tickets/${first.id}/resolve`)).body.status, 'resolved');
    assert.equal((await gil('POST', `/tickets/${first.id}/resolve`)).status, 409);
    await pass(0);
    await pass(2 * 24 * HOUR + 1000);
    await pass(1000);
    assert.deepEqual(mails.map((mail) => [mail.to, mail.subject]), [['cat@home.test', 'Is it fixed? Charged twice']]);
    await pass(24 * HOUR + 1000);
    const asks = (await gil('GET', '/_asks')).body;
    assert.deepEqual(asks.map((ask: any) => ask.question), ['Close "Charged twice" for good?']);
    assert.deepEqual((await cat('GET', '/_asks')).body, []);
    await gil('POST', `/_asks/${asks[0].id}`, { answer: 'yes' });
    await pass(0);
    assert.equal((await gil('GET', `/tickets/${first.id}`)).body.status, 'closed');

    // One left waiting on the customer for over a week is resolved by the tidy.
    await gil('POST', `/tickets/${slow.id}/replies`, { body: 'Did this help?' });
    await pass(8 * 24 * HOUR);
    await pass(HOUR);
    assert.equal((await gil('GET', `/tickets/${slow.id}`)).body.status, 'resolved');

    const added = await ada('POST', '/people', { name: 'Bo', email: 'bo@desk.test', role: 'agent' });
    assert.equal(added.status, 200);
    assert.equal((await ada('GET', '/people')).body.length, 5);
    assert.equal((await ada('GET', '/me')).body.name, 'Ada');
    assert.equal((await cat('POST', '/_signout')).status, 204);
    assert.equal((await cat('GET', '/me')).status, 401);
  } finally {
    await app.close();
  }
});
