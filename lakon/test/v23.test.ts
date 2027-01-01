import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../src/compile.ts';

const APP = `app "A"
  users people: Person
  home S

type Person
  id: Id
  email: Email
  role: owner | staff

type Item
  id: Id
  name: Text
  cost: Money
  by: Id
  left: Number
  day: Date

type Line
  itemId: Id
  quantity: Number

table people: Person
table items: Item

api GET /items
  allow signedIn
  return items

api GET /all
  allow signedIn
  return items

api GET /gaps
  allow signedIn
  return {gaps: items} when user.role == owner
  return {gaps: none}

api POST /take
  allow signedIn
  input lines: [Line]
  input seats: Number
  input itemId: Id
  for line in lines
    load item: Item = line.itemId
    require line.quantity <= item.left else "Not that many left"
  let same = first(i in items where i.id == itemId)
  require same != none else "Gone"
  require seats <= (same.left ?? 0) else "Too many"
  require seats + length(same.name ?? "") > 0 else "None"
  return {}
`;

const built = (screen: string, apis = '') => compile([{ file: 'a.lakon', text: `${APP}${apis}\nscreen S\n  title "S"\n${screen}` }]);
const said = (screen: string, apis = '') => built(screen, apis).diagnostics.map((d) => d.message);

test('a refusal is said of the row, or of the input that only picks no stored row', () => {
  const server = built('').server.get('apis.ts')!;
  assert.match(server, /'Not that many left', 409, `lines\.\$\{ctx\.inputs\.lines\.indexOf\(line\)\}`/);
  assert.match(server, /'Too many', 409, 'seats'/);
  assert.match(server, /'Gone', 409, 'itemId'/);
});

test('a list that may be `none` is an empty one for an item field, a box of text may start from what is missing, and a state with `?` needs no start', () => {
  assert.deepEqual(said(`  data g = GET /gaps
  data all = GET /all
  state person: Id?
  pick person "P" from i in all: i.name
  text "{person}" when person != none
  form "Save" -> POST /save {name: name, at: at}
    field name: Text "Name" = g.note required
    field at: Id "At" from i in g.gaps: i.name required
`.replace('g.note', 'first(i in items: i.name)'), `
api POST /save
  allow signedIn
  input name: Text
  input at: Id
  return {}
`).filter((message) => !/items/.test(message)), []);
  const screen = built(`  state person: Id?\n  data all = GET /all\n  pick person "P" from i in all: i.name\n`);
  assert.match(screen.files.get('S.tsx')!, /useState<[^>]*>\(null\)/);
});

test('the sign of Money is not written twice', () => {
  const list = (value: string) => said(`  data all = GET /items\n  list i in all\n    text "${value}"\n`);
  assert.match(list('£{i.cost}').join(), /prints two\. Take the `£` out/);
  assert.match(list('$ {i.cost as money}').join(), /Take the `\$` out/);
  assert.deepEqual(list('£{i.left} {i.cost} {i.cost * 2 as decimal 2}'), []);
});

test('a table that was refused is not said again where it is read', () => {
  const messages = said('  text "x"\n', `
type Q
  name: Text

table qs: Q

api GET /q
  allow signedIn
  add q: Q = {name: "a"}
  return q in qs
`).filter((message) => /qs|`Q`/.test(message));
  assert.deepEqual(messages.slice(0, 1), ['`Q` needs `id: Id` to be stored in a table.']);
  assert.equal(messages.some((message) => /nothing called|no table holds/.test(message)), false, messages.join('\n'));
});

test('a preview reads rows only inside their own form', () => {
  assert.match(said(`  form "Go" -> POST /go {lines: lines}
    rows lines "Line"
      field n: Number "N"
  text "{count(lines)}"
`, '\napi POST /go\n  allow signedIn\n  input lines: [N]\n  return {}\n\ntype N\n  n: Number\n').join(), /`lines` is what is typed in `rows lines`/);
});

test('a button that sends rows reordered has no row to say a refusal under', () => {
  const screen = built(`  form "Go" -> POST /go {lines: lines}
    rows lines "Line"
      field n: Number "N" required
    button "Sorted" -> POST /go {lines: (l in lines sort l.n: {n: l.n})}
`, '\napi POST /go\n  allow signedIn\n  input lines: [N]\n  return {}\n\ntype N\n  n: Number\n');
  assert.deepEqual(screen.diagnostics, []);
  assert.match(screen.files.get('S.tsx')!, /\}, \{ lines: '' \}\);/);
});

test('a message says what to write for a request with nothing to send, and for `sort` with no name for each item', () => {
  assert.match(said('  button "Go" -> POST /save\n', '\napi POST /save\n  allow signedIn\n  input n: Number\n  return {}\n').join(), /Write what to send after the address: `POST \/save \{n: n\}`/);
  assert.match(said('  data all = GET /items\n  list all sort name\n    text "x"\n').join(), /Write `x in all sort x\.name`/);
});
