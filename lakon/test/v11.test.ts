// What the fourth trial asked for.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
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
  due: Date
  seen: DateTime?
  done: Bool

table items: Item
`;
const client = (name: string, text: string): string => {
  const result = clean(text);
  checks.set(name, result.files);
  return result.files.get('Main.tsx')!;
};

test('`as iso` writes a date as 2027-02-14, inside text too, and a `DateTime` as its local day', async () => {
  const text = `${HEAD}
type Row
  plain: Text
  bracketed: Text
  moment: Text?

api POST /items
  allow signedIn
  input due: Date
  input seen: DateTime
  add item: Item = {name: "n", due: due, seen: seen, done: false}
  return item

api GET /rows
  allow signedIn
  return i in items: {plain: "due {i.due as iso}", bracketed: "due {(i.due) as iso}", moment: i.seen as iso} as Row

screen Main
  data items: [Row] = GET /rows
  list r in items
    text r.plain
  date picked "Day"
  state picked: Date = today
  text "on {picked as iso}"
`;
  client('v11_iso', text);
  await run('v11_iso', text, async (call) => {
    assert.equal((await call('POST', '/items', { due: '2027-05-22', seen: '2027-02-14T23:30:00Z' }, 'member')).status, 200);
    const [row] = (await call('GET', '/rows', undefined, 'member')).body;
    assert.deepEqual(row, { plain: 'due 2027-05-22', bracketed: 'due 2027-05-22', moment: new Date('2027-02-14T23:30:00Z').toLocaleDateString('sv') });
  });
});

test('`length(text)` counts characters, and is `none` of no text', async () => {
  const text = `${HEAD}
api POST /items
  allow signedIn
  input name: Text
  input note: Text?
  require length(name) <= 3 else "Too long"
  return {size: length(name), noted: length(note)}
`;
  await run('v11_length', `${text}
screen Main
  state q: Text = ""
  search q "Search"
  text "{length(q)} letters"
`, async (call) => {
    assert.deepEqual((await call('POST', '/items', { name: 'abc' }, 'member')).body, { size: 3, noted: null });
    assert.equal((await call('POST', '/items', { name: 'abcd' }, 'member')).body.error, 'Too long');
  });
  one(`${HEAD}
screen Main
  data items: [Item] = GET /items
  text length(items) #!

api GET /items
  allow signedIn
  return items
`, 'type-mismatch', /count\(/);
});

test('an input named like a table says to rename the table', () => {
  one(`${HEAD}
api POST /items
  allow signedIn
  input items: [Text] #!
  return {n: count(items)}

screen Main
  text "x"
`, 'duplicate-name', /`items` is also the name of `table items`.*Rename the table.*request/);
});

test('`disabled` alone is a button that does nothing', () => {
  const made = client('v11_disabled', `${HEAD}
screen Main
  state full: Bool = true
  button "Full" disabled when full
  button "Also" disabled
`);
  assert.match(made, /label="Full"\s+disabled=\{true\}\s+run=\{async \(\) => \{\}\}/);
  one(`${HEAD}
screen Main
  button "Full" disabled if true #!
`, 'missing-action', /disabled` alone|`button "Full" disabled`/);
  one(`${HEAD}
screen Main
  button "Go" disabled -> back #!
`, 'bad-action', /disabled if/);
});

test('`as Type` takes an object or a list built with `:` when the fields match', async () => {
  const text = `${HEAD}
type Row
  name: Text
  state: late | open

api POST /items
  allow signedIn
  add item: Item = {name: "n", due: today, seen: none, done: false}
  return {name: item.name, state: open} as Row

api GET /rows
  allow signedIn
  return i in items: {name: i.name, state: late if i.due < today else open} as Row

api GET /pair
  allow signedIn
  return {first: {name: "a", state: late} as Row, all: i in items: {name: i.name, state: open} as Row}

screen Main
  data rows: [Row] = GET /rows
  list r in rows
    text r.name
`;
  client('v11_as', text);
  await run('v11_as', text, async (call) => {
    assert.deepEqual((await call('POST', '/items', {}, 'member')).body, { name: 'n', state: 'open' });
    assert.deepEqual((await call('GET', '/rows', undefined, 'member')).body, [{ name: 'n', state: 'open' }]);
    assert.deepEqual((await call('GET', '/pair', undefined, 'member')).body, { first: { name: 'a', state: 'late' }, all: [{ name: 'n', state: 'open' }] });
  });
  one(`${HEAD}
type Row
  name: Text

api GET /rows
  allow signedIn
  return i in items: {name: i.name, stat: 1} as Row #!

screen Main
  text "x"
`, 'type-mismatch', /no field `stat`/);
});

test('a format after a mapped list stays a format', () => {
  clean(`${HEAD}
api GET /rows
  allow signedIn
  return i in items: i.due as iso

screen Main
  data rows: [Text] = GET /rows
  list r in rows
    text r
`);
});

test('a filtered or mapped list needs no brackets in a body; a bare `x in y` still asks', async () => {
  const text = `${HEAD}
api POST /names
  allow signedIn
  input names: [Text]
  input asked: Bool
  return {names: names, asked: asked}

screen Main
  state picked: [Text] = []
  state one: Text = "a"
  data items: [Item] = GET /items
  list i in items
    tick picked i.name "Pick"
  button "Send" -> POST /names {names: i in items where i.done sort i.name: i.name, asked: one in picked}
  button "Kept" -> POST /names {names: p in picked where p != one, asked: false}

api GET /items
  allow signedIn
  return items
`;
  const made = client('v11_lists', text);
  assert.match(made, /asked: \(picked\)\.includes\(one\)|asked: picked\.includes\(one\)|asked: oneOf\(one, picked\)/);
  assert.match(made, /filter/);
});

test('a list written out in a body is sent with hidden fields read as `none`, so its key is never left out', () => {
  const made = client('v11_hidden', `${HEAD}
api POST /items
  allow signedIn
  input names: [Text]
  input sizes: [Number]
  return {n: count(names) + count(sizes)}

screen Main
  form "Save" -> POST /items {names: p in [{name: first, size: 1}, {name: second, size: size}] where p.name != none: p.name ?? "", sizes: n in [size] where n != none: n ?? 0}
    field first: Text "First"
    field second: Text? "Second"
    field size: Number "Size" when second != none
`);
  assert.doesNotMatch(made, /\.\.\.\([^\n]*&& \{ (names|sizes):/);
  assert.match(made, /\? toNumber\(f\.size\)! : null/);
});

const SWAPS = `${HEAD}
type Swap
  id: Id
  status: offered | taken
  by: Text

type Duty
  id: Id
  swap: Id?

type Row
  id: Id
  swap: Swap?

table swaps: Swap
table duties: Duty

api GET /duties
  allow signedIn
  return d in duties: {id: d.id, swap: first(s in swaps where s.id == d.swap)} as Row

api POST /swaps/{id}/take
  allow signedIn
  load swap: Swap = id
  set swap.status = taken
  return swap
`;

test('`==` to a value that is always there shows the item is there', async () => {
  const screen = `screen Main
  data duties: [Row] = GET /duties
  list d in duties
    row when d.swap.status == offered
      text d.swap.id
      button "Take" -> POST /swaps/{d.swap.id}/take
    button "Again" -> POST /swaps/{d.swap.id}/take when d.swap.by == "me" and d.swap.status != taken
`;
  client('v11_swaps', `${SWAPS}\n${screen}`);
  clean(`${SWAPS}
api POST /duties/{id}/x
  allow signedIn
  load duty: Duty = id
  let s = first(x in swaps where x.id == duty.swap)
  require s.status == offered else "Not offered"
  set s.status = taken

screen Main
  text "x"
`);
  for (const when of ['d.swap.status != offered', 'd.swap.status == offered or d.id == d.id', 'not (d.swap.status == offered)', 'd.swap.status == d.swap.status']) {
    one(`${SWAPS}
screen Main
  data duties: [Row] = GET /duties
  list d in duties
    button "Take" -> POST /swaps/{d.swap.id}/take when ${when} #!
`, 'maybe-none', /d\.swap/);
  }
});

const PRODUCTS = `${HEAD}
type NewProduct
  name: Text max 60
  price: Money min 0.10 max 100
  minimum: Number whole min 1
  note: Text? max 5
  by: Date? min today

type Product
  id: Id
  name: Text max 10
  size: Number whole max 9

table stock: Product

api POST /rounds
  allow signedIn
  input products: [NewProduct] min 1 max 10
  return {n: count(products)}

api POST /one
  allow signedIn
  input product: NewProduct
  return {n: 1}

api POST /products
  allow signedIn
  input name: Text
  input size: Number max 100
  add product: Product = {name: name, size: size}
  return product

screen Main
  text "x"
`;

test('rules on type fields hold for what comes in through an input, also inside lists', async () => {
  await run('v11_rules', PRODUCTS, async (call) => {
    const good = { name: 'a', price: 1, minimum: 1 };
    const post = (item: object) => call('POST', '/rounds', { products: [good, { ...good, ...item }] }, 'member');
    assert.equal((await post({})).status, 200);
    for (const [field, value] of [['name', 'x'.repeat(61)], ['price', 0.05], ['price', 101], ['minimum', 1.5], ['minimum', 0], ['note', 'xxxxxx'], ['by', '2000-01-01']] as const) {
      const reply = await post({ [field]: value });
      assert.equal(reply.status, 400, `${field} ${value}`);
      assert.deepEqual(Object.keys(reply.body.fields), [`products.1.${field}`]);
    }
    assert.equal((await call('POST', '/one', { product: { ...good, name: 'x'.repeat(61) } }, 'member')).status, 400);
    const add = (body: object) => call('POST', '/products', { name: 'a', size: 1, ...body }, 'member');
    assert.equal((await add({})).status, 200);
    for (const body of [{ name: 'x'.repeat(11) }, { size: 10 }, { size: 1.5 }]) assert.equal((await add(body)).status, 400, JSON.stringify(body));
  });
  const type = (field: string) => `${HEAD}
type T
  a: ${field} #!

screen Main
  text "x"
`;
  one(type('Bool max 1'), 'bad-field-rule', /does not apply/);
  one(type('Text whole'), 'bad-field-rule', /only applies to Number/);
  one(type('Date min 1'), 'bad-field-rule', /today/);
  one(type('Number max other'), 'bad-field-rule', /a number/);
});

const ROUNDS = `${HEAD}
type NewProduct
  name: Text max 60
  price: Money min 0.10
  minimum: Number whole min 1
  note: Text?
  size: small | large
  due: Date?
  vegan: Bool

api POST /rounds
  allow signedIn
  input title: Text
  input products: [NewProduct] min 1 max 10
  return {n: count(products)}

screen Main
  form "Save" -> POST /rounds then toast "Saved {count(products)}"
    field title: Text "Title"
    rows products "Product"
      field name: Text "Name"
      field price: Money "Price"
      field minimum: Number "Minimum" = 1
      field note: Text? "Note" lines 2
      field size: small | large "Size" = small
      field due: Date? "Due"
      field vegan: Bool "Vegan"
`;

test('`rows` collects a list of objects, with the rules of the input\'s type', () => {
  const made = client('v11_rows', ROUNDS);
  assert.match(made, /<Rows\n\s+label="Product"\n\s+min=\{1\}\n\s+max=\{10\}/);
  assert.match(made, /name: \[rules\.required\(\), rules\.maxLength\(60\)\]/);
  assert.match(made, /price: \[rules\.required\(\), isMoney\(\), minMoney\(0\.10\)\]/);
  assert.match(made, /minimum: \[rules\.required\(\), isNumber\(\), isWhole\(\), minNumber\(1\)\]/);
  const bad = (from: string, to: string) => ROUNDS.replace(from, `${to} #!`);
  one(bad('      field vegan: Bool "Vegan"', '      field vegan: Bool "Vegan"\n      field extra: Text? "Extra"').replace('"Extra" #!', '"Extra"').replace('    rows products "Product"', '    rows products "Product" #!'), 'api-mismatch', /extra/);
  one(bad('      field price: Money "Price"', '      field cost: Money "Price"').replace(' #!', '').replace('    rows products "Product"', '    rows products "Product" #!'), 'api-mismatch', /price|cost/);
  one(bad('field note: Text? "Note" lines 2', 'field note: Text? "Note" lines 2 when vegan'), 'bad-field-rule', /when/);
  one(bad('rows products "Product"', 'rows products "Product" min 1.5'), 'bad-field-rule', /whole number/);
  one(bad('field title: Text "Title"', 'field title: Text "Title" max count(products)'), 'unknown-name', /products/);
  const shown = client('v11_preview', ROUNDS.replace('    rows products "Product"', '    text "{count(products)}"\n    rows products "Product"'));
  assert.match(shown, /f\.products\.every\(\(row\) =>/);
});

test('a list without brackets stands wherever a value goes, and beside `if` the refusal says to add them', () => {
  const at = (body: string) => `${HEAD}
type Box
  id: Id
  names: [Text]

table boxes: Box

api POST /x
  allow signedIn
${body}

screen Main
  text "x"
`;
  const list = 'i in items where i.done: i.name';
  for (const body of [
    `  add box: Box = {names: ${list}}\n  return box`,
    `  return {names: ${list}, k: 1}`,
    `  return ${list}`,
    `  let names = ${list}\n  return {names: names}`,
    `  return {a: {names: ${list}}}`,
    `  return {names: [${list}] if user.role == admin else [i in items: i.name]}`,
  ]) checks.set(`v11_bare_${checks.size}`, clean(at(body)).files);
  one(at(`  return {names: ${list} if user.role == admin else i in items: i.name} #!`), 'syntax', /goes in brackets/);
});

test('the starter validates, adds, finishes and lists tasks without signing in', async () => {
  const template = ['app.lakon', 'tasks.lakon'].map((file) => readFileSync(new URL(`../template/lakon/${file}`, import.meta.url), 'utf8').replace('{{name}}', 'T')).join('\n');
  await run('v11_template', template, async (call) => {
    const long = await call('POST', '/tasks', { title: 'x'.repeat(81) });
    assert.equal(long.status, 400);
    assert.match(JSON.stringify(long.body), /title/);
    const added = await call('POST', '/tasks', { title: 'x'.repeat(80) });
    assert.equal(added.status, 200);
    assert.equal((await call('POST', `/tasks/${added.body.id}/done`)).status, 200);
    const list = await call('GET', '/tasks');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.map((task: { done: boolean }) => task.done), [true]);
  });
});

test('a row written with a button says so, whether or not the button shows', () => {
  const made = client('v11_rows', `${HEAD}
api GET /items
  allow signedIn
  return i in items

screen Main
  data list = GET /items
  list i in list
    row spread
      text i.name
      button "Look" -> go Main when i.done
    row spread
      text i.name
`);
  assert.match(made, /<Row spread buttons>/);
  assert.match(made, /<Row spread>/);
});

test('a date in a row can be bounded by a date of that same row', () => {
  const text = ROUNDS.replace('due: Date?', 'start: Date?\n  due: Date?')
    .replace('field due: Date? "Due"', 'field start: Date? "Start"\n      field due: Date? "Due" min start');
  const month = client('row_months', text.replace('"Start"', '"Start" = today typed "MM/YYYY"'));
  assert.match(month, /cell\('start\$was'\).value/);
  const made = client('row_dates', text);
  assert.match(made, /minDay\(dayOf\(row.start\)/);
  assert.match(made, /minimumDate=.*cell\('start'\).value/);
});

test('a conditional request sends the selected visible field and omits a hidden selection', () => {
  const made = client('conditional_dates', `${HEAD}
api POST /dates
  allow signedIn
  input due: Date?
  return {ok: true}

screen Main
  form "Save" -> POST /dates {due: original if keep else (early if sooner else late)}
    field choosing: Bool "Choosing"
    field keep: Bool "Keep" when choosing
    field sooner: Bool "Sooner"
    field enabled: Bool "Enabled"
    field original: Date? "Original" when keep
    field early: Date? "Early" when not keep and sooner
    field late: Date? "Late" when not keep and not sooner and enabled
`);
  const body = made.match(/body: (\{ .* \}) \}\);/)?.[1];
  assert.ok(body, made);
  const send = new Function('f', 'dayOf', `return (${body})`);
  const submit = (keep: boolean, sooner: boolean, enabled = true, choosing = true) =>
    send({ choosing, keep, sooner, enabled, original: 'A', early: 'B', late: 'C' }, (date: string) => date);
  assert.deepEqual(submit(true, false), { due: 'A' });
  assert.deepEqual(submit(false, true), { due: 'B' });
  assert.deepEqual(submit(false, false), { due: 'C' });
  assert.deepEqual(submit(false, false, false), {});
  assert.deepEqual(submit(true, false, true, false), {});
});

test('what these programs generate type-checks', () => {
  // Two forms, the second with a choice in its rows.
  client('v11_fixture', readFileSync(new URL('./fixtures/v11.lakon', import.meta.url), 'utf8'));
  const shared = sharedRuntime(scratch);
  for (const [name, server] of servers) writeServer(`${scratch}/typed_${name}`, shared, server);
  typecheckServers(scratch, [...servers.keys()].map((name) => `typed_${name}`));
  typecheck(checks);
});
