// What running the practice apps showed up.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { compareText, sortBy } from '../../app/src/lakon/pure.ts';
import { flow, nextAt } from '../server/flows.ts';
import { checks, clean, one, scratch, serving } from './behaviour-support.ts';
import { sharedRuntime, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const fixture = readFileSync(new URL('./fixtures/v08.lakon', import.meta.url), 'utf8');

const HEAD = `app "A"
  home Main
  users people: Person

type Person
  id: Id
  email: Email
  role: admin | member

table people: Person

type Item
  id: Id
  name: Text
  n: Number

table items: Item

api GET /items
  allow signedIn
  return items

api GET /secret
  allow admin
  return items
`;

test('a `whole` input takes no fraction, in a body or a query', async () => {
  await serving('whole', fixture, async (call) => {
    assert.equal((await call('POST', '/items', { n: 3, from: 'a' }, 'member')).status, 200);
    assert.equal((await call('POST', '/items', { from: 'a' }, 'member')).status, 200);
    const refused = await call('POST', '/items', { n: 1.5, from: 'a' }, 'member');
    assert.equal(refused.status, 400);
    assert.match(JSON.stringify(refused.body), /Must be a whole number/);
    assert.equal((await call('GET', '/items?when=2.5', undefined, 'member')).status, 400);
    assert.equal((await call('GET', '/items?when=2', undefined, 'member')).status, 200);
  });
});

test('a `whole` field checks itself, shows a keypad without a point, and is needed to fill a `whole` input', () => {
  const { files } = clean(fixture);
  assert.match(files.get('Main.tsx')!, /isWhole\(\)/);
  assert.match(files.get('Main.tsx')!, /keyboardType="number-pad"/);
  checks.set('v08', files);
  const form = (field: string, input = 'Number whole') => `${HEAD}
api POST /x
  allow signedIn
  input n: ${input}
  return n

screen Main
  form "Go" -> POST /x
    ${field}
`;
  clean(form('field n: Number "N" required min 1 whole'));
  // Left out, it is the input's.
  assert.match(clean(form('field n: Number "N"')).files.get('Main.tsx')!, /isWhole\(\)/);
  one(form('field n: Text "N" required whole #!', 'Text'), 'bad-field-rule', /only applies to Number/);
  assert.match(clean(form('field n: Money "N" required whole', 'Money whole')).files.get('Main.tsx')!, /isWhole\(\)/);
});

test('named totals are present under the load condition, even for empty lists', () => {
  const program = (line: string) => `${HEAD}
screen Main
  data hidden = GET /secret when user.role == admin
  let total = sum(h in hidden: h.n)
  let size = count(hidden)
  let mean = avg(h in hidden: h.n)
  text "Check" when ${line}
`;
  checks.set('namedTotals', clean(program('user.role == admin and total < 0 and size > 1')).files);
  clean(program('hidden != none and total > 0'));
  one(program('total > 0 #!'), 'maybe-none', /total/);
  one(program('user.role == admin and mean > 0 #!'), 'maybe-none', /mean/);
});

test('`data ... when` loads only then, and counts as loaded under the same condition', () => {
  const screen = (body: string) => `${HEAD}
screen Main
  data items: [Item] = GET /items
  data hidden: [Item] = GET /secret when user.role == admin
${body}
`;
  const good = clean(
    screen(`  let big = h in hidden where h.n > 1
  list i in items
    text i.name
  text "{count(hidden)} {count(big)}" when user.role == admin
  section "S" when count(items) > 0 and user.role == admin and count(big) > 0
    list h in hidden
      text h.name`),
  );
  assert.match(good.files.get('Main.tsx')!, /useQuery<Item\$?\[\] \| undefined>\(!eq\(user\.role, 'admin'\) \? undefined : '\/secret'\)/);
  checks.set('gated', good.files);
  // What goes over it shows nothing while it is not loaded; other uses need the condition.
  const empty = clean(screen('  list h in hidden\n    text h.n\n    empty "none"\n  bars h in hidden: h.name, h.n\n  text "{count(hidden)} {sum(h in hidden: h.n)} {first(hidden).n}"\n  stat "N" count(hidden)\n  text "any" when any(h in hidden where h.n > 1)'));
  assert.match(empty.files.get('Main.tsx')!, /\{hidden !== undefined && \(\s*<List/);
  checks.set('empty', empty.files);
  one(screen('  text "x" when count(hidden) > 0 #!'), 'maybe-none', /`hidden` is loaded only under a `when`/);
  one(screen('  pick w "P" from h in hidden: h.name #!\n  state w: Id? = none'), 'maybe-none', /`hidden`/);
  // Brackets around a condition do not make it another one.
  clean(screen('  text "x" when (user.role == admin) and count(hidden) > 0'));
  clean(screen('  text "{count(hidden)}" when (user.role == admin)'));
  // Asking whether it is there is the other way, and what was not loaded is not there.
  const asked = clean(screen('  text "there" when hidden != none\n  text "not there" when hidden == none'));
  assert.match(asked.files.get('Main.tsx')!, /\{has\(hidden\) && /);
  assert.match(asked.files.get('Main.tsx')!, /\{!has\(hidden\) && |\{eq\(hidden, null\) && /);
  checks.set('asked', asked.files);
  // Checking a source covers lists filtered from it, but no independent request.
  const filtered = clean(screen(`  let big = h in hidden where h.n > 1
  let named = h in big where h.name != ""
  text "Some" when hidden != none and count(named) > 0`));
  checks.set('filtered', filtered.files);
  one(screen(`  data other = GET /secret when user.role == admin
  let big = h in other where h.n > 1
  text "Some" when hidden != none and count(big) > 0 #!`), 'maybe-none', /`big`/);
  // Read before the condition that loads it is known to hold.
  one(screen('  text "x" when count(hidden) > 0 and user.role == admin #!'), 'maybe-none', /`hidden`/);
});

test('someone who can get to a screen must be able to read what it loads for them', () => {
  const app = (nav: string, screens: string) => `${HEAD.replace('home Main', nav)}\n${screens}`;
  const main = `screen Main
  data secret: [Item] = GET /secret #!
  text "{count(secret)}"
`;
  one(app('home Main', main), 'no-role', /Someone who is member can open `Main`.*Write `data secret: \[Item\] = GET \/secret when user\.role == admin`/);

  const mixed = `screen Main
  data items: [Item] = GET /items
  data secret: [Item] = GET /secret #!
  text "{count(items) + count(secret)}"

screen Other
  text "o"
`;
  // A tab that reads something a role may not is hidden from that role.
  assert.match(clean(app('tabs Main, Other', mixed.replace(' #!', ''))).files.get('_app.tsx')!, /tabRoles=\{\{ Main: \['admin'\] \}\}/);

  // All that a tab loads is forbidden: the tab is hidden, as before.
  const hidden = `screen Main
  text "m"

screen Secret
  data secret: [Item] = GET /secret
  text "{count(secret)}"
`;
  assert.match(clean(app('tabs Main, Secret', hidden)).files.get('_app.tsx')!, /tabRoles=\{\{ Secret: \['admin'\] \}\}/);

  const linked = (when: string) => `screen Main
  button "Open" -> go Secret${when}

screen Secret
  data secret: [Item] = GET /secret #!
  text "{count(secret)}"
`;
  one(app('home Main', linked('')), 'no-role', /Someone who is member can open `Secret`/);
  one(app('home Main', linked(' when user.role == member')), 'no-role', /member/);
  clean(app('home Main', linked(' when user.role == admin').replace(' #!', '')));
  clean(app('home Main', linked(' when user.role != member').replace(' #!', '')));
});

test('what is loaded stays on screen only while a `search` changes the question', () => {
  const screen = (states: string, path: string) =>
    clean(`${HEAD}
api GET /find
  allow signedIn
  input q: Text?
  input page: Number?
  return items

screen Main
  state q: Text = ""
  state page: Number = 1
  data found: [Item] = GET /find${path}
  ${states}
  list f in found
    text f.name
`).files.get('Main.tsx')!;
  const search = 'search q "Find"';
  assert.match(screen(search, '?q={q}'), /useQuery<Item\$?\[\]( \| undefined)?>\(path`[^`]*`, ''\)/);
  assert.match(screen(search, '?q={q}&page={page}'), /JSON\.stringify\(\[page\]\)\)/);
  assert.match(screen('button "Next" -> set page = page + 1', '?page={page}'), /useQuery<Item\$?\[\]( \| undefined)?>\(path`[^`]*`\);/);
});

test('`every day at` and `every <weekday> at` follow the server clock', async () => {
  // Pacific/Auckland: the clocks go back on 5 April 2026 and forward on 27 September.
  assert.equal(process.env.TZ, 'Pacific/Auckland');
  const day = { weekday: null, hour: 8, minute: 0 };
  let at = Date.parse('2026-04-03T00:00:00+13:00');
  const times = [0, 1, 2, 3].map(() => new Date((at = nextAt(day, at))).toISOString());
  assert.deepEqual(times, ['2026-04-02T19:00:00.000Z', '2026-04-03T19:00:00.000Z', '2026-04-04T20:00:00.000Z', '2026-04-05T20:00:00.000Z']);
  assert.equal(new Date(nextAt(day, Date.parse('2026-09-26T09:00:00+12:00'))).toISOString(), '2026-09-26T19:00:00.000Z');
  // A time the clocks skip runs an hour later, once; one shown twice runs once.
  const skipped = nextAt({ weekday: null, hour: 2, minute: 30 }, Date.parse('2026-09-27T00:00:00+12:00'));
  assert.equal(new Date(skipped).getHours(), 3);
  const twice = { weekday: null, hour: 2, minute: 30 };
  const first = nextAt(twice, Date.parse('2026-04-05T00:00:00+13:00'));
  assert.equal(new Date(nextAt(twice, first)).getDate(), 6);
  // Each day of the week, from Friday 1 May: the date of the next one.
  const names = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const dates = names.map((name) => {
    const text = clean(`${HEAD}\nflow f every ${name} at 09:15\n  for i in items\n    remove i\n\nscreen Main\n  text "a"\n`).server;
    assert.match([...text.values()].join(), new RegExp(`every: '${name} at 09:15'`));
    const found = flow('f', {}, () => [], { every: `${name} at 09:15` }).at!;
    return new Date(nextAt(found, Date.parse('2026-05-01T12:00:00+12:00'))).getDate();
  });
  assert.deepEqual(dates, [4, 5, 6, 7, 8, 2, 3]);
  // 0 is Sunday: Monday 17:30 asked on a Monday evening is a week on.
  const monday = nextAt({ weekday: 1, hour: 17, minute: 30 }, Date.parse('2026-05-04T18:00:00+12:00'));
  assert.equal(new Date(monday).toISOString(), '2026-05-11T05:30:00.000Z');

  const { server } = clean(fixture);
  const folder = join(scratch, 'schedule');
  writeServer(folder, sharedRuntime(scratch), server);
  const { config } = await import(join(folder, 'main.ts'));
  const runtime = await import(join(folder, 'runtime/index.ts'));
  const tables = await import(join(folder, 'tables.ts'));
  const clock = { now: Date.parse('2026-05-01T07:00:00+12:00') };
  const open = () => runtime.createApp({ ...config, db: join(folder, 'test.db'), auth: { dev: true }, devHeaders: true, clock: () => clock.now, pollMs: 0, log: () => {} });
  const count = (app: any) => app.data((d: any) => d.list(tables.totals)).length;
  const to = async (app: any, when: string) => {
    clock.now = Date.parse(when);
    await app.tick();
    return count(app);
  };
  let app = open();
  assert.equal(await to(app, '2026-05-01T07:59:00+12:00'), 0);
  assert.equal(await to(app, '2026-05-01T08:00:00+12:00'), 1);
  assert.equal(await to(app, '2026-05-01T23:00:00+12:00'), 1);
  await app.close();
  // Three mornings missed: one run on start, and the next at its usual time.
  clock.now = Date.parse('2026-05-04T11:00:00+12:00');
  app = open();
  assert.equal(await to(app, '2026-05-04T11:00:00+12:00'), 2);
  await app.close();
  app = open();
  assert.equal(await to(app, '2026-05-05T07:59:00+12:00'), 2);
  assert.equal(await to(app, '2026-05-05T08:00:00+12:00'), 3);
  await app.close();
});

test('`data` may be asked for with what the `data` above it holds', () => {
  const screen = (data: string) => `${HEAD}
api GET /one/{id}
  allow signedIn
  load i: Item = id
  return i

api GET /head
  allow signedIn
  return first(items)

screen Main
${data}
  text "x"
`;
  const chained = clean(screen('  data head: Item? = GET /head\n  data one: Item = GET /one/{head.id} when head != none'));
  assert.match(chained.files.get('Main.tsx')!, /headQuery\.data === undefined \|\| !has\(headQuery\.data!?\) \? undefined : path`\/one\/\$\{headQuery\.data!\.id\}`/);
  checks.set('chained', chained.files);
  const first = clean(screen('  data all: [Item] = GET /items\n  data one: Item = GET /one/{first(all).id} when first(all) != none'));
  checks.set('first', first.files);
  one(screen('  data all: [Item] = GET /items\n  data one: Item = GET /one/{first(all).id} #!'), 'maybe-none', /Check it with `first\(all\) != none`/);
  one(screen('  data one: Item = GET /one/{head.id} #!\n  data head: Item = GET /one/{user.id}'), 'unknown-name', /declared below it\. Move `data head` above it/);
  one(screen('  data one: Item = GET /one/{head.id} #!\n  data head: Item = GET /one/{one.id}'), 'unknown-name', /read each other/);
  one(screen('  data one: Item = GET /one/{one.id} #!'), 'unknown-name', /reads itself/);
});

test('a `let` may hold an object, and style conditions chain and take parentheses', async () => {
  const program = `${HEAD}
api GET /sum
  allow anyone
  let counts = {all: count(items), big: 2}
  require counts.all >= 0 else "no"
  return {counts: counts, all: counts.all}

flow tidy every 1d
  let limit = {n: count(items) - 1}
  for i in items where i.n > limit.n
    remove i

api POST /items
  allow anyone
  input n: Number
  add item: Item = {name: "i", n: n}
  return item

screen Main
  data items: [Item] = GET /items
  let counts = {all: count(items)}
  stat "All" counts.all
  text "a" danger if counts.all > 2 else warning if counts.all > 1 else muted
  text "b" danger if counts.all > 2 else (warning if counts.all > 1 else success)
`;
  checks.set('objects', clean(program).files);
  await serving('objects', program, async (call, pass) => {
    assert.deepEqual((await call('GET', '/sum')).body, { counts: { all: 0, big: 2 }, all: 0 });
    for (const n of [0, 1, 5]) await call('POST', '/items', { n });
    await pass(86_400_000);
    await pass(1000);
    // Of three rows, the one above the limit of two is removed.
    assert.equal((await call('GET', '/sum')).body.all, 2);
  });
});

test('text sorts the same everywhere: ignoring case, so that case variants keep the order they were in or go by the next key', () => {
  assert.deepEqual(['banana', 'apple', 'Cherry', 'Apple', 'éclair', 'egg', 'Zoo'].sort(compareText), ['apple', 'Apple', 'banana', 'Cherry', 'éclair', 'egg', 'Zoo']);
  const rows = [{ k: 'b', n: 1 }, { k: 'a', n: 2 }, { k: 'b', n: 3 }];
  assert.deepEqual(sortBy(rows, (r) => r.k).map((r) => r.n), [2, 1, 3]);
  assert.deepEqual(sortBy(rows, (r) => r.k, true).map((r) => r.n), [1, 3, 2]);
  const people = [{ name: 'BOB', at: 3 }, { name: 'Bob', at: 2 }, { name: 'bob', at: 1 }];
  assert.deepEqual(sortBy(people, [(p) => p.name, (p) => p.at]).map((p) => p.name), ['bob', 'Bob', 'BOB']);
});

test('`round`, `floor` and `ceil` never give -0', async () => {
  await serving('zero', `${HEAD}
api GET /zero
  allow anyone
  return ["{round(0 - 0.4)}", "{(0 - 0.04) as decimal}", "{(0 - 0.001) as money}", "{(0 - 0.001) as percent}", "{(0 - 0.05) as decimal}"]

screen Main
  text "a"
`, async (call) => {
    assert.deepEqual((await call('GET', '/zero')).body, ['0', '0.0', '£0.00', '0%', '-0.1']);
  });
});

test('the clients of these programs type-check', () => {
  typecheck(checks);
});
