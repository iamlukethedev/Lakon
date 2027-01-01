// The last of v0.3: answers of `require`, the `date` and `pick` inputs, times and the cap of `range`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import * as pure from '../../app/src/lakon/pure.ts';
import { checks, clean, one, serving } from './behaviour-support.ts';
import { root, typecheck } from './support.ts';

const BASE = `app "A"
  home Main
  users people: Person

type Person
  id: Id
  email: Email
  role: admin | member

table people: Person

type Court
  id: Id
  name: Text
  open: Bool

table courts: Court

api GET /courts
  allow anyone
  return courts

api GET /courts/{court}/day
  allow anyone
  input date: Date
  return c in courts where c.id != court

`;

const MAIN = `screen Main
  text "hi"
`;

test('`require` answers 409, or the status written before the message', async () => {
  const program = `${BASE}api POST /n
  allow anyone
  input n: Number
  require n != 1 else "one"
  require n != 2 else 400 "two"
  require n != 3 else 403 "three"
  require n != 4 else 404 "four {n}"
  require n != 5 else 409 "five"
  require n != 6 else 400 "six" when n > 0
  return range(1, n)

${MAIN}`;
  await serving('status', program, async (call) => {
    for (const [n, status, error] of [[1, 409, 'one'], [2, 400, 'two'], [3, 403, 'three'], [4, 404, 'four 4'], [5, 409, 'five'], [6, 400, 'six']] as const) {
      // Turned away, nobody is told which input it was.
      const body = status === 403 || status === 404 ? { error } : { error, fields: { n: error } };
      assert.deepEqual(await call('POST', '/n', { n }, 'member'), { status, body });
    }
    assert.equal((await call('POST', '/n', { n: 10_000 }, 'member')).body.length, 10_000);
    assert.deepEqual(await call('POST', '/n', { n: 10_001 }, 'member'), { status: 400, body: { error: 'range(1, 10001) is longer than 10000' } });
  });
  one(`${BASE}api POST /n
  allow anyone
  require false else 401 "no" #!

${MAIN}`, 'bad-status', /400 \(bad input\), 403/);
});

test('a `range` over its cap is an error, not a shorter list', () => {
  assert.equal(pure.rangeOf(1, 10_000).length, 10_000);
  assert.throws(() => pure.rangeOf(1, 10_001), /longer than 10000/);
  assert.deepEqual(pure.rangeOf(5, 1), []);
  one(`${BASE}screen Main
  list n in range(0, 10000) #!
    text "{n}"
`, 'bad-range', /at most 10000/);
  clean(`${BASE}screen Main
  list n in range(1, 10000)
    text "{n}"
`);
});

test('a flow whose `range` is over the cap fails, and the server goes on', async () => {
  const program = `${BASE}type Note
  id: Id
  n: Number

table notes: Note

flow count(n: Number)
  for i in range(1, n)
    add note: Note = {n: i}

api POST /go
  allow anyone
  input n: Number
  run count(n)

api GET /notes
  allow anyone
  return notes

${MAIN}`;
  await serving('flow-cap', program, async (call, pass) => {
    await call('POST', '/go', { n: 10_001 }, 'member');
    await pass(1000);
    await call('POST', '/go', { n: 2 }, 'member');
    await pass(1000);
    assert.equal((await call('GET', '/notes', undefined, 'member')).body.length, 2);
  });
});

test('`as time` shows two-digit hours, of a day with hours added too', async () => {
  const program = `${BASE}api GET /at
  allow anyone
  input h: Number
  let day = today
  return {at: (day + (h * 1h)) as time, midnight: (day + 0h) as time}

${MAIN}`;
  await serving('times', program, async (call) => {
    assert.deepEqual((await call('GET', '/at?h=9', undefined, 'member')).body, { at: '09:00', midnight: '00:00' });
  });
});

const COURTS = readFileSync(join(root, 'test/fixtures/v06.lakon'), 'utf8');

test('a screen with `pick` and `date` compiles to a client that type-checks', () => {
  const result = clean(COURTS);
  checks.set('v06', result.files);
});

test('picks that hang on picks, `let`s, titles, forms and actions all wait and type-check', () => {
  const result = clean(`app "A"
  home Main

type Site
  id: Id
  name: Text

type Room
  id: Id
  site: Id
  name: Text
  seats: Number

screen Main
  title "Room {room}"
  data sites: [Site] = GET /sites
  data rooms: [Room] = GET /rooms/{site}
  data seats: [Room] = GET /seats/{room}
  state room: Id
  state site: Id
  let open = s in sites where s.name != "" sort s.name
  let big = r in rooms where r.seats > 1
  let total = sum(r in big: r.seats)
  state note: Text = ""
  pick site "Site" from s in open: s.name
  pick room "Room" from r in big where r.site == site: "{r.name} of {total}"
  section "In {room}"
    text "{total} seats"
    button "First" -> set room = site then confirm "Sure {total}?" then POST /go {room: room, n: total} then toast "{room} {total}"
  list x in seats -> POST /go {room: room, n: total} then refresh then POST /go {room: x.id, n: total}
    text "{x.name} {site}"
  form "Send {total}" -> POST /go {room: room, n: n} then toast "{room}"
    field n: Number "Of {total}" = total max total
`);
  checks.set('v06_wait', result.files);
});

test('a state may go without a value only for a `pick` to give it one', () => {
  const screen = (lines: string) => `${BASE}screen Main
  data courts: [Court] = GET /courts
${lines}`;
  one(screen(`  state court: Id #!
  text "hi"
`), 'syntax', /starting value.*`pick`/s);
  one(screen(`  state name: Text #!
  text "hi"
`), 'syntax', /starting value/);
  one(screen(`  state court: Id #!
  list c in courts
    pick court "Court" from d in courts: d.name
`), 'syntax', /starting value|outside/);
  one(screen(`  state court: Id
  pick court "Court" from c in courts where c.id != court: c.name #!
`), 'bad-pick', /own list/);
  one(screen(`  state court: Text = ""
  pick court "Court" from c in courts: c.name #!
`), 'type-mismatch', /Id/);
  one(screen(`  state court: Id
  pick court "Court" from c in [1, 2]: c #!
`), 'bad-pick', /id: Id/);
  one(screen(`  state n: Number = 1
  date n "Day" #!
`), 'type-mismatch', /Date/);
  one(screen(`  form "Save" -> POST /book {court: "1", day: today}
    field court: Text "Court" from c in courts: c.name #!

api POST /book
  allow anyone
  input court: Id
  input day: Date
`), 'bad-field-type', /Id/);
});

test('the clients above type-check', () => typecheck(checks));

test('a pick can use data when its role condition implies the loading condition', () => {
  const source = BASE.replace('admin | member','admin | member | visitor') + `screen Main
  data courts = GET /courts when user.role != visitor
  state chosen: Id
  state filter: Id? = none
  column when user.role == admin
    pick chosen "Court" from c in courts where c.open: c.name
    pick filter "Filter" from c in courts: c.name
    text chosen
`;
  one(source.replace('== admin','== visitor').replace('c.open: c.name','c.open: c.name #!').replace('    pick filter "Filter" from c in courts: c.name',''), 'maybe-none', /courts/);
  typecheck(new Map([['rolePick', clean(source).files]]));
});

test('a picker needs a definite ID on every offered row', () => {
  const example = `app "Teams"
  home Main

type Team
  id: Id?
  name: Text

screen Main
  data teams: [Team] = GET /teams
  state team: Id
  pick team "Team" from t in teams: t.name #!
`;
  one(example, 'bad-pick', /where t.id != none/);
  const form = example.replace('  state team: Id\n  pick team', '  form "Choose" -> POST /choose\n    field team: Id');
  one(form, 'bad-pick', /where t.id != none/);
  const guarded = clean(example.replace('teams: t.name #!', 'teams where t.id != none: t.name') +
    '  form "Choose" -> POST /choose\n    field chosen: Id "Choose" from t in teams where t.id != none: t.name\n');
  typecheck(new Map([['guardedOptions', guarded.files]]));
});

test('one selected row can edit a screen pick drawn from shared options', () => {
  const source = `${BASE}screen Main
  data courts: [Court] = GET /courts
  state editing: Id? = none
  state chosen: Id
  list c in courts
    button "Edit" -> set editing = c.id then set chosen = c.id
    column when editing == c.id and c.open
      pick chosen "Court" from option in courts sort option.name: option.name
      button "Save" -> set editing = chosen
`;
  const swapped = source.replace('editing == c.id and c.open', 'c.open and c.id == editing');
  const files = clean(source).files;
  assert.match(files.get('Main.tsx')!, /usePickedId/);
  typecheck(new Map([['selectedRow', files], ['swapped', clean(swapped).files]]));
  for (const bad of [
    source.replace('editing == c.id and', 'editing == c.id or'),
    source.replace('sort option.name', 'where option.id != c.id'),
    source.replace('editing == c.id', 'editing != c.id'),
  ]) one(bad.replace('state chosen: Id', 'state chosen: Id #!'), 'syntax', /starting value/);
});

test('a form follows the picked record even when the list has not reloaded', () => {
  const program = `${BASE}api POST /courts/{court}
  allow anyone
  input name: Text
  input note: Text?
  return court

screen Main
  data courts: [Court] = GET /courts
  state chosen: Id
  let current = first(c in courts where c.id == chosen)
  let shown = current.name ?? ""
  pick chosen "Court" from c in courts: c.name
  form "Save" -> POST /courts/{chosen}
    field name: Text "Name" = shown
    field note: Text? "Note"
`;
  const files = clean(program).files;
  const screen = files.get('Main.tsx')!;
  assert.match(screen, /data=\{\[courts, chosen\$?\]\}/);
  assert.match(screen, /belongsTo=\{\{ name: current\$?\?\.id \}\}/);
  typecheck(new Map([['followChoice', files]]));
});
