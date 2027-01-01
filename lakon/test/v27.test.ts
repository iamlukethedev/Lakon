// 0.7.1: rows kept by their `id` however they are built, tabs by what a role may read, `users` as a table's
// declaration, objects built from a list that names no item, labels on a field line, and fixes in `--json`.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compile } from '../src/compile.ts';
import { typecheck } from './support.ts';

const build = (text: string) => compile([{ file: 'a.lakon', text }]);
const said = (text: string) => build(text).diagnostics.map((d) => d.message);
const clean = (text: string) => {
  const result = build(text);
  assert.deepEqual(result.diagnostics.map((d) => `${d.line} ${d.message}`), []);
  return result;
};
/** The source with every `fix` applied, the last edit first. */
const fixed = (text: string) => {
  const rows = text.split('\n');
  const edits = build(text).diagnostics.flatMap((d) => d.fix ?? []);
  assert.ok(edits.length, 'no fix is offered');
  for (const edit of edits.sort((a, b) => b.line - a.line || b.column - a.column)) {
    const row = rows[edit.line - 1]!;
    rows[edit.line - 1] = row.slice(0, edit.column - 1) + edit.replacement + row.slice(edit.column - 1 + edit.length);
  }
  return rows.join('\n');
};

const ITEMS = `type Item
  id: Id
  name: Text

table items: Item

api POST /items/{id}/note
  allow anyone
  input note: Text
  load item: Item = id
  set item.name = note
  return item
`;
const NOTE = `      form "Save" -> POST /items/{r.id}/note
        field note: Text "Note" required`;
const board = (reply: string, list: string, row = NOTE) => `app "R"
  home Board

${ITEMS}
api GET /items
  allow anyone
  return ${reply}

screen Board
  data rows = GET /items
  list r in ${list}
    card
      text "row"
${row}
`;
const keyed = (text: string) => /keyExtractor=.*$/m.exec(clean(text).files.get('Board.tsx')!)![0];
const BY_ID = 'keyExtractor={(r) => String(r.id)}';

test('built items inside an object reply are kept by their `id`', () => {
  for (const built of ['{...i, extra: i.name}', '{id: i.id, name: i.name}']) {
    assert.equal(keyed(board(`{waiting: i in items: ${built}}`, 'rows.waiting')), BY_ID);
    assert.equal(keyed(board(`{days: {waiting: i in items: ${built}}}`, 'rows.days.waiting')), BY_ID);
  }
  // As do items a screen builds itself.
  assert.equal(keyed(board('i in items', 'rows').replace('list r in rows', 'let built = i in rows: {id: i.id, at: i.name}\n  list r in built')), BY_ID);
});

test('rows with a form and no `id` are kept by the item’s own, or refused with what to add', () => {
  assert.equal(keyed(board('i in items: {court: i.id, name: i.name}', 'rows', NOTE.replace('r.id', 'r.court'))), 'keyExtractor={(r) => String(r.court)}');
  const bare = board('i in items: {title: i.name}', 'rows', NOTE.replace('{r.id}', '{r.title}'));
  assert.match(said(bare)[0]!, /Each row of this list holds a `form`.*add `id: i\.id`/);
  clean(fixed(bare));
  // A value is what it is, so it is its own key.
  assert.equal(keyed(board('{names: unique(i in items: i.name)}', 'rows.names', NOTE.replace('{r.id}', '{r}'))), 'keyExtractor={(r) => String(r)}');
  // Rows that only show something stay as they were.
  assert.equal(keyed(board('i in items: {title: i.name}', 'rows', '      text r.title')), 'keyExtractor={(_, index) => String(index)}');
});

test('forms stay with the table row returned inside each item, even in nested lists', () => {
  const form = NOTE.replace('r.id', 'r.entry.id');
  const simple = board('i in items sort i.name: {entry: i, title: i.name}', 'rows', form);
  assert.equal(keyed(simple), 'keyExtractor={(r) => String(r.entry.id)}');
  const groups = '{groups: g in items: {group: g, rows: i in items where i.name == g.name: {entry: i, title: i.name}}}';
  const nested = board(groups, 'rows.groups', `      list r in p.rows
        form "Save" -> POST /items/{r.entry.id}/note
          field note: Text "Note" required`).replace('list r in rows.groups', 'list p in rows.groups');
  const result = clean(nested);
  const code = result.files.get('Board.tsx')!;
  assert.deepEqual(code.match(/keyExtractor=.*$/gm), ['keyExtractor={(p) => String(p.group.id)}', 'keyExtractor={(r) => String(r.entry.id)}']);
  typecheck(new Map([['wrapped', result.files], ['simple', clean(simple).files]]));
});

test('a similarly shaped reply or a repeated record cannot lend a form its key', () => {
  const form = NOTE.replace('r.id', 'r.entry.id');
  const unsafe = [
    board('i in [first(items), first(items)] where i != none: {entry: i}', 'rows', form),
    board('i in items: {entry: i, other: i}', 'rows', form),
    board('{safe: i in items: {entry: i}, other: i in items: {entry: first(items) ?? i}}', 'rows.other', form),
    board('i in items: {entry: i}', 'rows', form).replace('  return i in items', '  return j in items: {entry: first(items) ?? j} when count(items) > 1\n  return i in items'),
  ];
  for (const text of unsafe) assert.deepEqual(build(text).diagnostics.map((d) => d.code), ['bad-list']);
});

const ROLES = `app "A"
  tabs Desk, Mine
  users people: Person

type Person
  id: Id
  email: Email
  role: keeper | member

api GET /open
  allow signedIn
  return {n: 1}

api GET /kept
  allow keeper
  return {n: 2}
`;
const DESK = `screen Desk
  data open = GET /open
  data kept = GET /kept
  text "{open.n} {kept.n}"
`;

test('a tab is hidden from a role that may not read all it loads, and the build says who sees it', () => {
  const built = clean(`${ROLES}\n${DESK}\nscreen Mine\n  text "m"\n`);
  assert.match(built.files.get('_app.tsx')!, /tabRoles=\{\{ Desk: \['keeper'\] \}\}/);
  assert.deepEqual(built.notes.map((n) => n.message), ['the `Desk` tab is shown to keeper, and hidden from member, who may not read all its `data`']);
  // `data` under a `when` for the role does not count.
  clean(`${ROLES}\n${DESK.replace('GET /kept', 'GET /kept when user.role == keeper')}\nscreen Mine\n  text "m"\n`);
  assert.match(said(`${ROLES}\n${DESK}\nscreen Mine\n  data kept = GET /kept\n  text "{kept.n}"\n`).join(), /member would see no tab/);
});

test('a screen reached by `go` is one message with every line to write', () => {
  const two = `${ROLES.replace('tabs Desk, Mine', 'home Mine')}
screen Mine
  button "Open" -> go Desk

${DESK.replace('data open = GET /open', 'data open = GET /kept   # the first')}`;
  const messages = said(two);
  assert.equal(messages.length, 1);
  assert.match(messages[0]!, /Write `data open = GET \/kept when user\.role == keeper` and `data kept = GET \/kept when user\.role == keeper`/);
  clean(fixed(two));
});

test('a `go` after a request that changes the caller’s own role is as the new role', () => {
  const app = (set: string) => `app "A"
  tabs Ask, Plot
  users people: Person

type Person
  id: Id
  email: Email
  role: applicant | tenant

api POST /accept
  allow applicant
  load me: Person = user.id
  ${set}
  return me

api GET /offer
  allow applicant
  return {n: 1}

api GET /plot
  allow tenant
  return {n: 2}

screen Ask
  data offer = GET /offer
  button "Accept" -> POST /accept then go Plot

screen Plot
  data plot = GET /plot
  text "{plot.n}"
`;
  const built = clean(app('set me.role = tenant'));
  assert.match(built.files.get('_app.tsx')!, /rolesMove/);
  assert.match(said(app('set me.role = applicant'))[0]!, /applicant can open `Plot`/);
  assert.match(said(app('set me.email = me.email'))[0]!, /applicant can open `Plot`/);
});

test('`users people: Person` declares the table where there is no `table` line', () => {
  const app = (tables: string) => `app "A"
  home Home
  users people: Person

type Person
  id: Id
  email: Email
  role: a | b
${tables}
api GET /me
  allow signedIn
  load me: Person = user.id
  return me

screen Home
  data me = GET /me
  text "{me.email}"
`;
  assert.match(clean(app('')).server.get('schema.ts') ?? [...clean(app('')).server.values()].join(), /people/);
  const taken = said(app('\ntype Visitor\n  id: Id\n\ntable people: Visitor\n'));
  assert.equal(taken.length, 1);
  assert.match(taken[0]!, /`people` is a table of something else than Person/);
  const other = app('\ntable persons: Person\n');
  assert.match(said(other)[0]!, /write `users persons: Person`/);
  clean(fixed(other));
});

test('building from a list without naming its item says what to write, and nothing follows from it', () => {
  const source = `app "R"
  home Board

${ITEMS}
api GET /items
  allow anyone
  return {open: items: {id: i.id}, shut: items: {id: i.id}}

screen Board
  data rows = GET /items
  list r in rows.open
    text "x"
`;
  const messages = said(source);
  assert.equal(messages.length, 1, messages.join('\n'));
  assert.match(messages[0]!, /Write `open: i in items: \{…\}` and `shut: i in items: \{…\}`/);
  clean(fixed(source));
});

test('labels on the choices of a field stand where the field’s label follows them', () => {
  const form = (type: string) => `screen A
  state s: Text = ""
  form "Go" -> set s = "x"
    field source: ${type}
  text s
`;
  const built = clean(form('preset "Fine type" | other "Other" "Fine" = preset'));
  assert.match([...built.files.values()].join(), /'preset': 'Fine type'/);
  clean(form('a | b "Bee" "Label"'));
  const unsure = form('a "Aa" | b "Label"');
  assert.match(said(unsure)[0]!, /Write this line as `field source: a "Aa" \| b "B" "Label"`.*`input`/);
  clean(fixed(unsure));
});

test('a `limit` of Money is mended by its fix', () => {
  const limit = `screen A
  state left: Money = 2
  list x in [1, 2, 3] limit left
    text "{x}"
`;
  clean(fixed(limit));
});

test('a list in a `view` that a page and a screen share is kept by `id` in the app', () => {
  const built = clean(`app "R"
  home Board

site "R"

${ITEMS}
api GET /items
  allow anyone
  return i in items

view Names(all: [Item])
  list i in all
    text i.name

screen Board
  data rows = GET /items
  use Names(all: rows)

page Front at "/"
  data rows = GET /items
  use Names(all: rows)
`);
  assert.match(built.files.get('Names.tsx')!, /keyExtractor=\{\(i\) => String\(i\.id\)\}/);
});

test('a fix is offered only where the line to change is in the file that is refused', () => {
  const two = (files: [string, string][]) => compile(files.map(([file, text]) => ({ file, text }))).diagnostics;
  const api = `app "R"\n  home Board\n\n${ITEMS}\napi GET /items\n  allow anyone\n  return i in items: {title: i.name}\n`;
  const screen = `screen Board\n  data rows = GET /items\n  list r in rows\n    form "Save" -> POST /items/{r.title}/note\n      field note: Text "Note" required\n`;
  const found = two([['api.lakon', api], ['screen.lakon', screen]]);
  assert.match(found[0]!.message, /api\.lakon line \d+.*add `id: i\.id`/);
  assert.equal(found[0]!.fix, undefined);
});

test('only a role set on a person makes the app ask again who is signed in', () => {
  const app = (set: string) => `${ROLES}
type Seat
  id: Id
  role: front | back

table seats: Seat

api POST /seats/{id}
  allow keeper
  load seat: Seat = id
  ${set}
  return seat

${DESK}
screen Mine
  text "m"
`;
  assert.doesNotMatch(clean(app('set seat.role = back')).files.get('_app.tsx')!, /rolesMove/);
  assert.match(clean(app('load p: Person = user.id\n  set p.role = member')).files.get('_app.tsx')!, /rolesMove/);
});

test('a field’s own title separates it from a partially labelled choice', () => {
  const form = (field: string) => `screen Main
  state s: Text = ""
  form "Go" -> set s = "x"
    field ${field}
  text s
`;
  assert.match(said(form('reviewStage: needsReview "Review" | done "Review stage"')).join(), /label on the last value/);
  const previous = 'type Review\n  stage: needsReview "Review" | done\n';
  const result = clean(previous + form('reviewStage: needsReview "Review" | done "Review stage" = done'));
  assert.match(result.files.get('Main.tsx')!, /Review stage/);
  assert.match(result.files.get('choice-labels.ts')!, /'needsReview': 'Review'/);
  assert.doesNotMatch(result.files.get('choice-labels.ts')!, /Review stage/);
  typecheck(new Map([['titleAfterOptions', result.files]]));
  for (const line of ['status: good "OK" | status "Status"', 'status: good "OK" | bad "Other"']) {
    assert.match(said(form(line)).join(), /label on the last value/);
  }
});

test('an unlabelled middle choice separates earlier labels from the field title', () => {
  const form = (title: string) => `screen Main
  state s: Text = ""
  form "Go" -> set s = "x"
    field size: anySize "All" | small | large "${title}" = anySize
  text s
`;
  const result = clean(form('Size'));
  assert.match(result.files.get('Main.tsx')!, /Size/);
  assert.match(result.files.get('choice-labels.ts')!, /'anySize': 'All'/);
  assert.doesNotMatch(result.files.get('choice-labels.ts')!, /'large'/);
  for (const title of ['Large', 'Pick one']) assert.match(said(form(title)).join(), /label on the last value/);
  typecheck(new Map([['someLabels', result.files]]));
});

test('repeating every declared choice label before a default sends a hidden field', () => {
  const labels = 'type Order\n  size: small "S" | large "L"\n';
  const form = `screen Main
  state s: Text = ""
  form "Go" -> set s = "x"
    field size: small "S" | large "L" = large
  text s
`;
  const hidden = clean(labels + form).files;
  assert.equal(hidden.get('Main.tsx'), clean(labels + form.replace('small "S" | large "L"', 'small | large')).files.get('Main.tsx'));
  const explicit = clean(labels + form.replace('small "S" | large "L"', 'small | large "L" "L"')).files;
  assert.notEqual(explicit.get('Main.tsx'), hidden.get('Main.tsx'));
  const shown = clean(labels + form.replace('"L" =', '"L" "Size" =')).files;
  assert.match(shown.get('Main.tsx')!, /Size/);
  for (const ambiguous of [form, labels + form.replace('"S"', '"Other"'), labels + form.replace('"L"', '"Other"'),
    labels + form.replace(' = large','')]) assert.match(said(ambiguous).join(), /label on the last value/);
  typecheck(new Map([['hidden',hidden],['shown',shown]]));
});
