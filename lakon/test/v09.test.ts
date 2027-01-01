// What attacking the newest parts turned up.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { checks, clean, one, scratch, serving } from './behaviour-support.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

/** Every program here whose server runs, to type-check it as well. */
const servers = new Map<string, Map<string, string>>();
const run: typeof serving = (name, text, work) => {
  servers.set(name, clean(text).server);
  return serving(name, text, work);
};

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
  kind: low | mid | high?
  owner: Id?

table items: Item

api GET /items
  allow signedIn
  return items

api POST /items
  allow signedIn
  input n: Number
  input kind: low | mid | high?
  input owner: Id?
  add item: Item = {name: "i", n: n, kind: kind, owner: owner}
  return item
`;
const screen = (views: string) => `${HEAD}
screen Main
  state s: low | mid | high = low
  data items: [Item] = GET /items
${views}
`;

test('`for` in an api skips an item that is gone, as a flow does, and reads a changed one fresh', async () => {
  const program = `${screen('  text "x"')}
api POST /dedupe
  allow signedIn
  for a in items sort a.n
    remove b in items where b.n == a.n and b.id != a.id
  return count(items)

api POST /early
  allow signedIn
  let all = i in items sort i.n
  remove i in items where i.n == 1
  for i in all
    set i.name = "kept"
  return i in items: i.name

api POST /bump
  allow signedIn
  for a in items sort a.n
    set b.n = b.n + 10 when b != none
    add copy: Item = {name: "copy", n: a.n}
  return i in items where i.name == "copy": i.n

api POST /first/{id}
  allow signedIn
  load picked: Item = id
  for a in items sort a.n
    set a.n = a.n + picked.n
  return i in items sort i.n: i.n
`.replace('    set b.n = b.n + 10 when b != none\n', '    set a.n = a.n + 10\n');
  await run('for', program, async (call) => {
    for (const n of [1, 1, 2, 2]) await call('POST', '/items', { n }, 'admin');
    assert.deepEqual((await call('POST', '/dedupe', {}, 'admin')).body, 2);
    assert.deepEqual((await call('POST', '/bump', {}, 'admin')).body, [11, 12]);
    await call('POST', '/items', { n: 1 }, 'admin');
    const early = await call('POST', '/early', {}, 'admin');
    assert.equal(early.status, 200, JSON.stringify(early.body));
    assert.deepEqual(early.body, ['kept', 'kept', 'kept', 'kept']);
  });
});

test('`none` in a list matches `none`, with `in` and `not in`, on both sides', async () => {
  const program = `${screen(`  list i in items where i.kind in [mid, none] and i.owner not in [none, user.id]
    text "a" when i.kind not in [low, none]
    text "b" when i.n in [first(x in items where x.n > 9).n, 2]
    text "c" when i in [first(x in items where x.n > 9)]
    text "d" when i not in [first(x in items where x.n > 9), first(items)]`)}
api GET /kinds
  allow signedIn
  return i in items where i.kind in [mid, none] sort i.n: i.n

api GET /owners
  allow signedIn
  return i in items where i.owner not in [none, user.id] sort i.n: i.n

api GET /nothing
  allow signedIn
  return i in items where i in [first(x in items where x.n > 9)] sort i.n: i.n

api GET /others
  allow signedIn
  return i in items where i not in [first(x in items where x.n > 9), first(x in items where x.n == 1)] sort i.n: i.n

api GET /absent
  allow signedIn
  return i in items where none in [i.kind] sort i.n: i.n
`;
  checks.set('none-in', clean(program).files);
  await run('none-in', program, async (call) => {
    await call('POST', '/items', { n: 1, kind: 'low', owner: 'member-1' }, 'member');
    await call('POST', '/items', { n: 2, kind: 'mid', owner: 'other' }, 'member');
    await call('POST', '/items', { n: 3 }, 'member');
    const get = async (path: string) => (await call('GET', path, undefined, 'member')).body;
    assert.deepEqual(await get('/kinds'), [2, 3]);
    assert.deepEqual(await get('/owners'), [2]);
    assert.deepEqual(await get('/nothing'), []);
    assert.deepEqual(await get('/others'), [2, 3]);
    assert.deepEqual(await get('/absent'), [3]);
  });
});

test('`unique` compares built objects whole', async () => {
  const program = `${screen('  text "x"')}
api GET /pairs
  allow signedIn
  return {built: unique(i in items: {id: i.owner, n: i.n}), rows: count(unique(i in items: first(x in items where x.n == i.n)))}
`;
  await run('unique', program, async (call) => {
    for (const n of [1, 1, 2]) await call('POST', '/items', { n, owner: 'o' }, 'member');
    assert.deepEqual((await call('GET', '/pairs', undefined, 'member')).body, { built: [{ id: 'o', n: 1 }, { id: 'o', n: 2 }], rows: 2 });
  });
});

test('a fraction of a day moves a time by its hours, and leaves a date on the day it falls on', async () => {
  const program = `${screen('  text "x"')}
api GET /when
  allow signedIn
  input half: Number = 0.5
  return {moment: now + (0.5 * 1d), back: now - (half * 1d), week: now + (half * 1w), date: today + (0.5 * 1d), most: today + (1.9 * 1d), week2: today + (half * 1w), before: today - (half * 1d)}
`;
  await run('fraction', program, async (call) => {
    assert.deepEqual((await call('GET', '/when', undefined, 'member')).body, {
      moment: '2026-05-01T13:00:00.000Z',
      back: '2026-04-30T13:00:00.000Z',
      week: '2026-05-04T13:00:00.000Z',
      date: '2026-05-01',
      most: '2026-05-02',
      week2: '2026-05-04',
      before: '2026-04-30',
    });
  });
});

test('`none` and a choice between words can be sent in a request body', async () => {
  const program = screen(`  button "a" -> POST /items {n: 1, kind: none, owner: none}
  button "b" -> POST /items {n: 1, kind: high if s == low else low}
  list i in items
    button "c" -> POST /items {n: 1, kind: (high if i.n > 1 else mid) if i.n > 0 else none}
    button "d" -> POST /items {n: 1, kind: s if i.n > 1 else low}
  form "F" -> POST /items {n: 1, kind: none}
    field q: Text? "Q"`);
  const { files } = clean(program);
  assert.match(files.get('Main.tsx')!, /kind: eq\(s, 'low'\) \? 'high' : 'low'/);
  checks.set('bodies', files);
  one(screen('  button "a" -> POST /items {n: none} #!'), 'api-mismatch', /can be empty/);
  one(screen('  button "a" -> POST /items {n: 1, kind: hgh if s == low else low} #!'), 'unknown-name', /`high`/);
  await run('bodies', program, async (call) => {
    assert.equal((await call('POST', '/items', { n: 1, kind: null, owner: null }, 'member')).status, 200);
  });
});

test('a `?\?` over a field that may be hidden sends what it falls back to', () => {
  const program = `${HEAD}
screen Main
  state more: Bool = false
  form "F" -> POST /items {n: n + (extra ?? 0), owner: note ?? "none given"}
    field n: Number "N" required
    toggle more "More"
    field extra: Number? "X" when more
    field note: Text "Note" when more
`;
  const { files } = clean(program);
  assert.match(files.get('Main.tsx')!, /more \? toNumber\(f\.extra\) : null/);
  checks.set('hidden', files);
});

test('a field that fills a `whole` input takes no fractions, whether or not it says so', () => {
  const { files } = clean(`${HEAD}\napi POST /x\n  allow signedIn\n  input n: Number whole\n  return n\n\nscreen Main\n  form "F" -> POST /x\n    field n: Number "N"\n`);
  assert.match(files.get('Main.tsx')!, /isWhole\(\)/);
});

test('a date past the year 9999 is refused as bad input', async () => {
  const program = `${screen('  text "x"')}
table stays: Stay

type Stay
  id: Id
  ends: Date
  at: DateTime?

api POST /stays
  allow signedIn
  input years: Number
  input days: Number = 0
  add stay: Stay = {ends: today + (years * 1y) + (days * 1d), at: now + (years * 1y)}
  return stay
`;
  await run('far', program, async (call) => {
    for (const years of [9000, 100000, 300000, -3000]) {
      const reply = await call('POST', '/stays', { years }, 'member');
      assert.equal(reply.status, 400, `${years}: ${JSON.stringify(reply.body)}`);
    }
    assert.equal((await call('POST', '/stays', { years: 1, days: 1e9 }, 'member')).status, 400);
    assert.equal((await call('POST', '/stays', { years: 7000 }, 'member')).status, 200);
  });
});

test('a form that is kept type-checks, whatever it reads', () => {
  const head = `${HEAD}
api GET /found
  allow signedIn
  input q: Number?
  return items

api GET /found/{id}
  allow signedIn
  load item: Item = id
  return item

api GET /sec
  allow admin
  return items

api POST /x
  allow signedIn
  input t: Text?
  input v: Text?
  input id: Id?
  input p: Id?
  input w: Id?
  input n: Number?

screen Main
`;
  const forms = {
    when: '  data a: [Item] = GET /found?q={week}\n  state week: Number = 0\n  form "F" -> POST /x when count(a) > 0\n    field t: Text "T"\n    text count(a)\n',
    hidden: '  data h: [Item] = GET /sec when user.role == admin\n  data a: [Item] = GET /found?q={week}\n  state week: Number = 0\n  form "F" -> POST /x\n    field t: Text "T" = first(a).name ?? ""\n    list x in h\n      text x.name\n    text "{count(h)} {count(a)}"\n',
    picked: '  state c: Id\n  data a: [Item] = GET /found?q={week}\n  data one: Item = GET /found/{c}\n  state week: Number = 0\n  pick c "C" from x in a: x.name\n  section "S"\n    form "F" -> POST /x {v: t, id: one.id, p: c}\n      field t: Text "T" = one.name\n      text one.n\n      row\n        stat "N" count(a)\n      button "go" -> POST /x {n: one.n}\n  text one.name\n',
    chained: '  data a: [Item] = GET /found?q={week}\n  data one: Item = GET /found/{first(a).id} when first(a) != none\n  state week: Number = 0\n  form "F" -> POST /x {t: t}\n    field t: Text "T" = "{one.name} {first(a).name}"\n    text one.n\n  form "G" -> POST /x\n    field w: Id "W" from x in a where x.n > week: x.name\n    field n: Number "N" = count(a) min 0 max count(a)\n',
  };
  for (const [name, body] of Object.entries(forms)) checks.set(`kept-${name}`, clean(head + body).files);
});

test('the clients and servers of these programs type-check', () => {
  typecheck(checks);
  const shared = sharedRuntime(scratch);
  for (const [name, server] of servers) writeServer(join(scratch, 'tsc', name), shared, server);
  typecheckServers(join(scratch, 'tsc'), [...servers.keys()]);
});
