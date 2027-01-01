import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checks, clean, found, one, scratch, serving } from './behaviour-support.ts';
import { typecheckServers } from './server-support.ts';
import { typecheck } from './support.ts';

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
  owner: Id
  status: draft | onRoute
  day: Date
  price: Money
  createdAt: DateTime

type Note
  id: Id
  text: Text max 10 min 3

table items: Item
table notes: Note

`;
const SCREEN = `
screen Main
  text "a"
`;

test('what the path names is looked for, and hidden items refused, before the inputs are', async () => {
  await serving('early', `${HEAD}
api POST /items
  allow signedIn
  input name: Text
  add item: Item = {name: name, owner: user.id, status: draft, day: today, price: 1, createdAt: now}
  return item

api POST /items/{id}/note
  allow member
  input text: Text max 5
  load item: Item = id
  require item.owner == user.id else 404 "Not found"
  require item.price > 0 else 403 "Not for you"
  require item.status == draft else "Not a draft"
  require text != "no" else 400 "Not that"
  return item.name
${SCREEN}`, async (call) => {
    const id = ((await call('POST', '/items', { name: 'n' }, 'member')).body as { id: string }).id;
    const post = (path: string, text: string, role = 'member') => call('POST', path, { text }, role).then((r) => r.status);
    assert.equal(await post('/items/none/note', 'too long', 'admin'), 403);
    assert.equal(await post('/items/none/note', 'too long'), 404);
    assert.equal(await post('/items/none/note', 'ok'), 404);
    assert.equal(await post(`/items/${id}/note`, 'too long'), 400);
    assert.equal(await post(`/items/${id}/note`, 'no'), 400);
    assert.equal(await post(`/items/${id}/note`, 'ok'), 200);
  });
});

test('a `require` of the author bounds an input instead of the field it fills, and a looser one is refused', async () => {
  const api = (check: string) => `${HEAD}
api POST /notes
  allow signedIn
  input text: Text?
  require text != none else 400 "Text is required"
  ${check}
  add note: Note = {text: text}
  return note.text
${SCREEN}`;
  clean(api('require length(text ?? "") <= 10 else 400 "Text is too long"'));
  one(api('require length(text ?? "") <= 20 else 400 "Text is too long" #!'), 'bad-field-rule', /never fail.*max 10/);
  one(api('require length(text ?? "") >= 2 else "Short" #!'), 'bad-field-rule', /never fail.*min 3/);
  one(api('require text == none or length(text) <= 11 else "Long" #!'), 'bad-field-rule', /never fail.*max 10/);
  await serving('bounds', api('require length(text ?? "") < 9 else "Too long here"'), async (call) => {
    const long = await call('POST', '/notes', { text: 'x'.repeat(12) }, 'member');
    assert.deepEqual([long.status, (long.body as { error: string }).error], [409, 'Too long here']);
    // The side the author does not check keeps the field's limit.
    assert.equal((await call('POST', '/notes', { text: 'x' }, 'member')).status, 400);
    assert.equal((await call('POST', '/notes', { text: 'xxxx' }, 'member')).status, 200);
  });
});

test('`as word` writes a choice as it is declared, and text in another case sorts by the next key', async () => {
  await serving('words', `${HEAD}
api POST /items
  allow signedIn
  input name: Text
  add item: Item = {name: name, owner: user.id, status: onRoute, day: today, price: 1, createdAt: now}

api GET /items
  allow signedIn
  return i in items sort i.name, i.createdAt: "{i.name} {i.status} {i.status as word}"
${SCREEN}`, async (call) => {
    for (const name of ['bob', 'Ann', 'BOB']) await call('POST', '/items', { name }, 'member');
    assert.deepEqual((await call('GET', '/items', undefined, 'member')).body, ['Ann On route onRoute', 'bob On route onRoute', 'BOB On route onRoute']);
  });
  assert.ok(found(`${HEAD}\nscreen Main\n  text "{today as word}"\n`).some((d) => d.includes('type-mismatch')));
  // `<` and `>` on text go by the same order as `sort`; `==` stays exact, as `unique` does.
  await serving('equal', `${HEAD}
api GET /x
  allow anyone
  return {le: "Bob" <= "bob", ge: "Bob" >= "bob", same: "Bob" == "bob", kinds: count(unique(["Bob", "bob"]))}
${SCREEN}`, async (call) => {
    assert.deepEqual((await call('GET', '/x')).body, { le: true, ge: true, same: false, kinds: 2 });
  });
});

test('`range` includes both ends', async () => {
  await serving('range', `${HEAD}
api GET /n
  allow anyone
  return range(0, 3)
${SCREEN}`, async (call) => {
    assert.deepEqual((await call('GET', '/n')).body, [0, 1, 2, 3]);
  });
});

test('a nested object built with `let` writes every field of its type, optional ones too', () => {
  const said = found(`${HEAD}
type In
  title: Text
  note: Text?

type Out
  inner: In

api GET /x
  allow anyone
  let inner = {title: "x"}
  return {inner: inner} as Out
${SCREEN}`);
  assert.ok(said.length === 1 && said[0]!.includes('Add `note`'), said.join('\n'));
});

test('an input follows the rules of a field it reaches unchanged, however it gets there', async () => {
  await serving('reaches', `${HEAD}
type Box
  id: Id
  text: Text max 5 min 3
  n: Number whole min 1 max 9
  price: Money min 1 max 10

type Line
  text: Text?
  n: Number?

table boxes: Box

api POST /coalesce
  allow anyone
  input text: Text?
  input price: Money?
  add box: Box = {text: text ?? "", n: 1, price: price ?? 1}
  return box.text

api POST /either
  allow anyone
  input a: Text?
  input b: Text?
  input first: Bool?
  add box: Box = {text: a ?? b ?? "none", n: 1, price: 1}
  return box.text

api POST /branches
  allow anyone
  input a: Text?
  input b: Text?
  input first: Bool
  add box: Box = {text: (a ?? "") if first else (b ?? ""), n: 1, price: 1}
  return box.text

api POST /renamed
  allow anyone
  input text: Text?
  input n: Number?
  let t = text
  let u = t ?? "abc"
  let m = n
  add box: Box = {text: u, n: m ?? 1, price: 1}
  return box.text

api POST /boxes/{id}
  allow anyone
  input text: Text?
  load box: Box = id
  set box.text = text ?? box.text
  return box.text

api POST /lines
  allow anyone
  input lines: [Line]
  input names: [Text]
  for line in lines
    add made: Box = {text: line.text ?? "", n: line.n ?? 1, price: 1}
  let kept = x in names where x != "skip"
  for name in kept
    add other: Box = {text: name, n: 1, price: 1}
  return count(boxes)

api POST /computed
  allow anyone
  input text: Text
  add box: Box = {text: "{text}!", n: 1, price: 1}
  return box.text
${SCREEN}`, async (call) => {
    const status = async (path: string, body: unknown) => (await call('POST', path, body)).status;
    // Omitted is accepted: the api's own default is not what was sent, so no \`min\` is held against it.
    assert.deepEqual(await call('POST', '/coalesce', {}), { status: 200, body: '' });
    for (const bad of [{ text: 'abcdef' }, { text: 'ab' }, { price: 11 }, { price: 0.5 }]) assert.equal(await status('/coalesce', bad), 400, JSON.stringify(bad));
    assert.equal(await status('/coalesce', { text: 'abcd', price: 2 }), 200);
    for (const path of ['/either', '/branches']) {
      for (const side of ['a', 'b']) assert.equal(await status(path, { [side]: 'abcdef', first: side === 'a' }), 400, `${path} ${side}`);
      assert.equal(await status(path, { a: 'abc', first: true }), 200);
    }
    for (const bad of [{ text: 'abcdef' }, { n: 10 }, { n: 1.5 }]) assert.equal(await status('/renamed', bad), 400, JSON.stringify(bad));
    assert.equal(await status('/renamed', {}), 200);
    assert.equal(await status('/boxes/none', { text: 'abcdef' }), 404);
    for (const bad of [{ lines: [{ text: 'abcdef' }], names: [] }, { lines: [{ n: 0 }], names: [] }, { lines: [], names: ['abcdef'] }]) assert.equal(await status('/lines', bad), 400, JSON.stringify(bad));
    assert.equal(await status('/lines', { lines: [{}, { text: 'abc', n: 2 }], names: ['abcd'] }), 200);
    // What is computed from an input is not the input: it is stored as it comes out.
    assert.deepEqual(await call('POST', '/computed', { text: 'abcdef' }), { status: 200, body: 'abcdef!' });
  });
});

test('what these programs generate type-checks', () => {
  typecheckServers(scratch, ['early', 'bounds', 'words', 'range', 'equal', 'reaches']);
  typecheck(checks);
});

test('exclusive whole bounds keep the API error without allowing fractions or weaker limits', async () => {
  const sample = `${HEAD}
type Slot
  id: Id
  minute: Number whole min 1 max 1439
table slots: Slot
api POST /times
  allow signedIn
  input minute: Number
  require minute > 0 and 1440 > minute else "Outside range"
  add slot: Slot = {minute: minute}
  return slot.minute
${SCREEN}`;
  for (const invalid of [sample.replace('whole ', ''), sample.replace('1440', '1441'), sample.replace('1440', '1440.5'),
    sample.replace('minute > 0', 'minute >= 0')]) {
    assert.match(found(invalid).join('\n'), /bad-field-rule.*never fail/);
  }
  await serving('integer-bounds', sample, async call => {
    const save = (minute: number) => call('POST', '/times', {minute}, 'member');
    for (const n of [1, 1439]) assert.equal((await save(n)).body, n);
    for (const n of [0, 1440]) assert.equal((await save(n)).status, 409);
    assert.equal((await save(3.5)).status, 400);
  });
});
