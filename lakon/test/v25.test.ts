// 0.7.0: what a screen that asks again on its own needs of the generated code.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../src/compile.ts';
import { typecheck } from './support.ts';

const source = `app "Trips"
  home Home

type Line
  due: Date

type Stock
  due: Date
  id: Id

type Trip
  id: Id
  name: Text
  due: Date
  version: Number

table trips: Trip
table stocks: Stock

screen Home
  list t in trips -> go Edit(t.id)
    text t.name
  data trips = GET /trips
  state trip: Id
  pick trip "Trip" from t in trips: t.name

screen Stocks
  data stocks = GET /stocks
  form "Save" -> POST /stocks
    rows items from s in stocks: "Item"
      field due: Date "Expires" typed "MM/YYYY" = s.due

screen Each
  data trips = GET /trips
  list t in trips
    text t.name
    form "Keep" -> POST /trips/{t.id}/keep
      field version: Number = t.version

screen All
  data trips = GET /trips
  form "Keep all" -> POST /stocks
    rows items from t in trips: "{t.name}"
      field due: Date = t.due

screen Edit(id: Id)
  data trip = GET /trips/{id}
  form "Save" -> POST /trips/{id}
    field name: Text "Name" = trip.name
    field due: Date "Expires" typed "MM/YYYY" = trip.due
    field version: Number = trip.version
  form "Keep" -> POST /trips/{trip.id}/keep {version: trip.version}
  form "Rename" -> POST /trips/{trip.id}
    field name: Text "Name" = trip.name
    field due: Date "Expires" typed "MM/YYYY" = trip.due
    field version: Number "Version" = trip.version

api GET /stocks
  allow anyone
  return s in stocks

api POST /stocks
  allow anyone
  input items: [Line]
  return {ok: true}

api GET /trips
  allow anyone
  return t in trips

api GET /trips/{id}
  allow anyone
  load trip: Trip = id
  return trip

api POST /trips/{id}
  allow anyone
  input name: Text
  input due: Date
  input version: Number
  load trip: Trip = id
  require trip.version == version else "This trip has changed. Please reload."
  set trip.name = name
  set trip.due = due
  return trip

api POST /trips/{id}/keep
  allow anyone
  input version: Number
  load trip: Trip = id
  require trip.version == version else "This trip has changed. Please reload."
  return trip
`;

const built = () => {
  const made = compile([{ file: 'app.lakon', text: source }]);
  assert.deepEqual(made.diagnostics, []);
  return made.files;
};

test('a form says what loaded data it sends unseen, and only then', () => {
  const edit = built().get('Edit.tsx')!;
  const forms = edit.split('<FormBlock').slice(1);
  assert.match(forms[0]!, /holds=\{\[trip\]\}/);
  assert.match(forms[1]!, /holds=\{\[trip\]\}/);
  // Everything it sends is in a box, and an `id` stays what it is.
  assert.doesNotMatch(forms[2]!, /holds=/);
});

test('so does a form in a list, and rows with a hidden value', () => {
  assert.match(built().get('Each.tsx')!, /holds=\{\[trips\]\}/);
  assert.match(built().get('All.tsx')!, /holds=\{\[trips\]\}/);
});

test('a month that is not typed over is sent as the day that is stored', () => {
  assert.match(built().get('Edit.tsx')!, /due: typedDay\(f\.due, 'MM\/YYYY', trip\.due\)/);
});

test('in a row, the row holds the stored day, and it all type-checks', () => {
  const files = built();
  assert.match(files.get('Stocks.tsx')!, /due\$was: s\.due/);
  assert.match(files.get('Stocks.tsx')!, /typedDay\(row\.due, 'MM\/YYYY', row\.due\$was\)/);
  typecheck(new Map([['v25', files]]));
});

test('a pick keeps what it shows', () => {
  assert.match(built().get('Home.tsx')!, /= usePickedId\(/);
});

test('a kept form inside a guard binds the name of its conditional data', () => {
  const text = source.replace(/  data trip = GET \/trips\/\{id\}[\s\S]*?\napi GET \/stocks/, `  data other = GET /trips/{id}
  data trip = GET /trips/{id} when other.version > 0
  section "Details" when trip != none and trip.version > 0
    form "Keep" -> POST /trips/{id}/keep
      field version: Number = trip.version

api GET /stocks`);
  const made = compile([{ file: 'app.lakon', text }]);
  assert.deepEqual(made.diagnostics, []);
  assert.match(made.files.get('Edit.tsx')!, /\{\(\[trip\]\) =>/);
  typecheck(new Map([['kept', made.files]]));
});

test('a nested condition waits for its earlier query only on the branch that uses it', () => {
  const text = source.replace(/  data trip = GET \/trips\/\{id\}[\s\S]*?\napi GET \/stocks/, `  data other = GET /trips/{id}
  data trip = GET /trips/{id} when id != "" and other.version > 0 and other.name != ""
  text trip.name when trip != none

api GET /stocks`);
  const made = compile([{ file: 'app.lakon', text }]);
  assert.deepEqual(made.diagnostics, []);
  typecheck(new Map([['nested', made.files]]));
});

test('an edit inside a reply list keeps the list stable without holding a separate clock', () => {
  const page = source.replace('  data trips = GET /trips\n  list t in trips', '  data board = GET /board\n  list t in board.trips') + `
api GET /board
  allow anyone
  return {clock: 1, trips: trips}
`;
  for (const [version, expected] of [['t.version', /holds=\{\[board\.trips\]\}/], ['board.clock', /holds=\{\[board\]\}/]] as const) {
    const text = page.replace('field version: Number = t.version', 'field version: Number = ' + version);
    const result = compile([{ file: 'app.lakon', text }]);
    assert.deepEqual(result.diagnostics, []);
    assert.match(result.files.get('Each.tsx')!, expected);
  }
  const parentId = page.replace('clock: 1', 'id: id, clock: 1')
    .replace('GET /board', 'GET /board/{id}').replace('screen Each', 'screen Each(id: Id)')
    .replace('api GET /board', 'api GET /board/{id}').replace('POST /trips/{t.id}/keep', 'POST /trips/{board.id}/keep');
  const result = compile([{ file: 'app.lakon', text: parentId }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.files.get('Each.tsx')!, /holds=\{\[board\]\}/);
});

test('a picker holds its options but lets unrelated saved values refresh', () => {
  const page = source.replace('  data trips = GET /trips\n  list t in trips', '  data board = GET /board\n  list t in board.trips')
    .replace('      field version: Number = t.version', '      field destination: Id "Destination" from d in board.options: d.name required\n      field version: Number = 1')
    .replace('api POST /trips/{id}/keep', 'api POST /trips/{id}/keep\n  input destination: Id?') + `
api GET /board
  allow anyone
  return {clock: 1, trips: trips, options: trips}
`;
  for (const [version, holds] of [['1', 'board.options'], ['board.clock', 'board'], ['t.version', 'board']] as const) {
    const text = page.replace('field version: Number = 1', 'field version: Number = ' + version);
    const result = compile([{ file: 'app.lakon', text }]);
    assert.deepEqual(result.diagnostics, []);
    assert.ok(result.files.get('Each.tsx')!.includes('holds={[' + holds + ']}'), holds);
  }
});

test('a revision-only write in a stable row can poll without rebasing a draft', () => {
  const page = source.replace('  data trips = GET /trips\n  list t in trips', '  data board = GET /board\n  list t in board.trips where t.version > 0')
    .replace('    form "Keep" -> POST /trips/{t.id}/keep\n      field version: Number = t.version', '    form "Keep" -> POST /trips/{t.id}/keep {version: board.revision, reason: reason}\n      field reason: Text "Reason" required')
    .replace('api POST /trips/{id}/keep', 'api POST /trips/{id}/keep\n  input reason: Text?') + `
api GET /board
  allow anyone
  return {revision: 1, trips: trips}
`;
  const files = new Map<string, Map<string, string>>();
  for (const [name, change, snapshot] of [
    ['parent', page, true],
    ['row', page.replace('version: board.revision','version: t.version'), true],
    ['default', page.replace('Text "Reason" required', 'Text "Reason" = t.name required'), false],
    ['other', page.replace('reason: reason', 'reason: t.name'), false],
  ] as const) {
    const result = compile([{ file: 'app.lakon', text: change }]);
    assert.deepEqual(result.diagnostics, []);
    const code = result.files.get('Each.tsx')!;
    assert.equal(code.includes('snapshotSubmit'), snapshot, name);
    assert.match(code, /holds=/);
    files.set(name, result.files);
  }
  typecheck(files);
});
