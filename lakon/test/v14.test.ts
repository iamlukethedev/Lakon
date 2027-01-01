// What several models wrote alike and was refused, though it had one meaning.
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
  name: Text
  email: Email
  role: admin | member

table people: Person

type Note
  id: Id
  owner: Text
  text: Text max 5
  extra: Text?

table notes: Note

`;
const SCREEN = `
screen Main
  text "a"
`;
const typed = () => typecheck(checks);

test('`require ... else 404`, 403 use defaults and explicit 400 and 409 messages are preserved', async () => {
  await serving('plain', `${HEAD}
api POST /x
  allow signedIn
  input n: Number
  require n != 1 else 404
  require n != 2 else 403
  require n != 3 else 400 "Three" when n > 0
  require n != 4 else "Four"
  return n
${SCREEN}`, async (call) => {
    const said = async (n: number) => {
      const reply = await call('POST', '/x', { n }, 'member');
      return [reply.status, (reply.body as { error?: string }).error];
    };
    assert.deepEqual(await said(1), [404, 'Not found']);
    assert.deepEqual(await said(2), [403, 'You may not do this']);
    assert.deepEqual(await said(3), [400, 'Three']);
    assert.deepEqual(await said(4), [409, 'Four']);
  });
  for (const status of ['', ' 400 invalid', ' 409 conflict']) {
    one(`${HEAD}
api POST /x
  allow signedIn
  require today > today else${status} #!
${SCREEN}`, 'syntax', /message/);
  }
});

const ACCOUNT = `${HEAD}
type Row
  id: Id
  text: Text

type Mine
  id: Id?
  owner: Text?
  rows: [Row]?

table rows: Row

api GET /account
  allow signedIn
  let note = first(n in notes where n.owner == "{user.id}")
  return {} as Mine when note == none
  return {id: note.id, owner: note.owner, rows: r in rows: r as Row} as Mine

api GET /plain
  allow signedIn
  let note = first(n in notes where n.owner == "{user.id}")
  return {} when note == none
  return {id: note.id, owner: note.owner, rows: rows}

api POST /mine
  allow signedIn
  add note: Note = {owner: "{user.id}", text: "hi"}

screen Main
  data mine: Mine = GET /account
  data other: Mine = GET /plain
  text "No account" when mine.id == none
  text mine.owner ?? "nobody"
  list r in mine.rows
    text r.text
    empty "No rows"
`;

test('`return {}` is an empty reply where every field is optional, and the screen reads none', async () => {
  clean(ACCOUNT);
  await serving('empty', ACCOUNT, async (call) => {
    assert.deepEqual((await call('GET', '/account', undefined, 'member')).body, { id: null, owner: null, rows: null });
    assert.deepEqual((await call('GET', '/plain', undefined, 'member')).body, { id: null, owner: null, rows: null });
    await call('POST', '/mine', {}, 'member');
    assert.equal(typeof (await call('GET', '/account', undefined, 'member')).body.id, 'string');
  });
  const said = found(`${HEAD}
type Mine
  id: Id
  owner: Text?

api GET /account
  allow signedIn
  let note = first(n in notes)
  return {} as Mine when note == none
  return note as Mine
${SCREEN}`);
  assert.ok(said.length === 1 && /every field of `Mine` has to be optional, and `id` is not/.test(said[0]!), said.join('\n'));
});

test('a typed return and an all-`none` one are one kind of value', () => {
  clean(`${HEAD}
type Mine
  id: Id?
  rows: [Text]?

api GET /account
  allow signedIn
  let note = first(n in notes)
  return {id: none, rows: none} when note == none
  return {id: note.id, rows: ["a"]}

screen Main
  data mine: Mine = GET /account
  text mine.id ?? "a"
`);
});

test('`as Type` is read on a `let`, before `when`, and inside lists and objects', async () => {
  await serving('casts', `${HEAD}
type Short
  id: Id
  text: Text

type Page
  first: Short?
  rows: [Short]
  count: Number

api POST /notes
  allow signedIn
  add note: Note = {owner: "secret", text: "hi"}
  return note as Short when note.text == "hi"
  return note as Short

api GET /page
  allow signedIn
  let rows = n in notes sort n.text: {id: n.id, text: n.text} as Short
  let same = n in notes where n.text != "" as Short
  let top = first(notes) as Short
  return {first: top, rows: same, count: count(rows)} as Page when count(rows) == 0
  return {first: {id: "x", text: "y"} as Short, rows: rows, count: count(rows)} as Page

api GET /nested
  allow signedIn
  return {rows: n in notes: n as Short, all: notes as Short}
${SCREEN}`, async (call) => {
    // Nothing to cast yet.
    assert.deepEqual((await call('GET', '/page', undefined, 'member')).body, { first: null, rows: [], count: 0 });
    const made = (await call('POST', '/notes', {}, 'member')).body as object;
    assert.deepEqual(Object.keys(made).sort(), ['id', 'text']);
    for (const path of ['/page', '/nested']) {
      const reply = JSON.stringify((await call('GET', path, undefined, 'member')).body);
      assert.ok(reply.includes('"hi"') && !reply.includes('secret'), reply);
    }
  });
});

test('a screen reads the signed-in person\'s own name and email, and nothing else of the row', async () => {
  const made = clean(`${HEAD}
screen Main
  text "{user.name} {user.email}"
  form "Save" -> POST /x
    field email: Email "Email" = user.email
    field name: Text "Name" = user.name

api POST /x
  allow signedIn
  input email: Email
  input name: Text
`);
  assert.match(made.files.get('Main.tsx')!, /useUser\(\['admin', 'member'\], true\)/);
  assert.match(made.server.get('main.ts')!, /users: \{ table: [^}]*name: 'name' \}/);
  one(`${HEAD}
screen Main
  text "{user.team}" #!
`, 'unknown-field', /\.email.*\.name/);
});

test('an input named like a table says which to rename, and that the request\'s name stays', () => {
  one(`${HEAD}
api POST /x
  allow signedIn
  input notes: [Text] #!
  return count(notes)
${SCREEN}`, 'duplicate-name', /Rename the table.*keep this input/);
});

test('a `list` of what may be `none` shows as empty', () => {
  const made = clean(`${HEAD}
type Page
  rows: [Text]?

api GET /page
  allow signedIn
  return {rows: none} as Page

screen Main
  data a: Page = GET /page
  data b: Page = GET /page
  let both = a.rows if count(people) == 0 else b.rows
  list r in a.rows
    text r
    empty "None"
  list r in both sort r
    text r
`.replace('count(people) == 0', 'today > today'));
  assert.match(made.files.get('Main.tsx')!, /\?\? \[\]/);
});

test('`column` with an action says what to write instead', () => {
  one(`${HEAD}
screen Main
  column when user.role == admin -> go Main #!
    text "a"
`, 'bad-action', /list .* -> go/);
});

test('an input passed to a flow keeps the limits of the fields the flow stores it in', async () => {
  await serving('flowed', `${HEAD}
flow keep(text: Text, more: Text)
  add note: Note = {owner: "o", text: text}
  run later(more)

flow later(more: Text)
  add note: Note = {owner: "o", text: more}

api POST /x
  allow signedIn
  input text: Text?
  input more: Text
  run keep(text ?? "", more)
${SCREEN}`, async (call) => {
    for (const body of [{ text: 'abcdef', more: 'a' }, { more: 'abcdef' }]) assert.equal((await call('POST', '/x', body, 'member')).status, 400, JSON.stringify(body));
    assert.equal((await call('POST', '/x', { more: 'abc' }, 'member')).status, 204);
  });
});


test('limits follow an input through a cast `let`, and through the items a flow goes over', async () => {
  await serving('followed', `${HEAD}
type Line
  text: Text

flow keep(text: Text)
  add note: Note = {owner: "o", text: text}

api POST /x
  allow signedIn
  input lines: [Line]
  let kept = l in lines: {text: l.text} as Line
  for l in kept
    add note: Note = {owner: "o", text: l.text}

api POST /y
  allow signedIn
  input lines: [Line]
  for l in lines
    run keep(l.text)
${SCREEN}`, async (call) => {
    for (const path of ['/x', '/y']) {
      assert.equal((await call('POST', path, { lines: [{ text: 'abcdef' }] }, 'member')).status, 400, path);
      assert.equal((await call('POST', path, { lines: [{ text: 'abc' }] }, 'member')).status, 204, path);
    }
  });
});

test('a cast of one of several values never sends the others whole', () => {
  const api = (value: string) => `${HEAD}
type Short
  id: Id
  text: Text

api GET /x
  allow signedIn
  load a: Note = "1"
  load b: Note = "2"
  return ${value}
${SCREEN}`;
  const short = '{id: a.id, text: a.text, owner: a.owner}';
  for (const value of [
    'a if a.text == "x" else b as Short', '{rows: [a, b as Short]}', 'a as Short if a.text == "x" else b',
    `${short} if a.text == "x" else b as Short`, `{first: ${short} if a.text == "x" else b as Short}`, `{rows: [${short}, b as Short]}`,
  ]) {
    assert.notDeepEqual(found(api(value)), [], value);
  }
  clean(api('(a if a.text == "x" else b) as Short'));
  clean(api('a as Short if a.text == "x" else b as Short'));
});

test('`{}` is no reply where the other returns give a list or a number', () => {
  for (const value of ['count(notes)', 'notes']) {
    one(`${HEAD}
api GET /x
  allow signedIn
  return {} when count(notes) == 0 #!
  return ${value}
${SCREEN}`, 'type-mismatch', /gives an object|same kind/);
  }
  clean(`${HEAD}
api GET /x
  allow signedIn
  return {}
${SCREEN}`);
});

test('`user.name` on a screen is typed as the field is', () => {
  for (const [kind, shown] of [['Text', 'text user.name'], ['Text?', 'text "No name" when user.name == none\n  text user.name ?? "-"']] as const) {
    const made = clean(`${HEAD.replace('  name: Text\n', `  name: ${kind}\n`)}
screen Main
  ${shown}
  form "Save" -> POST /x {name: user.name ?? "-", email: user.email}
    field other: Text? "Other"
  form "Rename" -> POST /y
    field name: ${kind} "Name" = user.name
  button "Send" -> POST /y {name: user.name}

api POST /x
  allow signedIn
  input name: Text
  input email: Email
  input other: Text?

api POST /y
  allow signedIn
  input name: ${kind}
`);
    checks.set(`named_${kind.length}`, made.files);
  }
});

test('what these programs generate type-checks', () => {
  typecheckServers(scratch, ['plain', 'empty', 'casts', 'flowed', 'followed']);
  typed();
});

test('a `none` in one side of `if else` is reported on that side', () => {
  one(`${HEAD}
type Sum
  text: Text?

api POST /x
  allow signedIn
  input sum: Sum
  add note: Note = {owner: "o", text: "a" if count(notes) > 0 else sum.text} #!
${SCREEN}`, 'maybe-none', /`sum\.text` can be `none`/);
});
