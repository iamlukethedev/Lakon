// Four practice briefs written in Lakon from SPEC.md, run over HTTP with their scheduled job.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { checks, clean, serving, type Call } from './behaviour-support.ts';
import { root, typecheck } from './support.ts';

const brief = (name: string) => readFileSync(join(root, `test/fixtures/briefs/${name}.lakon`), 'utf8');

/** The date `n` days from the server's clock, which these tests leave at 1 May 2026. */
const day = (n: number) => {
  const date = new Date(Date.parse('2026-05-01T01:00:00Z'));
  date.setDate(date.getDate() + n);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

/** A person added with `add-user` would have an id; here an api adds them. */
const PEOPLE = `
api POST /test/people
  allow anyone
  input email: Email
  input role: Text
  input name: Text
  add person: Person = {email: email, role: ROLE, name: name}
  return person
`;

async function run(name: string, roles: [string, string], work: (call: Call, as: (role: string, person: string) => Promise<string>, pass: (ms: number) => Promise<void>) => Promise<void>) {
  const text = brief(name);
  checks.set(name, clean(text).files);
  const named = /  role: .*\n  name: Text/.test(text);
  const add = roles.map((role) => (named ? PEOPLE : PEOPLE.replace('  input name: Text\n', '').replace(', name: name', '')).replace('/test/people', `/test/${role}`).replace('  input role: Text\n', '').replace('ROLE', role)).join('');
  await serving(name, text + add, async (call, pass) => {
    const as = async (role: string, person: string) => `${role}/${(await call('POST', `/test/${role}`, { email: `${person}@example.com`, name: person })).body.id}`;
    await work(call, as, pass);
  });
}

test('P3 book club', () =>
  run('p3', ['admin', 'member'], async (call, as) => {
    const ada = await as('admin', 'Ada');
    const book = await call('POST', '/books', { title: 'Emma', author: 'Austen' }, ada);
    assert.equal(book.status, 200);
    assert.equal((await call('POST', '/books', { title: 'emma', author: 'AUSTEN' }, ada)).status, 409);
    assert.equal((await call('GET', '/books', undefined, ada)).body[0].average, null);
    assert.equal((await call('POST', `/books/${book.body.id}/review`, { stars: 2.5 }, ada)).status, 400);
    await call('POST', `/books/${book.body.id}/review`, { stars: 2 }, ada);
    await call('POST', `/books/${book.body.id}/review`, { stars: 5, comment: 'ok' }, ada);
    const [row] = (await call('GET', '/books', undefined, ada)).body;
    assert.deepEqual([row.reviews, row.average], [1, 5]);
    assert.equal((await call('GET', `/books/${book.body.id}/mine`, undefined, ada)).body.comment, 'ok');
    assert.equal((await call('GET', '/books/nope/reviews', undefined, ada)).status, 404);
    assert.equal((await call('GET', '/books')).status, 401);
  }));

test('P5 timesheets', () =>
  run('p5', ['manager', 'staff'], async (call, as) => {
    const sam = await as('staff', 'Sam');
    const mo = await as('manager', 'Mo');
    assert.equal((await call('POST', '/entries', { day: day(1), hours: 1, project: 'p' }, sam)).status, 409);
    assert.equal((await call('POST', '/entries', { day: day(0), hours: 8, project: 'b' }, sam)).status, 200);
    assert.equal((await call('POST', '/entries', { day: day(0), hours: 4.25, project: 'a' }, sam)).status, 409);
    assert.equal((await call('POST', '/entries', { day: day(0), hours: 1.1, project: 'a' }, sam)).status, 400);
    assert.equal((await call('POST', '/entries', { day: day(0), hours: 4, project: 'a' }, sam)).status, 200);
    assert.deepEqual((await call('GET', `/entries?week=${day(0)}`, undefined, sam)).body.map((e: any) => e.project), ['a', 'b']);
    assert.deepEqual((await call('GET', `/entries/team?week=${day(0)}`, undefined, mo)).body, [{ personName: 'Sam', total: 12, overtime: 0 }]);
    assert.equal((await call('GET', `/entries/team?week=${day(0)}`, undefined, sam)).status, 403);
  }));

test('P8 memberships, with the daily reminder', () =>
  run('p8', ['admin', 'manager'], async (call, as, pass) => {
    const ada = await as('admin', 'Ada');
    const made = await call('POST', '/memberships', { name: 'Zed', email: 'Z@example.com', plan: 'monthly' }, ada);
    assert.equal(made.body.ends, '2026-06-01');
    assert.equal((await call('POST', '/memberships', { name: 'Zed', email: 'z@example.com', plan: 'monthly' }, ada)).status, 409);
    const page = (await call('GET', '/memberships?state=active', undefined, ada)).body;
    assert.deepEqual(page.counts, { active: 1, ending: 0, lapsed: 0 });
    // Twenty days on it is ending, and the job writes down that it has said so.
    for (let i = 0; i < 20; i++) await pass(86_400_000);
    const [item] = (await call('GET', '/memberships?state=ending', undefined, ada)).body.items;
    assert.equal(item.state, 'ending');
    const renewed = (await call('POST', `/memberships/${made.body.id}/renew`, {}, ada)).body;
    assert.deepEqual([renewed.remindedFor, renewed.ends], ['2026-06-01', '2026-07-01']);
  }));

test('P11 court booking', () =>
  run('p11', ['admin', 'member'], async (call, as) => {
    const ada = await as('admin', 'Ada');
    const ben = await as('member', 'Ben');
    const court = (await call('POST', '/courts', { name: 'One', indoor: true }, ada)).body;
    const slots = async () => (await call('GET', `/courts/${court.id}/day?date=${day(2)}`, undefined, ben)).body;
    assert.equal((await slots()).length, 13);
    assert.deepEqual((await slots())[0], { hour: 9, bookingId: null, personName: null });
    const book = (hour: number, n = 2) => call('POST', '/bookings', { court: court.id, day: day(n), hour }, ben);
    const first = await book(9);
    assert.equal(first.status, 200);
    assert.equal((await book(9)).status, 409);
    assert.equal((await book(10, -1)).status, 409);
    assert.equal((await book(10, 15)).status, 409);
    assert.equal((await book(10)).status, 200);
    assert.equal((await book(11)).status, 409);
    assert.equal((await slots())[0].personName, 'Ben');
    assert.equal((await call('GET', '/bookings/mine', undefined, ben)).body.length, 2);
    assert.equal((await call('POST', `/bookings/${first.body.id}/cancel`, {}, ben)).status, 200);
  }));

test('every client of the briefs type-checks', () => typecheck(checks));
