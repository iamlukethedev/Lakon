// What the first practice round with a small model showed up.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { checks, clean, found, one, scratch, serving } from './behaviour-support.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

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
  n: Number?
  m: Money?
  due: Date?
  name: Text

table items: Item

`;

const MAIN = `screen Main
  text "hi"
`;

test('arithmetic with `none` gives `none`, as do `round`, `floor`, `ceil` and `-`', async () => {
  const program = `${BASE}api POST /items
  allow anyone
  input n: Number?
  input m: Money?
  input due: Date?
  add item: Item = {n: n, m: m, due: due, name: "i"}
  return {sum: n + 1, both: n * n, over: 10 / n, minus: -n, r: round(n / 3, 1), f: floor(n / 2), c: ceil(n / 2), money: m * 2 + m, later: due + 1d, many: today + (n * 1d), or: (n + 1) ?? 0}

api GET /floor
  allow anyone
  return [floor(0.7 * 10), ceil(1.1 * 100), floor(-1.5), ceil(-1.5), floor(2), ceil(2.01)]

${MAIN}`;
  await serving('optional-math', program, async (call) => {
    assert.deepEqual((await call('POST', '/items', { n: 3, m: 1.25, due: '2026-01-31' }, 'member')).body, {
      sum: 4, both: 9, over: 10 / 3, minus: -3, r: 1, f: 1, c: 2, money: 3.75, later: '2026-02-01', many: '2026-05-04', or: 4,
    });
    const none = (await call('POST', '/items', {}, 'member')).body;
    assert.deepEqual(none, { sum: null, both: null, over: null, minus: null, r: null, f: null, c: null, money: null, later: null, many: null, or: 0 });
    assert.deepEqual((await call('GET', '/floor', undefined, 'member')).body, [7, 110, -2, -1, 2, 3]);
  });
});

test('ordering, and filling a `T`, still need a check', () => {
  const api = (line: string) => `${BASE}api POST /x/{id}
  allow anyone
  load x: Item = id
${line}
  return x

${MAIN}`;
  one(api('  require x.n + 1 > 0 else "no" #!'), 'maybe-none', /x\.n/);
  one(api('  add item: Item = {name: "a", n: x.n}\n  add made: Total = {of: item.n + 1} #!').replace('table items', 'type Total\n  id: Id\n  of: Number\ntable totals: Total\n\ntable items'), 'maybe-none', /`item\.n` can be `none`/);
  one(api('  run keep(x.n * 2) #!').replace('api POST', 'flow keep(n: Number)\n  add item: Item = {n: n, name: "k"}\n\napi POST'), 'maybe-none', /`x\.n` can be `none`/);
  clean(api('  require x.n == none or x.n + 1 > 0 else "no"'));
  clean(api('  require ((x.n + 1) ?? 0) > 0 else "no"'));
});

test('an object with `if ... else none`, in an object, a `return` or a `let`', async () => {
  const program = `${BASE}api POST /items
  allow anyone
  input n: Number?
  let pair = {a: n, b: "x"} if n != none else none
  add item: Item = {n: n, name: "i"}
  return {pair: pair, inner: {v: n + 1, deep: {w: n} if n > 1 else none} if n != none else none}

api GET /first
  allow anyone
  let item = first(items)
  return {name: item.name} if item != none else none

api GET /all
  allow anyone
  return i in items: {id: i.id, more: {n: i.n} if i.n != none else none}

${MAIN}`;
  await serving('object-if', program, async (call) => {
    assert.equal((await call('GET', '/first', undefined, 'member')).body, null);
    assert.deepEqual((await call('POST', '/items', { n: 2 }, 'member')).body, { pair: { a: 2, b: 'x' }, inner: { v: 3, deep: { w: 2 } } });
    assert.deepEqual((await call('POST', '/items', {}, 'member')).body, { pair: null, inner: null });
    assert.deepEqual((await call('GET', '/first', undefined, 'member')).body, { name: 'i' });
  });
});

test('style words may follow the action', () => {
  const screen = (line: string) => `${BASE}screen Main
  state on: Bool = true
  ${line}

api DELETE /y
  allow anyone
  return 1
`;
  for (const line of [
    'button "X" -> DELETE /y then refresh danger when on',
    'button "X" -> set on = false danger',
    'button "X" -> DELETE /y danger if on else muted',
    'button "X" when on -> DELETE /y danger',
    'button "X" -> toast "a" danger when on',
  ]) {
    const result = found(screen(line));
    // `muted` is no style of a button, but after `else` it says "none".
    assert.deepEqual(result, [], line);
  }
  one(screen('button "X" -> DELETE /y refresh #!'), 'syntax', /Unexpected `refresh`/);
});

test('a list asked for by `count(x.field in list)` and the like gets the line to write', () => {
  const program = (line: string) => `${BASE}api GET /x
  allow anyone
  ${line} #!
  return 1

${MAIN}`;
  for (const [line, right] of [
    ['let who = count(e.name in items)', 'count(e in items: e.name)'],
    ['let who = first(e.name in items)', 'first(e in items: e.name)'],
    ['let who = sum(e.n in items)', 'sum(e in items: e.n)'],
    ['let who = avg(e.n in items)', 'avg(e in items: e.n)'],
  ]) {
    one(program(line!), 'syntax', new RegExp(right!.replace(/[().]/g, '\\$&')));
  }
});

/** Words of Lakon as the names of a field, an input, a query value, a form field and object keys. */
const WORDS = ['from', 'to', 'sort', 'when', 'in', 'list', 'first', 'count', 'then', 'for', 'where', 'desc', 'as', 'contains', 'data', 'state', 'type', 'table', 'input', 'add', 'set', 'remove', 'load', 'return', 'text', 'title', 'empty', 'sum', 'round', 'days', 'unique', 'date', 'time', 'pick', 'form', 'screen', 'api', 'field', 'any', 'max', 'min'];

test('words of Lakon work as names of fields, inputs, query values and keys', () => {
  const failed: string[] = [];
  const clients = new Map<string, Map<string, string>>();
  const folder = join(scratch, 'words');
  mkdirSync(folder, { recursive: true });
  const shared = sharedRuntime(folder);
  for (const w of WORDS) {
    const program = `app "A"
  home Main

type Row
  id: Id
  ${w}: Text

table rows: Row

api GET /rows
  allow anyone
  input ${w}: Text?
  return r in rows where ${w} == none or r.${w} == ${w} sort r.${w}

api POST /rows
  allow anyone
  input ${w}: Text
  add row: Row = {${w}: ${w}}
  set row.${w} = ${w}
  return {${w}: ${w}, other: row.${w}}

screen Main
  state q: Text = ""
  data rows: [Row] = GET /rows?${w}={q}
  list r in rows sort r.${w}
    text r.${w}
    text "{r.${w}}"
    button "B" -> POST /rows {${w}: r.${w}}
  form "Add" -> POST /rows
    field ${w}: Text "N" required
    text "typed {${w}}"
`;
    const result = found(program);
    if (result.length) failed.push(`${w}: ${result[0]}`);
    else {
      const built = clean(program);
      clients.set(`word_${w}`, built.files);
      writeServer(join(folder, `word_${w}`), shared, built.server);
    }
  }
  assert.deepEqual(failed, []);
  typecheckServers(folder, [...clients.keys()]);
  typecheck(clients);
});

test('the clients above type-check', () => typecheck(checks));

test('a `T?` that fills a `T` from a screen is one error', () => {
  const screen = (line: string) => `${BASE}api POST /x
  allow anyone
  input n: Number
  return n

api GET /x/{n}
  allow anyone
  return n

screen Main
  data found: [Item] = GET /items
  state count: Number = 0
  let o = first(found)
  ${line} #!

screen Detail(n: Number)
  text n

api GET /items
  allow anyone
  return items
`;
  one(screen('button "a" when o != none -> POST /x {n: o.n + 1}'), 'api-mismatch', /n/);
  one(screen('button "a" when o != none -> go Detail(o.n + 1)'), 'maybe-none', /`o\.n` can be `none`/);
  one(screen('button "a" when o != none -> set count = o.n + 1'), 'maybe-none', /`o\.n` can be `none`/);
  one(screen('button "a" when o != none -> GET /x/{o.n + 1}'), 'maybe-none', /`o\.n` can be `none`/);
});
