// What the second trial and its reading found the language refused: items found by looking, bulk
// changes, lists written out, fields of what may not be there, and items compared by who they are.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { compile } from '../src/compile.ts';
import { render } from '../src/diagnostics.ts';
import { checks, clean, one, serving, source } from './behaviour-support.ts';
import { root, typecheck } from './support.ts';

const BASE = `app "A"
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
  price: Money
  state: open | done
  note: Text?
  seen: Bool

table items: Item

api POST /items
  allow anyone
  input name: Text
  input price: Money
  add item: Item = {name: name, price: price, state: open, seen: false}
  return item

api GET /items
  allow anyone
  return i in items sort i.name

screen Main
  title "Main"
  data all: [Item] = GET /items
`;

const make = async (call: Parameters<Parameters<typeof serving>[2]>[0], ...names: string[]) => {
  const made = [];
  for (const [i, name] of names.entries()) made.push((await call('POST', '/items', { name, price: i + 1 })).body);
  return made;
};

test('the four answers the trial rejected compile unedited', () => {
  const trial = join(root, 'trials/v02');
  const read = (file: string, path: string) => ({ file, text: readFileSync(join(trial, path), 'utf8') });
  for (const model of ['haiku', 'sonnet']) {
    for (const brief of ['F3', 'F6']) {
      const sources = [read('app.lakon', 'harness/given/lakon/app.lakon'), read('feature.lakon', `answers/${model}/lakon/${brief}/feature.lakon`)];
      const result = compile(sources);
      assert.deepEqual(result.diagnostics.map((d) => render(d, sources.find((s) => s.file === d.file)!.text)), [], `${model} ${brief}`);
      checks.set(`t${model}${brief}`, result.files);
    }
  }
});

test('1: an item found with `first` is changed and removed once it is known to be there', async () => {
  const api = `api POST /take
  allow anyone
  input name: Text
  let found = first(i in items where i.name == name)
  require found != none else "No such item"
  set found.state = done
  return found

api POST /drop
  allow anyone
  input name: Text
  let all = i in items where i.name == name
  let found = first(all)
  set found.seen = true when found != none
  remove found when found != none

api POST /both
  allow anyone
  input name: Text
  let found = first(i in items where i.name == name) if name != "" else none
  require found != none else "No"
  run tidy(found)

flow tidy(item: Item)
  let same = first(i in items where i.name == item.name)
  set same.note = "seen" when same != none
  wait 1h
  set same.state = done when same != none
  wait 1h
  remove same when same != none
`;
  await serving('first', BASE + api, async (call, pass) => {
    await make(call, 'a', 'b', 'c');
    assert.equal((await call('POST', '/take', { name: 'a' })).body.state, 'done');
    assert.equal((await call('POST', '/take', { name: 'z' })).status, 409);
    await call('POST', '/drop', { name: 'b' });
    await call('POST', '/drop', { name: 'b' });
    assert.deepEqual((await call('GET', '/items')).body.map((i: any) => i.name), ['a', 'c']);
    await call('POST', '/both', { name: 'c' });
    await pass(1);
    assert.equal((await call('GET', '/items')).body[1].note, 'seen');
    await pass(3_600_001);
    assert.equal((await call('GET', '/items')).body[1].state, 'done');
    // Removed by someone else in between: the flow ends, and nothing comes back.
    await call('POST', '/drop', { name: 'c' });
    await pass(3_600_001);
    assert.equal((await call('GET', '/items')).body.length, 1);
  });
  one(`${BASE}api POST /x\n  allow anyone\n  let found = first(items)\n  set found.seen = true #!\n`, 'maybe-none', /found != none/);
});

test('2: `remove x in list where` and `for` in an api, all or nothing', async () => {
  const api = `api POST /clear
  allow anyone
  input below: Money
  remove i in items where i.price < below
  return count(items)

api POST /close
  allow anyone
  input limit: Money
  for i in items where i.state == open sort i.name
    set i.state = done
    require i.price <= limit else "{i.name} costs too much"
  return count(i in items where i.state == done)

api POST /copy
  allow anyone
  for i in items where i.note == none
    let label = "{i.name} copy"
    add copy: Item = {name: label, price: i.price, state: i.state, seen: true, note: "copy"}
    load again: Item = copy.id
    set again.price = again.price * 2
    remove copy when i.name == "a"
    run tidy(i) when i.name == "b"

flow tidy(item: Item)
  remove i in items where i.seen and i.name != item.name
`;
  await serving('bulk', BASE + api, async (call, pass) => {
    await make(call, 'a', 'b', 'c');
    assert.equal((await call('POST', '/close', { limit: 2 })).status, 409);
    assert.deepEqual((await call('GET', '/items')).body.map((i: any) => i.state), ['open', 'open', 'open']);
    assert.equal((await call('POST', '/close', { limit: 3 })).body, 3);
    assert.equal((await call('POST', '/clear', { below: 2 })).body, 2);
    await make(call, 'a');
    await call('POST', '/copy', {});
    assert.deepEqual((await call('GET', '/items')).body.map((i: any) => i.name), ['a', 'b', 'b copy', 'c', 'c copy']);
    await pass(1);
    assert.deepEqual((await call('GET', '/items')).body.map((i: any) => i.name), ['a', 'b', 'c']);
  });
  one(`${BASE}api GET /x\n  allow anyone\n  remove i in items #!\n`, 'not-allowed', /GET/);
  one(`${BASE}api POST /x\n  allow anyone\n  for i in items\n    return i #!\n`, 'not-allowed', /after the loop/);
  one(`${BASE}api POST /x\n  allow anyone\n  remove i in [1, 2] #!\n`, 'bad-assign', /table/);
  one(`${BASE}api POST /x\n  allow anyone\n  remove items #!\n`, 'bad-assign', /remove x in items where/);
  one(`${BASE}api POST /x\n  allow anyone\n  remove items where true #!\n`, 'syntax', /remove x in items where/);
});

test('3: lists written out, of values and of objects, and bars named one by one', async () => {
  const api = `api GET /kinds
  allow anyone
  input pick: open | done = open
  let rows = [{label: "Open", state: open, n: count(i in items where i.state == open)}, {label: "Done", state: done, n: 0}]
  return {rows: rows, mine: r in rows where r.state == pick, words: [open, done], sizes: [1, 2.5], total: sum(r in rows: r.n), has: pick in [done], none_: first(r in [1] where r > 1)}
`;
  const screen = `  state pick: open | done = open
  let late = [{label: "Open", value: count(i in all where i.state == open), money: sum(i in all: i.price)}, {label: "Done", value: 2, money: none}]
  let shown = r in late where r.label != "" sort r.value desc
  bars b in late: b.label, b.value
  bars b in shown: b.label, b.money
  bars "Open" count(i in all where i.state == open), "Done" count(i in all where i.state == done), "Worth" sum(i in all: i.price)
  list r in [{state: open}, {state: done}]
    badge r.state
    button "Pick" -> set pick = r.state
  list n in [3, 1, 2] sort n
    text "{n}" when n in [1, 2]
`;
  checks.set('literals', clean(BASE + screen + api).files);
  await serving('literal', BASE + api, async (call) => {
    await make(call, 'a', 'b');
    assert.deepEqual((await call('GET', '/kinds?pick=done')).body, {
      rows: [{ label: 'Open', state: 'open', n: 2 }, { label: 'Done', state: 'done', n: 0 }],
      mine: [{ label: 'Done', state: 'done', n: 0 }],
      words: ['open', 'done'],
      sizes: [1, 2.5],
      total: 2,
      has: true,
      none_: null,
    });
  });
  const bad = (line: string, code: string, says: RegExp) => one(`${BASE}${line} #!\n`, code, says);
  bad('  let x = [{a: 1}, {b: 1}]', 'type-mismatch', /same fields.*\{a: Number\} or \{b: Number\}/);
  bad('  let x = [{a: 1}, {a: "1"}]', 'type-mismatch', /same fields/);
  bad('  let x = [1, "a"]', 'type-mismatch', /holds Number, not Text/);
  bad('  bars "A" "b"', 'type-mismatch', /number/);
  bad('  bars "A"', 'syntax', /names each bar/);
});

test('4: a field of an item that may be missing may be missing; sums and order need the check', async () => {
  const api = `api GET /top
  allow anyone
  let top = first(i in items sort i.price desc)
  return {name: top.name, price: top.price, note: top.note, twice: top.price * 2 if top != none else 0, big: top.price != none and top.price > 1, same: top.name == "b"}
`;
  await serving('optional', BASE + api, async (call) => {
    assert.deepEqual((await call('GET', '/top')).body, { name: null, price: null, note: null, twice: 0, big: false, same: false });
    await make(call, 'a', 'b');
    assert.deepEqual((await call('GET', '/top')).body, { name: 'b', price: 2, note: null, twice: 4, big: true, same: true });
  });
  const screen = `  let top = first(i in all sort i.price desc)
  text top.name
  text top.price
  text top.price * 2 when top != none
  text top.note when top.price != none and top.price > 1
  button "Go" -> set q = "{top.name}"
  state q: Text = ""
`;
  checks.set('optional', clean(BASE + screen).files);
  one(`${BASE}  let top = first(all)\n  text "x" when top.price * 2 > 1 #!\n`, 'maybe-none', /`top\.price` can be `none` because `top` can be. Check it with `top != none`/);
  one(`${BASE}  text "x" when first(all).price * 2 > 1 #!\n`, 'maybe-none', /`let found = first\(all\)`, then use `found\.price` where `found != none`/);
});

test('5: items are equal when their id is', async () => {
  const api = `api GET /firsts
  allow anyone
  let top = first(i in items sort i.price)
  return {same: count(i in items where i == top), other: count(i in items where i != top), among: count(i in items where i in [top]), list: count(i in items where i in (x in items where x.price > 1)), self: top == top}
`;
  await serving('ids', BASE + api, async (call) => {
    assert.deepEqual((await call('GET', '/firsts')).body, { same: 0, other: 0, among: 0, list: 0, self: true });
    await make(call, 'a', 'b');
    assert.deepEqual((await call('GET', '/firsts')).body, { same: 1, other: 1, among: 1, list: 1, self: true });
  });
  const screen = `  let firsts = i in all where i == first(x in all where x.state == i.state)
  list i in firsts
    text i.name when i in all and i != first(all)
`;
  checks.set('ids', clean(BASE + screen).files);
  one(`${BASE}  let x = i in all where i.id == first(all) #!\n`, 'type-mismatch', /Write `first\(all\)\.id`/);
});

test('6: a list of what would do never holds what was refused', () => {
  const result = compile([source(`${BASE}api POST /x\n  allow anyone\n  let n = 1\n  remove n\n  set q.seen = true\n`)]);
  assert.equal(result.diagnostics.length, 2);
  for (const diagnostic of result.diagnostics) assert.ok(!diagnostic.expected?.some((word) => word === 'n' || word === 'q'), JSON.stringify(diagnostic));
});

test('9: phrasings whose meaning is plain are taken as meant', async () => {
  const api = `api GET /plain
  allow anyone
  input q: Text = "-"
  let top = first(i in items order by i.price desc)
  let some = first(items) when q != ""
  load again: Item = top.id when top != none
  return {a: count(i in items where i.name not in [q]), b: count(i in items where i.note is none), c: count(i in items where i.note is not none), d: i in items sort by i.price asc, e: i in items sort i.price desc where i.price > 1, f: max(1, 3, 2), g: min(q, "m"), h: any(i in items where i.name == q), i: exists(i in items where i.price > 99), j: "q=" + q + 1, k: top?.name ?? "nothing", l: top.price ?? 0, m: some.name, n: again.name, o: not top}
`;
  await serving('plain', BASE + api, async (call) => {
    const empty = (await call('GET', '/plain?q=zz')).body;
    assert.deepEqual([empty.k, empty.l, empty.m, empty.n, empty.o], ['nothing', 0, null, null, true]);
    await make(call, 'a', 'b');
    const { d, e, ...rest } = (await call('GET', '/plain?q=a')).body;
    assert.deepEqual([d.map((i: any) => i.name), e.map((i: any) => i.name)], [['a', 'b'], ['b']]);
    assert.deepEqual(rest, { a: 1, b: 2, c: 0, f: 3, g: 'a', h: true, i: false, j: 'q=a1', k: 'b', l: 2, m: 'a', n: 'b', o: false });
  });
  checks.set(
    'plain',
    clean(`${BASE}  state q: Text = ""
  let top = first(all)
  text "Total " + count(all)
  text top?.name ?? "none yet"
  text "there" when top
  text "not there" when not top
  text "x" when top and top.price > 1
  button "Go" -> set q = top.name ?? q
`).files,
  );
});

test('8 and 9: what is still refused shows the line to write, and never one that does something else', () => {
  const api = (line: string, says: RegExp, code = 'syntax') => one(`${BASE}api POST /x\n  allow anyone\n  ${line} #!\n`, code, says);
  api('return round(1.234, 9, 2)', /`round\(x, decimals\)`/);
  api('return sum(items.price)', /`sum\(x in items: x\.price\)`/);
  api('return items[0]', /`first\(items\)`/);
  api('add Item = {name: "a"}', /`add item: Item = \.\.\.`/);
  api('delete item', /`remove item`/, 'foreign-syntax');
  api('fail "no" when 1 > 0', /`require not \(1 > 0\) else "no"`/, 'foreign-syntax');
  api('return i in items where i.seen, i.price > 1', /`and`/);
  api('return count(i in items where i == user)', /`i\.id == user\.id`/, 'type-mismatch');
  api('return first(items).price or 1', /`first\(items\)\.price \?\? 1`/, 'not-bool');
  one(`${BASE}  text "x" when all == [] #!\n`, 'type-mismatch', /`count\(all\) == 0`/);
});

test('every client of these programs type-checks', () => typecheck(checks));
