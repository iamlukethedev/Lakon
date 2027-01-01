// What the third trial's refusals asked for.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { checks, clean, found, one, scratch, serving } from './behaviour-support.ts';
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
  code: Text?
  done: Bool

table items: Item

api GET /items
  allow signedIn
  return items

api POST /items/{id}/done
  allow signedIn
  load item: Item = id
  set item.done = true
  return item
`;
const screen = (views: string) => `${HEAD}
screen Main
  state q: Text = ""
  data items: [Item] = GET /items
${views}
`;
/** The views the client of this screen is generated with, and remembered for type-checking. */
const client = (name: string, views: string): string => {
  const result = clean(screen(views));
  checks.set(name, result.files);
  return result.files.get('Main.tsx')!;
};

test('`empty` right after a list or bars, or last in the section that holds it, belongs to it', () => {
  const after = client('v10_after', `  list i in items
    text i.name
  empty "No items"`);
  assert.match(after, /emptyMessage="No items"/);
  client('v10_bars', `  bars i in items: i.name, i.n
  empty "No numbers"`);
  client('v10_inBars', `  bars i in items: i.name, i.n
    empty "No numbers"`);
  const last = client('v10_last', `  section "All"
    column
      list i in items
        text i.name
    text "More" muted
    empty "No items"`);
  assert.match(last, /emptyMessage="No items"/);
});

test('an `empty` that could belong to two lists, or to none, is refused and shown where to go', () => {
  // In a list, the indent decides, as it did: this is the outer list's.
  const nested = client('v10_nested', `  list i in items
    list c in [1, 2]
      text "{c}"
    empty "None"`);
  assert.equal(nested.match(/emptyMessage/g)?.length, 1);
  one(screen(`  section "All"
    list i in items
      text i.name
    list j in items
      text j.name
    text "More"
    empty "None" #!`), 'syntax', /right after/);
  one(screen(`  list i in items
    text i.name
  text "More"
  empty "None" #!`), 'syntax', /right after/);
  one(screen(`  text "More"
  empty "None" #!`), 'syntax', /right after/);
  one(screen(`  list i in items
    text i.name
    empty "a"
  empty "b" #!`), 'duplicate-name', /already/);
});

test('a filtered or mapped list may stand in brackets; a written list still is one', async () => {
  await run('v10_brackets', `${HEAD}
api GET /sum
  allow signedIn
  let open = [i in items where not i.done]
  let names = [i in items sort i.n: i.name]
  let flags = [1 in [1, 2], false]
  return {open: count(open), names: names, flags: flags, inline: count([i in items where i.done])}

api POST /items
  allow signedIn
  input name: Text
  input n: Number whole min 0 max 30 = 5
  input m: Number = 2 min 1
  add item: Item = {name: name, n: n + m, code: none, done: false}
  return item

screen Main
  text "x"
`, async (call) => {
    assert.equal((await call('POST', '/items', { name: 'a' }, 'member')).body.n, 7);
    assert.equal((await call('POST', '/items', { name: 'b', n: 31 }, 'member')).status, 400);
    assert.equal((await call('POST', '/items', { name: 'b', n: 30 }, 'member')).status, 200);
    assert.deepEqual((await call('GET', '/sum', undefined, 'member')).body, { open: 2, names: ['a', 'b'], flags: [true, false], inline: 0 });
  });
});

test('the rules and the default of a field are written in any order', () => {
  client('v10_order', `  form "Add" -> POST /add

    field a: Number "A" whole min 0 max 30 = 0
    field b: Number "B" min 1 = 2 required
    field c: Text "C" required = "x" max 10

api POST /add
  allow signedIn
  input a: Number whole min 0 max 30 = 0
  input b: Number
  input c: Text max 10`);
});

test('`upper`, `replace` and `alphanumeric`', async () => {
  await run('v10_text', `${HEAD}
api GET /text
  allow signedIn
  input code: Text?
  input plain: Text = ""
  return {up: upper(code), low: lower(code), tight: upper(replace(code, " ", "")), dash: replace(plain, "-", "$&"), same: replace(plain, "", "x"), ok: alphanumeric(plain)}

screen Main
  state s: Text = "a b"
  text upper(replace(s, " ", ""))
  text "no" when not alphanumeric(s)
`, async (call) => {
    const at = async (query: string) => (await call('GET', `/text?${query}`, undefined, 'member')).body;
    assert.deepEqual(await at('code=ab+c&plain=a-b'), { up: 'AB C', low: 'ab c', tight: 'ABC', dash: 'a$&b', same: 'a-b', ok: false });
    assert.equal((await at('plain=%C3%A9t%C3%A99')).ok, false);
    assert.equal((await at('plain=e%CC%81')).ok, false);
    assert.equal((await at('plain=Ab9')).ok, true);
    assert.equal((await at('plain=%C2%BD')).ok, false);
    assert.equal((await at('plain=')).ok, false);
    const none = await at('plain=');
    assert.equal(none.up, null);
    assert.equal(none.tight, null);
  });
});

test('a button is disabled while its condition holds', () => {
  const made = client('v10_disabled', `  state pickedId: Id? = none
  button "Done" disabled if pickedId == none -> POST /items/{pickedId}/done
  list i in items
    button "Done" -> POST /items/{i.id}/done disabled if i.done`);
  assert.match(made, /disabled=\{!has\(pickedId\$\)\}/);
  assert.match(made, /disabled=\{i\.done\}/);
  one(screen('  text "x" disabled if q == "" #!'), 'syntax', /button/);
  one(screen('  button "A" -> refresh disabled when q == "" #!'), 'syntax', /disabled if/);
});


const GUARDS = `${HEAD}
api GET /newest
  allow signedIn
  let open = i in items where not i.done
  return {name: first(i in items where not i.done sort i.n desc).name if count(i in items where not i.done) > 0 else "-", low: 0 if count(open) == 0 else min(i in open: i.n) + 1, any: first(items).name if any(i in items where i.done) else "?", mean: avg(i in items: i.n) if count(items) >= 1 else 0}

api POST /top
  allow signedIn
  require count(items) != 0 else "Nothing"
  return {n: max(i in items: i.n) * 2}

screen Main
  data items: [Item] = GET /items
  let open = i in items where not i.done
  text first(open).name when count(open) > 0
  text "{0 if count(open) == 0 else min(i in open: i.n) + 1}"
`;

test('a count that says a list is not empty makes `first`, `min`, `max` and `avg` of it a value', async () => {
  checks.set('v10_guards', clean(GUARDS).files);
  await run('v10_guards', GUARDS, async (call) => {
    assert.deepEqual((await call('GET', '/newest', undefined, 'member')).body, { name: '-', low: 0, any: '?', mean: 0 });
    assert.equal((await call('POST', '/top', undefined, 'member')).status, 409);
  });
});

test('a count proves nothing of another list, or of one that has since changed', () => {
  const api = (body: string) => `${HEAD}
api POST /x
  allow signedIn
${body}

screen Main
  text "x"
`;
  one(api(`  require count(items) > 0 else "none"
  add made: Item = {name: "x", n: first(i in items where i.done).n, code: none, done: false} #!`), 'maybe-none', /none/);
  one(api(`  require count(i in items where i.done) > 0 else "none"
  add made: Item = {name: "x", n: max(i in items where not i.done: i.n) + 1, code: none, done: false} #!`), 'maybe-none', /none/);
  one(api(`  require count(items) > 0 else "none"
  remove i in items where i.done
  add made: Item = {name: "x", n: first(items).n, code: none, done: false} #!`), 'maybe-none', /none/);
  one(api(`  require count(i in items where i.done) > 0 else "none"
  for i in items
    set i.done = false
  add made: Item = {name: "x", n: first(i in items where i.done).n, code: none, done: false} #!`), 'maybe-none', /none/);
  clean(api(`  require count(items) > 0 else "none"
  add item: Item = {name: "x", n: 1, code: none, done: false}
  add made: Item = {name: "x", n: first(items).n, code: none, done: false}`));
});

const FORMS = `${HEAD}
api POST /add
  allow signedIn
  input name: Text max 8
  input qty: Number whole min 1 max 10
  input day: Date min today
  input note: Text? min 2
  add item: Item = {name: name, n: qty, code: note, done: false}
  return item

screen Main
  form "Add" -> POST /add
    field name: Text "Name" max 20
    field qty: Number? "Quantity" max 5
    field day: Date "Day"
    field note: Text "Note"
  form "Other" -> POST /add {name: who, qty: amount, day: today}
    field who: Text "Who"
    field amount: Number "Amount"
`;

test('a field keeps to the rules of the input it fills, and the stricter of two wins', () => {
  const made = client('v10_inherit', '  text "x"') && clean(FORMS).files.get('Main.tsx')!;
  checks.set('v10_forms', clean(FORMS).files);
  assert.match(made, /name: \[rules\.required\(\), rules\.maxLength\(8\)\]/);
  assert.match(made, /qty: \[rules\.required\(\), isNumber\(\), isWhole\(\), minNumber\(1\), maxNumber\(5\)\]/);
  assert.match(made, /note: \[minLength\(2\)\]/);
  assert.match(made, /who: \[rules\.required\(\), rules\.maxLength\(8\)\]/);
});

const TICKS = `${HEAD}
api POST /items/done
  allow signedIn
  input ids: [Id]
  require count(ids) > 0 else "Nothing"
  for i in items where i.id in ids
    set i.done = true
  return {count: count(ids), ref: "R1"}

screen Main
  state picked: [Id] = []
  state last: Text = ""
  data items: [Item] = GET /items
  list i in items where not i.done
    tick picked i.id "Select {i.name}"
    badge "chosen" when i.id in picked
  button "Done ({count(picked)})" disabled if count(picked) == 0 -> POST /items/done {ids: picked} as saved then set last = saved.ref then toast "Done {saved.count}"
  button "All" -> set picked = [i in items where not i.done: i.id]
  button "Toggle" -> set picked = i in items where i.id not in picked: i.id
  text last
`;

test('a list state holds what is ticked, and a reply can be named', () => {
  const files = clean(TICKS).files;
  checks.set('v10_ticks', files);
  const made = files.get('Main.tsx')!;
  assert.match(made, /useState<string\[\]>\(\[\]\)/);
  assert.match(made, /<Tick /);
  assert.match(made, /<Ticked\b/);
  assert.match(made, /const saved = await api</);
  // One reload, after the request, without being asked for.
  assert.equal(made.match(/await screenData\.refresh\(\)/g)?.length, 1);
});

test('a reload is added once, and not where the screen is left', () => {
  const made = clean(screen(`  list i in items
    button "A" -> POST /items/{i.id}/done then refresh
    button "B" -> POST /items/{i.id}/done then toast "ok" then back
    button "C" -> POST /items/{i.id}/done
    button "D" -> POST /items/{i.id}/done then POST /items/{i.id}/done`)).files.get('Main.tsx')!;
  assert.equal(made.match(/await screenData\.refresh\(\)/g)?.length, 3);
});

test('`as` names only a reply there is, under a name that is free', () => {
  const program = (step: string) => `${HEAD}
api DELETE /items/{id}
  allow signedIn
  load item: Item = id
  remove item

screen Main
  data items: [Item] = GET /items
  list i in items
    button "A" -> ${step} #!
`;
  one(program('DELETE /items/{i.id} as gone'), 'api-mismatch', /returns nothing/);
  one(program('POST /items/{i.id}/done as items'), 'duplicate-name', /items/);
});

test('a list or bars over what may be missing shows nothing; a required input may wait for text', () => {
  const program = `${HEAD}
type Box
  id: Id
  items: [Item]

api GET /box
  allow signedIn
  input plate: Text
  return {id: plate, items: items}

screen Main
  state plate: Text = ""
  data boxes: [Box] = GET /boxes
  data found: Box = GET /box?plate={plate} when plate != ""
  let box = first(boxes)
  search plate "Plate"
  list i in box.items
    text i.name
    empty "none inside"
  list i in found.items
    text i.name
  text "Total: {found.id}"
  text "Type a plate" when found == none

api GET /boxes
  allow signedIn
  return b in items: {id: b.id, items: items}
`;
  const files = clean(program).files;
  checks.set('v10_absent', files);
  assert.match(files.get('Main.tsx')!, /found !== null && found !== undefined/);
});

test('`x in` a list is still a question where a yes or no is wanted', () => {
  client('v10_member', `  state on: Bool = false
  button "A" -> set on = q in ["a"]
  list i in items
    button "B" -> set on = i in items`);
});

test('`disabled if` stands anywhere among `when`, `->` and styles', () => {
  for (const line of [
    'button "A" disabled if q == "" when q != "x" -> refresh',
    'button "A" -> refresh disabled if q == "" when q != "x"',
    'button "A" when q != "x" disabled if q == "" -> refresh',
    'button "A" danger disabled if q == "" -> set q = "a"',
    'button "A" -> set q = "a" when q != "x" disabled if q == "" danger',
  ]) {
    const made = clean(screen(`  ${line}`)).files.get('Main.tsx')!;
    assert.match(made, /disabled=\{eq\(q, ''\)\}/, line);
  }
});

test('`require ... else 403` and `else 404` answer so', async () => {
  await run('v10_refusals', `${HEAD}
api GET /a
  allow signedIn
  require false else 403 "no"
  return 1

api GET /b
  allow signedIn
  require false else 404 "gone"
  return 1

screen Main
  text "x"
`, async (call) => {
    assert.equal((await call('GET', '/a', undefined, 'member')).status, 403);
    assert.equal((await call('GET', '/b', undefined, 'member')).status, 404);
  });
});

test('what is still refused says the line to write', () => {
  one(screen(`  list i in items
    text "x"
  text "{count(i in items where i.done)}" #!`).replace('data items: [Item] = GET /items', 'data all: [Item] = GET /items').replace('list i in items', 'list i in all'), 'unknown-name', /`data items: \[Item\] = GET \/items` under `screen Main`/);
  one(`${HEAD}
api POST /x
  allow signedIn
  input n: Number
  let k = high if n > 1 else low
  add item: Item = {name: "a", n: 1, code: none, done: k == low}
  return item

type Note
  id: Id
  level: low | high

table notes: Note

api POST /note
  allow signedIn
  input kind: hospital | other
  add note: Note = {level: hospital if kind == hospital else low} #!

screen Main
  text "x"
`.replace(/\napi POST \/x[\s\S]*?return item\n/, ''), 'bad-choice', /`high if kind == hospital`|`low if kind == hospital`/);
});

test('nothing counted before a step that waits is taken as counted after it', () => {
  for (const step of ['refresh', 'confirm "Sure?"', 'set q = "a"', 'POST /items/x/done']) {
    one(screen(`  button "A" -> ${step} then POST /items/{first(items).id}/done when count(items) > 0 #!`), 'maybe-none', /none/);
  }
  const afterSignOut = found(screen('  button "A" -> signOut then POST /items/{first(items).id}/done when count(items) > 0'));
  assert.equal(afterSignOut.length, 2);
  assert.match(afterSignOut.join('\n'), /bad-action .*signOut.*last/);
  assert.match(afterSignOut.join('\n'), /maybe-none .*none/);
  clean(screen('  button "A" -> POST /items/{first(items).id}/done when count(items) > 0'));
});

test('`as` works in a form, and needs an api to reply', () => {
  const program = `${HEAD}
api POST /made
  allow signedIn
  input name: Text
  add item: Item = {name: name, n: 1, code: none, done: false}
  return item

screen Main
  state last: Text = ""
  form "Save" -> POST /made as saved then set last = saved.name then toast "Saved {saved.id}"
    field name: Text "Name"
  form "Open" -> POST /made as made then go Detail(made.id)
    field name: Text "Name"
  text last

screen Detail(id: Id)
  text "{id}"
`;
  checks.set('v10_form_as', clean(program).files);
  one('screen Main\n  button "A" -> POST /x as saved #!\n', 'api-mismatch', /no `api`/);
});

const TEXTS = `${HEAD}
api POST /texts
  allow signedIn
  input name: Text
  input mail: Email
  input ref: Id
  input tags: [Text]
  input note: Text?
  input free: Text = ""
  return {name: name, note: note, free: free, tags: tags}

api GET /find
  allow signedIn
  input q: Text
  input more: Text?
  input all: Text = ""
  return {q: q, more: more, all: all}

screen Main
  form "Save" -> POST /texts
    field name: Text? "Name"
    field mail: Email? "Mail"
    field ref: Text "Ref"
    field tags: Text "Tag"
`;

test('a `Text`, `Email` or `Id` input that is neither optional nor has a default refuses empty and blank text', async () => {
  await run('v10_texts', TEXTS.replace('POST /texts\n    field', 'POST /texts {name: name, mail: mail, ref: ref, tags: [tags], note: none}\n    field'), async (call) => {
    const good = { name: ' Ann ', mail: 'a@b.co', ref: 'r', tags: ['x'] };
    const post = async (extra: object) => (await call('POST', '/texts', { ...good, ...extra }, 'member'));
    assert.deepEqual((await post({ note: '  ', free: ' ' })).body, { name: 'Ann', note: null, free: '', tags: ['x'] });
    for (const name of ['name', 'mail', 'ref']) for (const value of ['', '  ', null, undefined]) {
      const reply = await post({ [name]: value });
      assert.equal(reply.status, 400, `${name} ${JSON.stringify(value)}`);
      assert.deepEqual(Object.keys(reply.body.fields), [name]);
    }
    assert.equal((await post({ tags: ['a', ' '] })).status, 400);
    const find = async (query: string) => await call('GET', `/find?${query}`, undefined, 'member');
    assert.deepEqual((await find('q=a&more=&all=')).body, { q: 'a', more: null, all: '' });
    for (const query of ['', 'q=', 'q=%20%20']) assert.equal((await find(query)).status, 400, query);
  });
});

test('a field that fills such an input is `required`, and text that is written blank is refused', () => {
  const built = clean(TEXTS.replace('POST /texts\n    field', 'POST /texts {name: name, mail: mail, ref: ref, tags: [tags], note: none}\n    field'));
  checks.set('v10_textsForm', built.files);
  const made = built.files.get('Main.tsx')!;
  for (const name of ['name', 'mail', 'ref']) assert.match(made, new RegExp(`${name}: \\[rules\\.required\\(\\)`));
  const program = (lines: string) => `${TEXTS.split('screen Main')[0]}screen Main
${lines}
`;
  one(program('  data a: Found = GET /find?q= #!').replace('screen Main', 'type Found\n  q: Text\n  more: Text?\n  all: Text\n\nscreen Main'), 'api-mismatch', /blank/);
  one(program('  button "A" -> POST /texts {name: "  ", mail: "a@b.co", ref: "r", tags: ["a"]} #!'), 'api-mismatch', /blank/);
  for (const query of ['q=%20', 'q=+', 'q']) one(program(`  data a: Found = GET /find?${query} #!`).replace('screen Main', 'type Found\n  q: Text\n  more: Text?\n  all: Text\n\nscreen Main'), 'api-mismatch', /Send a value, or write `input q: Text\?`/);
  one(program('  state q: Text = " "\n  data a: Found = GET /find?q={q} #!').replace('screen Main', 'type Found\n  q: Text\n  more: Text?\n  all: Text\n\nscreen Main'), 'api-mismatch', /starts out empty/);
});

test('empty text stays where nothing forbids it: `= ""`, table fields, flows and `set`', async () => {
  const text = `${HEAD.replace('table items: Item', 'table items: Item\n\nflow keep(label: Text)\n  add row: Item = {name: label, n: 0, done: false}')}
api POST /blank
  allow signedIn
  input label: Text = ""
  input code: Text?
  require code == none else "Code was not none"
  run keep(label)
  return items

api POST /items/{id}/clear
  allow signedIn
  input name: Text = ""
  load item: Item = id
  set item.name = name
  return item

screen Main
  form "Save" -> POST /blank
    field label: Text "Label"
    field code: Text "Code"
`;
  const built = clean(text);
  checks.set('v10_blankForm', built.files);
  assert.doesNotMatch(built.files.get('Main.tsx')!, /rules\.required/);
  await run('v10_blank', text, async (call, pass) => {
    const reply = await call('POST', '/blank', { label: ' ', code: '' }, 'member');
    assert.equal(reply.status, 200);
    await pass(1000);
    const [row] = (await call('GET', '/items', undefined, 'member')).body;
    assert.equal(row.name, '');
    const cleared = await call('POST', `/items/${row.id}/clear`, { name: '  ' }, 'member');
    assert.deepEqual([cleared.status, cleared.body.name], [200, '']);
  });
});

test('split and join use whitespace, literal separators or whole characters', async () => {
  client('v10_parts', `  text join(split(q), " ")
  text join(i in items: i.name, " / ")
  text count(split(first(items).code, ""))`);
  await run('v10_parts', `${HEAD}
api GET /parts
  allow signedIn
  input value: Text?
  let words = split(value)
  return {words: words, together: join(words, " "), fields: split(value, "|"), letters: split(value, ""), initials: join(w in words: (first(split(w, "")) ?? ""), "")}

screen Main
  text "Parts"
`, async (call) => {
    const at = async (s: string) => (await call('GET', '/parts?value=' + encodeURIComponent(s), undefined, 'member')).body;
    const words = await at('a\t b\r\n c\u00a0d');
    assert.deepEqual(words.words, ['a', 'b', 'c', 'd']);
    assert.equal(words.together, 'a b c d');
    assert.equal(words.initials, 'abcd');
    assert.deepEqual((await at('|x||y|')).fields, ['', 'x', '', 'y', '']);
    assert.deepEqual((await at('e\u0301🇬🇧👩‍💻')).letters, ['é', '🇬🇧', '👩‍💻']);
    assert.deepEqual(await at(''), { words: [], together: '', fields: [], letters: [], initials: '' });
  });
});

test('split and join reject wrong types and missing separators', () => {
  one(screen('  text count(split(5)) #!'), 'type-mismatch', /split\(text/);
  one(screen('  text join(i in items: i.code, " ") #!'), 'type-mismatch', /join\(/);
  one(screen('  text join([true, false], " ") #!'), 'type-mismatch', /join\(/);
  one(screen('  text join(split(q), first(items).code) #!'), 'maybe-none', /none/);
  one(screen('  text count(split(q, true)) #!'), 'type-mismatch', /split\(text/);
});

test('random draws once per server binding and returns none for an empty list', async () => {
  await run('v10_draw', `${HEAD}
api GET /draw
  allow signedIn
  input options: [Number]?
  let randomInt = random(options)
  let draw = random(range(2, 9))
  let single = random(n in range(1, 3) where n == 2)
  let empty = random(n in range(1, 2) where n > 10)
  let label = random(x in range(1, 1): {key: x})
  return {option: randomInt, value: draw + 1, again: draw, single: single, empty: empty, label: label}

screen Main
  text "Draw"
`, async (call) => {
    const { body } = await call('GET', '/draw', undefined, 'member');
    assert.ok(Number.isInteger(body.again) && body.again >= 2 && body.again <= 9);
    assert.equal(body.value, body.again + 1);
    assert.equal(body.option, null);
    assert.equal(body.single, 2);
    assert.equal(body.empty, null);
    assert.deepEqual(body.label, { key: 1 });
  });
});

test('random keeps the chosen table row and its missing-value check', async () => {
  await run('v10_pick_row', `${HEAD}
api POST /pick
  allow signedIn
  add made: Item = {name: "New", n: 1, code: none, done: false}
  let randomItem = random(i in items where i.id == made.id)
  require randomItem != none else "Nothing left."
  set randomItem.done = true
  return randomItem

screen Main
  text "Pick"
`, async (call) => {
    const { body } = await call('POST', '/pick', {}, 'member');
    assert.equal(body.done, true);
    assert.equal(body.name, 'New');
  });
});

test('random requires a list and an explicit server binding', () => {
  one(screen('  text random([2, 3]) #!'), 'type-mismatch', /let .* = random/);
  const api = (s: string) => `${HEAD}
api GET /draw
  allow signedIn
  ${s} #!
  return 1

screen Main
  text "Draw"
`;
  one(api('let draw = random(2)'), 'type-mismatch', /random\(list\)/);
  one(api('let draw = (random([1,2]) ?? 1) + 1'), 'type-mismatch', /let .* = random/);
});

test('text predicates reject missing text, including a transformation made before its guard', async () => {
  client('v10_optional_text', `  text "Found" when letters(first(items).code)`);
  await run('v10_optional_text', `${HEAD}
api GET /validate
  allow signedIn
  input code: Text?
  let cleaned = replace(code, "-", "")
  return {letters: letters(code), digits: digits(code), mixed: alphanumeric(cleaned), email: validEmail(code), ok: code != none and alphanumeric(cleaned)}

screen Main
  text "Check"
`, async (call) => {
    const check = async (s: string) => (await call('GET', '/validate?code=' + encodeURIComponent(s), undefined, 'member')).body;
    assert.deepEqual(await check(''), { letters: false, digits: false, mixed: false, email: false, ok: false });
    assert.deepEqual(await check('A-3'), { letters: false, digits: false, mixed: true, email: false, ok: true });
    assert.equal((await check('A')).letters, true);
    assert.equal((await check('123')).digits, true);
    assert.equal((await check('a@b.example')).email, true);
  });
  one(screen('  text "Bad" when digits(first(items).n) #!'), 'type-mismatch', /takes text/);
});

test('the fixture compiles, and what it generates type-checks', () => {
  const all = readFileSync(new URL('./fixtures/v10.lakon', import.meta.url), 'utf8');
  const result = clean(all);
  checks.set('v10_fixture', result.files);
  servers.set('v10_fixture', result.server);
});

test('what these programs generate type-checks', () => {
  const shared = sharedRuntime(scratch);
  for (const [name, server] of servers) writeServer(join(scratch, `typed_${name}`), shared, server);
  typecheckServers(scratch, [...servers.keys()].map((name) => `typed_${name}`));
  typecheck(checks);
});
