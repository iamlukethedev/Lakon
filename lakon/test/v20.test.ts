// 0.6.2: faults found by what models wrote.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { compile } from '../src/compile.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const HEAD = `app "A"
  home S

type P
  id: Id
  name: Text
  day: Date
  n: Number

type Line
  sku: Text
  quantity: Number

type Board
  rows: [P]
  total: Number

table ps: P

api GET /board
  allow anyone
  input week: Date?
  return {rows: ps, total: count(ps)} as Board

api POST /a
  allow anyone
  input lines: [Line]
  input note: Text?

api POST /b
  allow anyone
  input lines: [Line]

api POST /c
  allow anyone
  input ids: [Id]

screen S
`;
const build = (screen: string) => compile([{ file: 'a.lakon', text: HEAD + screen }]);
const said = (screen: string) => build(screen).diagnostics.map((d) => d.message);
const made = (screen: string) => {
  const built = build(screen);
  assert.deepEqual(built.diagnostics.map((d) => d.message), []);
  typecheck(new Map([['v20', built.files]]));
  return built.files.get('S.tsx')!;
};

const BOARDS = `  state period: all | week = all
  data a = GET /board when period == all
  data b = GET /board?week={today} when period == week
  select period "Period"
`;

test('a `let` asks only for what the branch it takes reads', () => {
  const code = made(`${BOARDS}  let c = b if period == week else a
  let d = b ?? a
  let e = b.total if period == week else a.total
  list p in c.rows
    text p.name
  list p in d.rows
    text p.name
  text "{e}"
`);
  assert.doesNotMatch(code, /a === undefined \|\| b === undefined|b === undefined \|\| a === undefined/);
  assert.doesNotMatch(code, /a !== undefined && b !== undefined|b !== undefined && a !== undefined/);
});

test('so does a view, a section title, a stat and the start of a field', () => {
  const code = made(`${BOARDS}  text "{b.total if period == week else a.total}"
  text "{b.total ?? a.total}"
  section "Of {b.total ?? a.total}"
    stat "N" (b.total if period == week else a.total)
  let d = b ?? a
  list p in d.rows
    text p.name
  form "Send" -> POST /b {lines: [{sku: "x", quantity: n}]}
    field n: Number "N" = b.total if period == week else a.total
`);
  assert.doesNotMatch(code, /a !== undefined && b !== undefined|b !== undefined && a !== undefined/);
  assert.doesNotMatch(code, /aQuery\.data === undefined \|\| bQuery\.data === undefined/);
});

const ROWS = `  form "Receive" -> POST /a {lines: lines, note: note}
    field note: Text "Note"
    rows lines "Line" min 1 max 5
      field sku: Text "Sku" required
      field quantity: Number "Quantity" required
    button "Transfer" -> POST /b {lines: lines}
`;

test('rows are read by a button of their form, checked like any other body', () => {
  made(ROWS);
  assert.match(said(ROWS.replace('POST /b {lines: lines}', 'POST /c {ids: lines}')).join(' '), /ids/);
  // Outside the form there is still nothing of that name.
  assert.match(said(`${ROWS}  button "No" -> POST /b {lines: lines}\n`).join(' '), /There is nothing called `lines`/);
});

test('a `let` made from params and state can be read in a path', () => {
  const code = made(`  state period: all | week = all
  let week = today if period == week else none
  let again = week
  data board = GET /board?week={again}
  select period "Period"
  text "{board.total} since {week ?? today}"
`);
  assert.match(code, /const again = /);
});

test('a `let` made from data below is refused in a path for that reason', () => {
  const messages = said(`  let day = max(p in a.rows: p.day)
  data b = GET /board?week={day}
  data a = GET /board
  text "{b.total}"
`);
  assert.match(messages.join(' | '), /^[^|]*`day` reads `data a`[^|]*$/);
});

test('`when` and `disabled if` are read after the action as before it', () => {
  const one = (button: string) => {
    const built = build(`  state picked: [Id] = []\n  ${button}\n`);
    assert.deepEqual(built.diagnostics.map((d) => d.message), [], button);
    return built.files.get('S.tsx')!.replace(/\(([^()]*)\)/g, '$1');
  };
  const post = 'POST /c {ids: picked} then set picked = []';
  assert.equal(one(`button "X" -> ${post} when count(picked) > 0`), one(`button "X" when count(picked) > 0 -> ${post}`));
  assert.equal(one(`button "X" -> ${post} disabled if count(picked) == 0`), one(`button "X" disabled if count(picked) == 0 -> ${post}`));
  assert.equal(
    one(`button "X" when count(picked) > 1 or count(picked) == 0 -> ${post} when today > today - 1d`),
    one(`button "X" when (count(picked) > 1 or count(picked) == 0) and today > today - 1d -> ${post}`),
  );
});

test('a `where` that leaves out `none` leaves items that are there', () => {
  const built = compile([
    {
      file: 'a.lakon',
      text: `${HEAD}  text "x"

api POST /d
  allow anyone
  input ids: [Id]
  let picked = x in ids: first(p in ps where p.id == x)
  let found = p in picked where p != none
  let late = first(p in found where p.day < today)
  require late == none else "Late: {late.name}"
  return {names: (p in found: p.name), days: (p in picked where p != none and p.n > 0: p.day)}
`,
    },
  ]);
  assert.deepEqual(built.diagnostics.map((d) => d.message), []);
  const temp = mkdtempSync(join(tmpdir(), 'lakon-v20-'));
  try {
    writeServer(join(temp, 'a'), sharedRuntime(temp), built.server);
    typecheckServers(temp, ['a']);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('the rules of a field may stand before its label', () => {
  const rows = (quantity: string) => made(ROWS.replace('field quantity: Number "Quantity" required', quantity));
  assert.equal(rows('field quantity: Number whole required "Quantity"'), rows('field quantity: Number "Quantity" whole required'));
  assert.equal(rows('field quantity: Number min 1 "Quantity"'), rows('field quantity: Number "Quantity" min 1'));
});

test('the rulebook way to refuse a choice for one role only works, and the way shown to leave out items compiles', async () => {
  const built = compile([
    {
      file: 'a.lakon',
      text: `app "A"
  home S
  users people: Person

type Person
  id: Id
  name: Text
  email: Email
  role: desk | visitor

type Item
  id: Id
  name: Text
  status: held | returned

table people: Person
table items: Item

api GET /items
  allow desk, visitor
  input status: Text?
  require user.role != desk or status == none or status in ["held", "returned"] else 400 "Unknown status"
  return i in items where user.role != desk or status == none or (i.status as word) == status

api POST /d
  allow desk
  input ids: [Id]
  let picked = x in ids: first(i in items where i.id == x)
  let names = p in picked where p != none and p.name != "": p.name
  return {names: names}

screen S
  state status: held | returned? = none
  data found = GET /items?status={status as word}
  select status "Status"
  list i in found
    text i.name
`,
    },
  ]);
  assert.deepEqual(built.diagnostics.map((d) => d.message), []);
  const temp = mkdtempSync(join(tmpdir(), 'lakon-v20-'));
  try {
    const folder = join(temp, 'a');
    writeServer(folder, sharedRuntime(temp), built.server);
    const { config } = await import(join(folder, 'main.ts'));
    const runtime = await import(join(folder, 'runtime/index.ts'));
    const app = runtime.createApp({ ...config, db: join(folder, 'test.db'), auth: { dev: true }, devHeaders: true, pollMs: 0, log: () => {} });
    const { url } = await app.listen(0);
    const status = async (role: string, query: string) => (await fetch(`${url}/_api/items${query}`, { headers: { 'x-user': role, 'x-role': role } })).status;
    try {
      assert.deepEqual(
        [await status('visitor', '?status=nonsense'), await status('desk', '?status=nonsense'), await status('desk', '?status=held'), await status('desk', '')],
        [200, 400, 200, 200],
      );
    } finally {
      await app.close();
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('a page makes the `let` its request reads before the request', async () => {
  const built = compile([
    {
      file: 'a.lakon',
      text: `site "S"

type P
  id: Id
  name: Text

type Board
  rows: [P]
  total: Number

table ps: P

api GET /board
  allow anyone
  input week: Date?
  return {rows: ps, total: 5 if week != none else 3} as Board

page Home at "/"
  state period: all | week = all
  let w = today if period == week else none
  let again = w
  data b = GET /board?week={again}
  select period "Period"
  text "Total {b.total}"

page Two at "/two"
  state period: all | week = all
  data a = GET /board when period == all
  data b = GET /board?week={today} when period == week
  let c = b if period == week else a
  let d = b ?? a
  select period "Period"
  text "C {c.total}" when c != none
  text "D {d.total}" when d != none
  text "E {b.total ?? a.total}"
`,
    },
  ]);
  assert.deepEqual(built.diagnostics.map((d) => d.message), []);
  const temp = mkdtempSync(join(tmpdir(), 'lakon-v20-'));
  try {
    const folder = join(temp, 'a');
    writeServer(folder, sharedRuntime(temp), built.server);
    typecheckServers(temp, ['a']);
    const { config } = await import(join(folder, 'main.ts'));
    const runtime = await import(join(folder, 'runtime/index.ts'));
    const app = runtime.createApp({ ...config, db: join(folder, 'test.db'), auth: { dev: true }, pollMs: 0, log: () => {} });
    const { url } = await app.listen(0);
    const page = async (path: string) => (await (await fetch(url + path)).text()).replace(/<[^>]*>/g, ' ');
    try {
      assert.match(await page('/'), /Total 3/);
      assert.match(await page('/?period=week'), /Total 5/);
      assert.match(await page('/two'), /C 3\s+D 3\s+E 3/);
      assert.match(await page('/two?period=week'), /C 5\s+D 5\s+E 5/);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('a `select` from a list written out type-checks', () => {
  made('  state k: Text? = none\n  select k "K" from ["a", "b"]\n  text "{k}"\n');
});

test('a fallback can filter a list waiting for another pick, including before a request', () => {
  made(`  data board = GET /board
  state groupId: Id
  state rowId: Id
  let rows = p in board.rows where p.id == groupId
  let chosen = first(p in rows where p.id == rowId) ?? first(rows)
  data details = GET /board?week={chosen.day} when chosen != none
  pick groupId "Group" from p in board.rows: p.name
  pick rowId "Row" from p in rows: p.name
  text "{details.total}" when chosen != none
`);
});

test('a picker hidden by a screen condition does not hold its form for an unrequested default', () => {
  const screen = `  state editing: Bool = false
  data board = GET /board when editing
  let selected = first(p in board.rows where p.n == 1)
  form "Save" -> POST /a {lines: [], note: note}
    field note: Text "Note"
    field item: Id? "Item" from p in board.rows: p.name = selected.id when editing
`;
  const code = made(screen);
  assert.match(code, /!\(editing\) \|\| selected !== undefined/);
  assert.doesNotMatch(code, /selected !== undefined && \(\s*<FormBlock/);
  assert.match(made(screen.replace('selected.id when editing', 'selected.id')), /selected !== undefined/);
});
