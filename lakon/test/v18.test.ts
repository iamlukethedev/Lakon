// 0.6.1: `...` in objects and types, `data` without a type, and spellings with one meaning.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { compile } from '../src/compile.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const build = (text: string) => compile([{ file: 'a.lakon', text }]);
const said = (text: string) => build(text).diagnostics.map((d) => d.message);
const clean = (text: string) => {
  const built = build(text);
  assert.deepEqual(built.diagnostics.map((d) => d.message), []);
  return built;
};
/** Both compile, to the same files. */
const same = (one: string, other: string) => {
  const [a, b] = [clean(one), clean(other)];
  assert.deepEqual([...a.files], [...b.files]);
  assert.deepEqual([...a.server], [...b.server]);
};

const ORDERS = `type Order
  id: Id
  ref: Text min 1 max 10
  total: Money min 0
  note: Text?
  day: Date

table orders: Order
`;
const api = (path: string, body: string) => `${ORDERS}
api GET ${path}
  allow anyone
${body}
`;

test('`...item` is the same as its fields written out, and a later field wins', () => {
  same(
    api('/a', '  return o in orders: {...o, total: o.total * 2}'),
    api('/a', '  return o in orders: {id: o.id, ref: o.ref, total: o.total * 2, note: o.note, day: o.day}'),
  );
  same(api('/a/{id}', '  load o: Order = id\n  return {total: 0, ...o}'), api('/a/{id}', '  load o: Order = id\n  return {total: o.total, id: o.id, ref: o.ref, note: o.note, day: o.day}'));
});

test('several `...` in one object, and one of an item that may be none needs the check', () => {
  const two = `type Extra
  id: Id
  late: Bool

table extras: Extra
`;
  clean(api('/a/{id}', '  load o: Order = id\n  let e = first(x in extras)\n  require e else 404\n  return {...o, ...e}') + two);
  const messages = said(api('/a', '  let o = first(x in orders)\n  return {...o, total: 1}'));
  assert.equal(messages.length, 1);
  assert.match(messages[0]!, /`o` can be `none`/);
});

test('`...` into `as Type` leaves out what the type has no field for, and still reports what is written', () => {
  const view = `type Small
  id: Id
  total: Money
  late: Bool
`;
  const built = clean(api('/a', '  return o in orders: {...o, late: o.day < today} as Small') + view);
  assert.match(built.server.get('apis.ts')!, /pick\(row, \['id', 'total', 'late'\]\)/);
  clean(api('/a', '  return o in orders: {...o, late: o.day < today} as [Small]') + view);
  assert.match(said(api('/a', '  return o in orders: {...o, late: o.day < today, extra: 1} as Small') + view)[0]!, /`Small` has no field `extra`/);
});

test('`...` in `add` leaves the `id` out, which `add` makes', () => {
  const built = clean(api('/a/{id}', '  load o: Order = id\n  add made: Order = {...o, ref: "copy"}\n  return made').replace('api GET', 'api POST'));
  assert.match(built.server.get('apis.ts')!, /ctx\.add\(tables\.orders, \{ ref: 'copy', total: o\.total, note: o\.note, day: o\.day \}\)/);
});

test('`user` is not spread, and nor is a list or what has no name', () => {
  const app = `app "A"
  users people: Person
  home Home

type Person
  id: Id
  email: Email
  role: boss | worker

table people: Person

screen Home
  text "Hi"
`;
  assert.match(said(`${app}\napi GET /me\n  allow signedIn\n  return {...user}\n`)[0]!, /`user` is not a value by itself/);
  assert.match(said(api('/a', '  return {...orders}'))[0]!, /fields of an item, not of \[Order\]/);
  assert.match(said(api('/a/{id}', '  load o: Order = id\n  return {...(o if o.total > 0 else o)}'))[0]!, /by its name/);
});

test('`...Type` takes the fields and their limits, a later field replaces one, and it can fill a table', () => {
  const spread = `type Base
  id: Id
  ref: Text min 1 max 10
  total: Money min 0

type Big
  ...Base
  total: Money min 5
  note: Text?

table bigs: Big

api POST /bigs
  allow anyone
  input ref: Text
  input total: Money
  add b: Big = {ref: ref, total: total}
  return b
`;
  const written = spread.replace('  ...Base\n  total: Money min 5', '  id: Id\n  ref: Text min 1 max 10\n  total: Money min 5');
  // The written one is a line longer, which only the places named in errors tell.
  const [one, other] = [spread, written].map((text) => [...clean(text).server].map(([file, content]) => [file, content.replace(/a\.lakon:\d+/g, '')]));
  assert.deepEqual(one, other);
});

test('a type cannot take its fields from itself', () => {
  assert.match(said('type A\n  ...B\n\ntype B\n  ...A\n')[0]!, /`type A` takes its fields from itself: A -> B -> A/);
  assert.match(said('type A\n  ...Missing\n')[0]!, /There is no type `Missing`/);
  assert.match(said('type A\n  ...Text\n')[0]!, /`Text` has none/);
});

const listing = (data: string) => `app "A"
  home Home

${ORDERS}
api GET /orders
  allow anyone
  return orders

api GET /late
  allow anyone
  return o in orders: {...o, late: o.day < today}

screen Home
  state on: Bool = false
  toggle on "On"
  ${data}
  list o in orders
    text o.ref
`;

test('`data` without a type is what the api replies: it compiles as the written type does', () => {
  same(listing('data orders = GET /orders'), listing('data orders: [Order] = GET /orders'));
  same(listing('data orders = GET /orders when on'), listing('data orders: [Order] = GET /orders when on'));
  const built = clean(listing('data orders = GET /late').replace('text o.ref', 'text "{o.ref} {o.late}"'));
  assert.match(built.files.get('Home.tsx')!, /keyExtractor=\{\(o\) => String\(o\.id\)\}/);
  typecheck(new Map([['late', built.files]]));
});

test('`data` without a type needs an api of the project that replies', () => {
  const missing = said(listing('data orders = GET /nothing'));
  assert.equal(missing.length, 1);
  assert.match(missing[0]!, /write its type: `data orders: Type = GET \.\.\.`/);
  clean(listing('data orders: [Order] = GET /orders'));
});

const texts = (expression: string) => api('/t', `  return o in orders: {value: ${expression}}`);

test('text comparisons in call form use the same operands and rules', () => {
  for (const op of ['startsWith', 'endsWith', 'contains']) {
    same(texts(`${op}(lower(o.ref), "A")`), texts(`lower(o.ref) ${op} "A"`));
    assert.match(said(texts(`${op}(o.ref, 1)`))[0]!, /works on text/);
    for (const args of ['', 'o.ref', 'o.ref, "a", "b"']) {
      assert.ok(said(texts(`${op}(${args})`))[0]!.includes(`${op}(text, part)`));
    }
  }
});

test('a method that says what Lakon says is read as that', () => {
  for (const [method, own] of [
    ['o.ref.startsWith("a")', 'o.ref startsWith "a"'],
    ['o.ref.endsWith("a")', 'o.ref endsWith "a"'],
    ['o.ref.includes("a")', 'o.ref contains "a"'],
    ['["a", "b"].includes(o.ref)', 'o.ref in ["a", "b"]'],
    ['o.ref.length', 'length(o.ref)'],
    ['o.ref.length()', 'length(o.ref)'],
    ['o.ref.toLowerCase()', 'lower(o.ref)'],
    ['o.ref.toUpperCase()', 'upper(o.ref)'],
    ['o.note.toLowerCase()', 'lower(o.note)'],
    ['o.ref.toLowerCase().startsWith("a")', 'lower(o.ref) startsWith "a"'],
    ['o.ref.length > 2 and not o.ref.includes("b")', 'length(o.ref) > 2 and not (o.ref contains "b")'],
  ] as const) same(texts(method), texts(own));
  same(api('/n', '  return {n: orders.length}'), api('/n', '  return {n: count(orders)}'));
});

test('`.trim()` trims, and other methods are still said', () => {
  assert.match(clean(texts('o.ref.trim()')).server.get('apis.ts')!, /value: o\.ref\.trim\(\)/);
  assert.match(clean(texts('o.note.trim()')).server.get('apis.ts')!, /lift\(o\.note, \(text\) => text\.trim\(\)\)/);
  assert.match(said(texts('o.ref.padStart(2)'))[0]!, /no methods/i);
  assert.match(said(texts('o.ref.startsWith()'))[0]!, /startsWith/);
});

test('`rows as [T]` is `rows as T`, and one item is not a list', () => {
  const small = '\ntype Small\n  id: Id\n  ref: Text\n';
  same(api('/a', '  return orders as [Small]') + small, api('/a', '  return orders as Small') + small);
  same(api('/a', '  return o in orders: o as [Small]') + small, api('/a', '  return o in orders: o as Small') + small);
  assert.match(said(api('/a/{id}', '  load o: Order = id\n  return o as [Small]') + small)[0]!, /one item: write `as Small`/);
});

test('`as iso` on a choice is `as word`', () => {
  const shown = (format: string) => `type Order
  id: Id
  status: open | done

table orders: Order

api GET /orders
  allow anyone
  return orders

screen Home
  data orders = GET /orders
  list o in orders
    text "{o.status as ${format}}"
`;
  const app = 'app "A"\n  home Home\n';
  same(app + shown('iso'), app + shown('word'));
});

test('a filtered list in brackets is the list filtered', () => {
  const rows = (source: string) => `app "A"
  home Home

type Line
  id: Id
  name: Text
  out: Number

table lines: Line

type Back
  lineId: Id
  returned: Number

api GET /lines
  allow anyone
  return lines

api POST /back
  allow anyone
  input back: [Back]
  return count(back)

screen Home
  data all = GET /lines
  form "Save" -> POST /back
    rows back from ll in ${source}: "{ll.name}"
      field lineId: Id = ll.id
      field returned: Number "Returned" required
`;
  same(rows('(all where ll.out > 0)'), rows('all where ll.out > 0'));
});

const guests = (body: string, rule = ' required') => `app "A"
  home Home

api POST /book
  allow anyone
  input guests: [Text] max 4
  return count(guests)

screen Home
  form "Book" -> POST /book${body}
    rows guests "Guest" max 4
      field name: Text "Name"${rule}
`;

test('`rows` of one field fill a list of values', () => {
  for (const body of ['', ' {guests: guests}']) {
    const built = clean(guests(body));
    assert.match(built.files.get('Home.tsx')!, /\.map\(\(row\$?\) => row\$?\.name\)/);
    typecheck(new Map([[`rows${body.length}`, built.files]]));
  }
  assert.match(said(guests('', ''))[0]!, /Add `required` to `field name`/);
});

const roles = (screens: string, allow = 'keeper') => `app "A"
  users people: Person
  tabs Home, Mine

type Person
  id: Id
  email: Email
  role: keeper | member

table people: Person

api GET /member
  allow signedIn
  load p: Person = user.id
  return p

api GET /people
  allow ${allow}
  return people

${screens}`;

test('a role word is the role beside a `data` of the same name', () => {
  const built = clean(
    roles(
      `screen Home
  data all = GET /people when user.role == keeper or user.role == member
  data member = GET /member
  text member.email
  text "{count(all ?? [])}" when user.role == member

screen Mine
  data member = GET /member
  text member.email
`,
      'keeper, member',
    ),
  );
  typecheck(new Map([['roles', built.files]]));
});

test('a role that would see no tab is said after what is wrong with the screens, never with advice to open an api', () => {
  const blank = said(roles('screen Home\n  data all = GET /people\n  text "{count(all)}"\n\nscreen Mine\n  data all = GET /people\n  text "{count(all)}"\n'));
  assert.equal(blank.length, 1);
  assert.match(blank[0]!, /would see no tab/);
  assert.doesNotMatch(blank[0]!, /Allow/);
  const screens = said(roles('screen Home\n  data all = GET /people\n  data member = GET /member\n  text "{count(all)} {member.email}"\n\nscreen Mine\n  data all = GET /people\n  text "{count(all)}"\n'));
  // A tab the role cannot read in full is hidden from it, which here is every tab.
  assert.equal(screens.length, 1);
  assert.match(screens[0]!, /would see no tab/);
});

test('a page draws `data` without a type, also under `when`, and what `...` adds', () => {
  const built = clean(`site "S"

${ORDERS}
api GET /a
  allow anyone
  return o in orders: {...o, late: o.day < today, total: o.total * 2}

api GET /one
  allow anyone
  input ref: Text
  let found = first(o in orders where o.ref == ref)
  require found != none else 404
  return {...found, again: ref.trim()}

page Home at "/"
  state pick: Text = ""
  data all = GET /a
  data one = GET /one?ref={pick} when pick != ""
  list o in all
    row
      text "{o.ref.toUpperCase()} {o.total as money} {o.note}"
      badge "late" danger when o.late
  search pick "Ref"
  text one.again when one != none
  text "{one.total} {count(all)}"
`);
  const temp = mkdtempSync(join(tmpdir(), 'lakon-v18-'));
  try {
    writeServer(join(temp, 'page'), sharedRuntime(temp), built.server);
    typecheckServers(temp, ['page']);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('an item with a field of its own, sent as one field of a body', () => {
  const built = clean(`app "A"
  home S

type Line
  note: Text

api POST /a
  allow anyone
  input line: Line

api GET /rows
  allow anyone
  return [{id: "1", note: "n" if now > now else none}]

screen S
  data rows = GET /rows
  list o in rows
    button "Send" -> POST /a {line: {...o, note: o.note}} when o.note != none
`);
  typecheck(new Map([['body', built.files]]));
});
