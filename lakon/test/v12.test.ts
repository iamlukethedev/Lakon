// What the fifth trial's practice asked for.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { checks, clean, found, one, scratch, serving } from './behaviour-support.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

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
`;

const client = (name: string, text: string): string => {
  const result = clean(text);
  checks.set(name, result.files);
  return result.files.get('Main.tsx')!;
};

const POLLS = `${HEAD}
type Option
  id: Id
  day: Date
  note: Text?
  price: Money min 0.01

type Result
  id: Id
  day: Date
  note: Text?
  price: Money min 0.01
  yes: Number
  mine: yes | maybe | no?

type Detail
  title: Text
  options: [Result]

type Outer
  inner: Detail

type Wrapped
  id: Id
  title: Text
  inner: Detail?

table options: Option
table saved: Wrapped

api POST /options
  allow signedIn
  input day: Date
  add option: Option = {day: day, price: 2}
  return option

api GET /direct
  allow signedIn
  let results = o in options sort o.day: {id: o.id, day: o.day, note: o.note, price: o.price, yes: 1, mine: none}
  return {title: "T", options: results} as Detail

api GET /deeper
  allow signedIn
  let results = o in options: {id: o.id, day: o.day, note: o.note, price: o.price, yes: 1, mine: maybe}
  let detail = {title: "T", options: results}
  return {inner: detail} as Outer

api GET /entry
  allow signedIn
  let results = o in options: {id: o.id, day: o.day, note: o.note, price: o.price, yes: 1, mine: none}
  let detail = {title: "T", options: results}
  return {at: detail as Detail}

api POST /save
  allow signedIn
  let results = o in options: {id: o.id, day: o.day, note: o.note, price: o.price, yes: 1, mine: none}
  add one: Wrapped = {title: "x", inner: {title: "T", options: results}}
  return one

screen Main
  text "x"
`;

test('a list built with `let`, nested in an object, fits the type by its fields', async () => {
  await run('v12_nested', POLLS, async (call) => {
    assert.equal((await call('POST', '/options', { day: '2027-03-01' }, 'member')).status, 200);
    for (const path of ['/direct', '/deeper', '/entry']) {
      const reply = await call('GET', path, undefined, 'member');
      assert.equal(reply.status, 200, path);
    }
    const reply = await call('GET', '/direct', undefined, 'member');
    assert.deepEqual(Object.keys(reply.body.options[0]).sort(), ['day', 'id', 'mine', 'note', 'price', 'yes']);
    assert.equal((await call('POST', '/save', {}, 'member')).status, 200);
  });
});

test('a nested object with a field more, less or other is still refused, and the message names it', () => {
  const bad = (from: string, to: string) => POLLS.replace(from, to).replace('return {title: "T", options: results} as Detail', 'return {title: "T", options: results} as Detail #!');
  const direct = 'return {title: "T", options: results} as Detail';
  const start = 'let results = o in options sort o.day: {id: o.id, day: o.day, note: o.note, price: o.price, yes: 1, mine: none}';
  one(bad(start, start.replace('yes: 1', 'yes: 1, extra: 2')), 'type-mismatch', /extra/);
  one(bad(start, start.replace('yes: 1, ', '')), 'type-mismatch', /yes/);
  one(bad(start, start.replace('yes: 1', 'yes: "a"')), 'type-mismatch', /yes/);
  one(bad(start, start.replace('day: o.day', 'day: o.note')), 'type-mismatch', /day/);
  assert.ok(direct);
});

test('`unique(x.field in list)` is read as `unique(x in list: x.field)`', async () => {
  const text = (value: string) => `${HEAD}
type Release
  id: Id
  day: Date
  open: Bool

table releases: Release

api GET /days
  allow signedIn
  return {days: ${value}}

screen Main
  text "x"
`;
  checks.set('v12_unique', clean(text('unique(r.day in releases)')).files);
  clean(text('unique(r.day in releases where r.open)'));
  assert.equal(clean(text('unique(r.day in releases)')).server.get('api.ts'), clean(text('unique(r in releases: r.day)')).server.get('api.ts'));
  // With `:` it would say what each item is twice over.
  assert.match(found(text('unique(r.day in releases: r.day)')).join(), /unique/);
});

const LIMITS = `${HEAD}
type Line
  id: Id
  price: Money min 0.10 max 10000
  n: Number min 0.5

table lines: Line

api POST /lines
  allow signedIn
  input price: Money
  input n: Number
  add line: Line = {price: price, n: n}
  return line

screen Main
  form "Add" -> POST /lines
    field price: Money "Price"
    field n: Number "N"
`;

test('a money limit is written as money, on both sides', async () => {
  const made = client('v12_limits', LIMITS);
  assert.match(made, /minMoney\(0\.10\), maxMoney\(10000\)/);
  assert.match(made, /minNumber\(0\.5\)/);
  await run('v12_limits', LIMITS, async (call) => {
    const low = await call('POST', '/lines', { price: 0.05, n: 0.1 }, 'member');
    assert.equal(low.status, 400);
    assert.match(JSON.stringify(low.body), /Must be at least £0\.10/);
    assert.match(JSON.stringify(low.body), /Must be at least 0\.5/);
    const high = await call('POST', '/lines', { price: 10001, n: 1 }, 'member');
    assert.match(JSON.stringify(high.body), /Must be at most £10,000\.00/);
  });
  await run('v12_euros', LIMITS.replace('  users people: Person', '  users people: Person\n  currency EUR'), async (call) => {
    const low = await call('POST', '/lines', { price: 0.05, n: 1 }, 'member');
    assert.match(JSON.stringify(low.body), /Must be at least €0\.10/);
  });
});

const ANSWERS = `${HEAD}
type Option
  id: Id
  name: Text

type Answer
  id: Id
  option: Id
  person: Id
  value: yes | maybe | no
  count: Number? whole min 0

type OptionView
  id: Id
  name: Text
  mine: yes | maybe | no?
  count: Number?

type NewAnswer
  optionId: Id
  value: yes | maybe | no
  count: Number?

table options: Option
table given: Answer

api POST /options
  allow admin
  input name: Text
  add option: Option = {name: name}
  return option

api GET /options
  allow signedIn
  return o in options sort o.name: {id: o.id, name: o.name, mine: first(a in given where a.option == o.id and a.person == user.id: a.value), count: first(a in given where a.option == o.id and a.person == user.id: a.count)} as OptionView

api POST /answers
  allow signedIn
  input answers: [NewAnswer]
  for a in answers
    add answer: Answer = {option: a.optionId, person: user.id, value: a.value, count: a.count}
  return {n: count(answers)}

screen Main
  data options: [OptionView] = GET /options
  form "Save" -> POST /answers
    rows answers from o in options: "{o.name}"
      field optionId: Id = o.id
      field value: yes | maybe | no "Answer" = o.mine
      field count: Number? "How many" = o.count
`;

test('`rows ... from` is one row for each item, keyed by its id, with no adding or removing', async () => {
  const made = client('v12_answers', ANSWERS);
  assert.match(made, /keyed=\{\['answers'\]\}/);
  assert.match(made, /\$key: o\.id, optionId: o\.id/);
  assert.match(made, /<ItemRows/);
  assert.doesNotMatch(made, /label="[^"]*"[^>]*cell\('optionId'\)/);
  await run('v12_answers', ANSWERS, async (call) => {
    assert.equal((await call('POST', '/answers', { answers: [] }, 'member')).status, 200);
  });
});

test('a group title above fixed rows keeps each item title and id', () => {
  const made = client('titled_answers', ANSWERS.replace('rows answers from', 'rows answers "Answers" from'));
  assert.match(made, /<Section title="Answers">\s*<ItemRows/);
  assert.match(made, /title: `\$\{o\.name\}`/);
  assert.match(made, /\$key: o.id, optionId: o.id/);
  assert.doesNotMatch(made, /addLabel=|removeLabel=/);
});

test('`rows ... from` is refused where it could not work', () => {
  const bad = (from: string, to: string) => ANSWERS.replace(from, `${to} #!`);
  one(bad('rows answers from o in options: "{o.name}"', 'rows answers from o in options: "{o.name}" min 1'), 'bad-field-rule', /one row for each/i);
  one(bad('rows answers from o in options: "{o.name}"', 'rows answers "Answers" from o in options'), 'syntax', /what to show for each item/);
  one(bad('field value: yes | maybe | no "Answer" = o.mine', 'field value: yes | maybe | no "Answer" = o.name'), 'bad-assign', /value/);
  one(bad('field optionId: Id = o.id', 'field optionId: Id'), 'syntax', /label/);
  // The title in quotes can only be the title, so the `:` may be left out.
  clean(ANSWERS.replace('o in options: "{o.name}"', 'o in options "{o.name}"'));
  // An id in a row of an item is never something to type.
  assert.ok(found(ANSWERS.replace('field optionId: Id = o.id', 'field optionId: Id "Option" = o.id')).some((d) => d.includes('leave out the label')));
  // Without the item's id the api cannot tell the rows apart.
  one(ANSWERS.replace('      field optionId: Id = o.id\n', '').replace('rows answers from', 'rows answers from').replace('o in options: "{o.name}"', 'o in options: "{o.name}" #!'), 'api-mismatch', /field optionId: Id = o\.id/);
});

test('rows typed by the person, sent to a type that names an item, say to write `rows ... from`', () => {
  const typed = ANSWERS.replace('rows answers from o in options: "{o.name}"', 'rows answers "Answer" #!').replace('      field optionId: Id = o.id\n', '').replace(' = o.mine', '').replace(' = o.count', '');
  one(typed, 'api-mismatch', /rows answers from o in/);
});

test('what these programs generate type-checks', () => {
  client('v12_fixture', readFileSync(new URL('./fixtures/v12.lakon', import.meta.url), 'utf8'));
  const shared = sharedRuntime(scratch);
  for (const [name, server] of servers) writeServer(`${scratch}/typed_${name}`, shared, server);
  typecheckServers(scratch, [...servers.keys()].map((name) => `typed_${name}`));
  typecheck(checks);
});
