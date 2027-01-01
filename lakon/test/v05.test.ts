// Lists built from lists, the functions and lengths of time of v0.3, and the caller's own row.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as pure from '../../app/src/lakon/pure.ts';
import { checks, clean, one, scratch, serving } from './behaviour-support.ts';
import { sharedRuntime, writeServer } from './server-support.ts';
import { root, typecheck } from './support.ts';

const BASE = `app "A"
  home Main
  users people: Person

type Person
  id: Id
  email: Email
  role: admin | member
  name: Text?

table people: Person

type Book
  id: Id
  title: Text
  genre: Text
  price: Money
  state: in | out
  bought: Date

table books: Book

type Review
  id: Id
  book: Id
  stars: Number

table reviews: Review

api POST /books
  allow anyone
  input title: Text
  input genre: Text
  input price: Money
  add book: Book = {title: title, genre: genre, price: price, state: in, bought: today}
  return book

api POST /reviews
  allow anyone
  input book: Id
  input stars: Number
  add review: Review = {book: book, stars: stars}

type Line
  title: Text
  stars: Number?

type Shelf
  genre: Text
  total: Money
  lines: [Line]
`;

const PAGE = `screen Main
  title "Main"
  data shelves: [Shelf] = GET /shelves
  let lines = s in shelves: {genre: s.genre, count: count(s.lines), state: in}
  let titles = unique(s in shelves: s.genre)
  list t in titles
    text t
  list l in lines
    text "{l.genre} {l.count}"
    badge l.state
  bars d in range(1, 7): d, count(s in shelves where weekday(today) == d)
  bars l in (s in shelves sort s.genre: {name: lower(s.genre), value: round(s.total, 1)}): l.name, l.value
  text sum(s in shelves: s.total) as decimal
  text "{year(today)}-{month(today)} {hour(now)}:{minute(now)}"
  text today + 2h as time
  text now + 1w + 1mo + 1y as date
  list n in unique(s in shelves: count(s.lines))
    text "{n}" when n > 1
`;

const HOME = 'screen Main\n  title "Main"\n';

const shelves = `api GET /shelves
  allow anyone
  return g in unique(b in books sort b.genre: b.genre): {genre: g, total: sum(b in books where b.genre == g: b.price), lines: b in books where b.genre == g sort b.title: {title: b.title, stars: avg(r in reviews where r.book == b.id: r.stars)}}
`;

test('a list is built from a list, nested, and matches the type the screen declares', async () => {
  checks.set('page', clean(BASE + shelves + PAGE).files);
  await serving('shelves', BASE + shelves + PAGE, async (call) => {
    assert.deepEqual((await call('GET', '/shelves')).body, []);
    const b = (await call('POST', '/books', { title: 'b', genre: 'sf', price: 2.5 })).body;
    await call('POST', '/books', { title: 'a', genre: 'sf', price: 1 });
    await call('POST', '/books', { title: 'c', genre: 'art', price: 3 });
    await call('POST', '/reviews', { book: b.id, stars: 4 });
    await call('POST', '/reviews', { book: b.id, stars: 5 });
    assert.deepEqual((await call('GET', '/shelves')).body, [
      { genre: 'art', total: 3, lines: [{ title: 'c', stars: null }] },
      { genre: 'sf', total: 3.5, lines: [{ title: 'a', stars: null }, { title: 'b', stars: 4.5 }] },
    ]);
  });
});

test('a reply built from a list has to fit the screen field by field', () => {
  const bad = (from: string, to: string, says: RegExp) => one(BASE + shelves.replace(from, to) + PAGE.replace('GET /shelves', 'GET /shelves #!'), 'api-mismatch', says);
  bad('title: b.title, ', '', /`shelves\.lines` has no `title`/);
  bad('total: sum(b in books where b.genre == g: b.price)', 'total: g', /`shelves\.total` is Text where Money is expected/);
  bad('title: b.title', 'title: b.title, id: b.id', /`id`/);
});

test('values written out fill a `type` with the same fields', () => {
  const api = (lines: string, mark = '') => `${BASE}type Cart
  id: Id
  lines: [Line]

table carts: Cart

api POST /carts
  allow anyone
  add cart: Cart = {lines: ${lines}}${mark}
  return cart
`;
  clean(HOME + api('[{title: "a", stars: 1}, {title: "b", stars: none}]'));
  clean(HOME + api('b in books: {title: b.title, stars: 1}'));
  one(HOME + api('b in books: {title: b.title}', ' #!'), 'bad-assign', /`lines` holds \[Line\]/);
});

test('functions and lengths of time, on the server as on the client', async () => {
  const api = `api GET /calc
  allow anyone
  input n: Number = 3
  input day: Date = today
  input at: DateTime = now
  return {range_: range(1, n), none_: range(n, 1), big: count(range(1, 10000)), r2: round(2.675, 2), r0: round(2.5), u: unique([1, 2, 1]), wd: weekday(day), y: year(day), m: month(day), h: hour(at), mi: minute(at), low: lower("ABC"), mo: day + 1mo, back: day - 1mo, yr: day + 1y, wk: day + 2w, many: day + (n * 1d), less: day - (n * 1w), clock: day + 2h, later: at + (n * 1h), next: at + 1d, months: at + (n * 1mo)}
`;
  await serving('calc', BASE + HOME + api, async (call) => {
    const at = new Date(2027, 3, 3, 12, 30).toISOString();
    const local = (...parts: [number, number, number, number?, number?]) => new Date(parts[0], parts[1], parts[2], parts[3] ?? 0, parts[4] ?? 0).toISOString();
    assert.deepEqual((await call('GET', `/calc?day=2028-01-31&at=${at}`)).body, {
      range_: [1, 2, 3], none_: [3].slice(1), big: 10000, r2: 2.68, r0: 3, u: [1, 2], wd: 1, y: 2028, m: 1, h: 12, mi: 30, low: 'abc',
      mo: '2028-02-29', back: '2027-12-31', yr: '2029-01-31', wk: '2028-02-14', many: '2028-02-03', less: '2028-01-10',
      clock: local(2028, 0, 31, 2), later: local(2027, 3, 3, 15, 30), next: local(2027, 3, 4, 12, 30), months: local(2027, 6, 3, 12, 30),
    });
    assert.equal((await call('GET', '/calc?day=2028-02-29')).body.yr, '2029-02-28');
  });
  // The same helpers run in the app. A day is of the calendar across the end of summer time.
  assert.equal(pure.hours(new Date(2027, 3, 3, 12).toISOString(), pure.shiftDays(new Date(2027, 3, 3, 12).toISOString(), 1)), 25);
  assert.equal(pure.shiftMonths(new Date(2027, 8, 25, 12).toISOString(), 1), new Date(2027, 9, 25, 12).toISOString());
  assert.deepEqual(pure.rangeOf(1.5, 3), [2, 3]);
  // By value, whatever the order of the fields: an `id` alone does not make two built objects one.
  assert.deepEqual(pure.uniqueOf([{ id: 'a', n: 1 }, { n: 1, id: 'a' }, { id: 'a', n: 2 }]), [{ id: 'a', n: 1 }, { id: 'a', n: 2 }]);
});

test('in an api the caller\'s own row is read; a screen has only `id`, `role`, `email` and `name`', async () => {
  const api = `api POST /people
  allow anyone
  input email: Email
  input name: Text?
  add person: Person = {email: email, name: name, role: member}
  return person

type Me
  name: Text?
  email: Email

api GET /me
  allow signedIn
  return {name: user.name, email: user.email}

type Maybe
  name: Text?
  hello: Text
  mine: Bool

api GET /who
  allow anyone
  return {name: user.name, hello: "Hi " + user.name, mine: user.email != none}
`;
  const screen = `screen Main
  title "Main"
  data me: Me = GET /me
  data who: Maybe = GET /who
  text me.email
  text who.hello
`;
  checks.set('caller', clean(BASE + api + screen).files);
  await serving('caller', BASE + HOME + api, async (call) => {
    const ann = (await call('POST', '/people', { email: 'ann@example.com', name: 'Ann' })).body;
    assert.deepEqual((await call('GET', '/me', undefined, `member/${ann.id}`)).body, { name: 'Ann', email: 'ann@example.com' });
    assert.equal((await call('GET', '/me', undefined, 'member/nobody')).status, 404);
    assert.deepEqual((await call('GET', '/who', undefined, `member/${ann.id}`)).body, { name: 'Ann', hello: 'Hi Ann', mine: true });
    assert.deepEqual((await call('GET', '/who')).body, { name: null, hello: 'Hi ', mine: false });
  });
  one(`${BASE}screen Main\n  title "Main"\n  text user.phone #!\n`, 'unknown-field', /load it in an api/);
});

test('lists inside lists over tables of thousands of rows stay quick', async (t) => {
  const api = `api POST /fill
  allow anyone
  for n in range(1, 2000)
    add book: Book = {title: "t{n}", genre: "g{n}", price: n, state: in, bought: today}
    add review: Review = {book: book.id, stars: 1}

api GET /join
  allow anyone
  return b in books: {title: b.title, stars: sum(r in reviews where r.book == b.id: r.stars)}
`;
  await serving('join', BASE + HOME + api, async (call) => {
    assert.equal((await call('POST', '/fill', {})).status, 204);
    const start = performance.now();
    const reply = await call('GET', '/join');
    t.diagnostic(`2,000 x 2,000 join: ${Math.round(performance.now() - start)} ms`);
    assert.equal(reply.body.length, 2000);
    assert.ok(reply.body.every((row: any) => row.stars === 1));
  });
});


test('what the practice briefs needed: nested objects, choice words either way, rounding and starting from nothing', async () => {
  const types = `type Counts
  cheap: Number
  dear: Number

type Priced
  title: Text
  kind: cheap | dear | free

type Sums
  counts: Counts
  items: [Priced]
  average: Number?
`;
  const api = `api GET /sums
  allow anyone
  let all = b in books sort b.title: {title: b.title, kind: free if b.price == 0 else cheap if b.price < 2 else dear}
  return {counts: {cheap: count(b in all where b.kind == cheap), dear: count(b in all where b.kind == dear)}, items: all, average: round(avg(b in books: b.price), 1)}
`;
  const screen = `screen Main
  title "Main"
  data sums: Sums = GET /sums
  text sums.counts.cheap
  text "{sums.average as decimal}" when sums.average != none
  form "Save" -> POST /books then refresh
    field title: Text "Title" required max 80
    field genre: Text "Genre" required
    field price: Money "Price" = sums.average required
`;
  checks.set('briefs', clean(BASE + types + api + screen).files);
  await serving('briefs', BASE + types + HOME + api, async (call) => {
    assert.deepEqual((await call('GET', '/sums')).body, { counts: { cheap: 0, dear: 0 }, items: [], average: null });
    await call('POST', '/books', { title: 'a', genre: 'g', price: 1 });
    await call('POST', '/books', { title: 'b', genre: 'g', price: 2.5 });
    assert.deepEqual((await call('GET', '/sums')).body, { counts: { cheap: 1, dear: 1 }, items: [{ title: 'a', kind: 'cheap' }, { title: 'b', kind: 'dear' }], average: 1.8 });
  });
  one(`${BASE.replace('  users', '  public Main\n  users')}screen Main #!\n`.replace('public Main\n', 'public Main #!\n').replace('screen Main #!', 'screen Main\n  title "M"'), 'bad-app', /keep it private/);
});


const tsc = (project: string) => spawnSync(process.execPath, [join(root, '../app/node_modules/typescript/bin/tsc'), '-p', project], { encoding: 'utf8' });

test('the servers of these programs type-check, as strictly as the runtime does', () => {
  const folder = join(scratch, 'strict');
  mkdirSync(folder);
  const shared = sharedRuntime(folder);
  for (const name of ['v04', 'v05', 'briefs/p3', 'briefs/p5', 'briefs/p8', 'briefs/p11']) {
    const { server, files } = clean(readFileSync(join(root, `test/fixtures/${name}.lakon`), 'utf8'));
    writeServer(join(folder, name.replace('/', '-')), shared, server);
    checks.set(name.replace('/', '-'), files);
  }
  const config = { extends: join(root, 'tsconfig.json'), compilerOptions: { typeRoots: [join(root, '../app/node_modules/@types')] }, include: ['**/*.ts'] };
  writeFileSync(join(folder, 'tsconfig.json'), JSON.stringify(config));
  const checked = tsc(folder);
  assert.equal(checked.status, 0, checked.stdout);
});

test('a list built in a flow keeps what it held when reached', async () => {
  const text = readFileSync(join(root, 'test/fixtures/v05.lakon'), 'utf8');
  const people = `
api POST /test/people
  allow anyone
  input email: Email
  add person: Person = {email: email, role: admin, name: "Ann"}
  return person
`;
  await serving('report', text + people, async (call, pass) => {
    const ann = `admin/${(await call('POST', '/test/people', { email: 'ann@example.com' })).body.id}`;
    assert.equal((await call('POST', '/books', { title: 'Emma', genre: 'novel', price: 2 }, ann)).status, 204);
    await pass(1);
    await call('POST', '/books', { title: 'Late', genre: 'sf', price: 3 }, ann);
    await pass(3_600_001);
    const notes = (await call('GET', '/notes', undefined, ann)).body.map((n: any) => n.text);
    // The first run listed one book; the second, started later, lists both and is still waiting.
    assert.deepEqual(notes, ['Emma (novel) Yes In', 'genres 1 £2.00']);
    assert.equal((await call('GET', '/mine', undefined, ann)).body.name, 'Ann');
    assert.equal((await call('GET', '/page', undefined, ann)).body.shelves[0].lines[0].title, 'emma');
  });
});

test('hours added to a date are that time on its clock; added to a moment they are time passing', () => {
  // Summer time ends on 4 April 2027 and begins on 26 September in Auckland.
  for (const [date, month, d] of [['2027-04-04', 3, 4], ['2027-09-26', 8, 26]] as const) {
    assert.equal(pure.shiftTime(date, 9 * 3_600_000), new Date(2027, month, d, 9).toISOString());
    const start = new Date(2027, month, d).toISOString();
    assert.equal(Date.parse(pure.shiftTime(start, 9 * 3_600_000)) - Date.parse(start), 9 * 3_600_000);
  }
  assert.equal(pure.shiftTime('2027-01-01', -3_600_000), new Date(2026, 11, 31, 23).toISOString());
});

test('`user` is not a value by itself, and an unknown field of it lists the ones there are', () => {
  one(`${BASE}${HOME}api GET /x\n  allow signedIn\n  let me = user #!\n  return me.name\n`, 'type-mismatch', /not a value by itself/);
  one(`${BASE}${HOME}api GET /x\n  allow signedIn\n  return user.nme #!\n`, 'unknown-field', /`user` has no field `nme`/);
});

test('every server check leaves its clients checked too', () => typecheck(checks));
