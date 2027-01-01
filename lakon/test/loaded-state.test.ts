import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `app "Desk"
  home Home
type Profile
  revision: Number?
  visible: Bool
screen Home
  data profile: Profile = GET /profile
  state opened: Number? = profile.revision
  state visible: Bool = profile.visible
  toggle visible "Visible"
  text "{opened ?? 0}"
`;

test('state starts with the first loaded reply even when a value is missing', () => {
  const one = clean(source).files;
  const two = clean(source.replace('  state opened', '  data other: Profile = GET /other when false\n  state opened').replace('= profile.visible', '= other.visible ?? false')).files;
  assert.match(one.get('Home.tsx')!, /useLoadedState/);
  typecheck(new Map([['one', one], ['two', two]]));
});

test('local edits on a tab keep the original loaded state with them', () => {
  const mixed = source.replace('home Home', 'tabs Home, Desk').replace('= profile.visible', '= false') +
    'screen Desk\n  text "Desk"\n';
  const files = clean(mixed).files;
  assert.match(files.get('Home.tsx')!, /useVisitState<boolean>\(false\)/);
  typecheck(new Map([['mixed', files]]));
});

test('a request cannot wait for state that only starts after loading', () => {
  const errors = found(source.replace('GET /profile', 'GET /profile when visible').replace('= profile.visible', '= profile.visible ?? false'));
  assert.match(errors.join('\n'), /before loading/);
});

test('a save may send the revision captured on open without a second editable field', () => {
  const save = source + '  button "Save" -> POST /save {revision: opened}\n';
  assert.deepEqual(found(save), []);
  assert.match(found(save.replace('profile.revision', '2')).join(), /Nothing on this screen changes/);
});

const snapshot = `app "Library"
  home Books
type Book
  id: Id
  title: Text
screen Books(filter: Text?)
  data books: [Book] = GET /books when filter != none
  state opened: [Book] = books
  button "Reload" -> GET /books as latest then set opened = latest
  list book in opened
    text book.title
table catalogue: Book
api GET /books
  allow anyone
  return catalogue
`;

test('a screen can keep its first list of records and replace it on explicit reload', () => {
  const guarded = clean(snapshot).files;
  assert.match(guarded.get('Books.tsx')!, /books \?\? \[\]/);
  const ordinary = clean(snapshot.replace(' when filter != none', '')).files;
  typecheck(new Map([['guardedSnapshot', guarded], ['snapshot', ordinary]]));
  assert.match(found(snapshot.replace('data books: [Book]', 'data books: [Book]?')).join(), /none/);
  clean(snapshot.replace('[Book] = books', '[Book] = []'));
  assert.match(found(snapshot.replace('[Book] = books', '[Book] = [1]')).join(), /bad-state-type/);
});

test('a screen may choose between saved records and live rows with exactly the same fields', () => {
  const program = snapshot
    .replace('books: [Book] = GET /books when filter != none', 'books = GET /books')
    .replace('return catalogue', 'return b in catalogue: {id: b.id, title: b.title}')
    .replace('  list book in opened', '  let shown = opened if filter != none else books\n  list book in shown');
  const reversed = program.replace('opened if filter != none else books', 'books if filter == none else opened');
  typecheck(new Map([['saved', clean(program).files], ['live', clean(reversed).files]]));
  assert.match(found(program.replace('title: b.title}', 'title: b.title, extra: 7}')).join(), /same fields/);
});

test('a list of records can come from a field in the first reply', () => {
  const nested = snapshot
    .replace('books: [Book] = GET /books when filter != none', 'page = GET /books')
    .replace('[Book] = books', '[Book] = page.books')
    .replace('set opened = latest', 'set opened = latest.books')
    .replace('return catalogue', 'return {books: catalogue}');
  typecheck(new Map([['nested', clean(nested).files]]));
  const guarded = nested.replace('page = GET /books', 'page = GET /books when filter != none');
  const files = clean(guarded).files;
  assert.match(files.get('Books.tsx')!, /page\?\.books \?\? \[\]/);
  typecheck(new Map([['conditionalPage', files]]));
  const optional = guarded.replace('books: catalogue', 'books: catalogue if count(catalogue) > 0 else none')
    .replace('set opened = latest.books', 'set opened = latest.books ?? []');
  assert.match(found(optional).join(), /maybe-none/);
});

test('a record list can remember selected fields of the first response', () => {
  const projected = snapshot
    .replace('type Book', 'type Mark\n  id: Id\n  name: Text\ntype Book')
    .replace('[Book] = books', '[Mark] = b in books: {id: b.id, name: b.title}')
    .replace('set opened = latest', 'set opened = b in latest: {id: b.id, name: b.title}')
    .replace('text book.title', 'text book.name');
  const files = clean(projected).files;
  typecheck(new Map([['mapped', files], ['always', clean(projected.replace(' when filter != none', '')).files]]));
  // A query over a missing list has no rows. Each row still needs every required field.
  const optional = clean(projected.replace('data books: [Book]', 'data books: [Book]?')).files;
  assert.match(optional.get('Books.tsx')!, /return \(books \?\? \[\]\)\.map/);
  assert.match(found(projected.replace('name: b.title', 'name: none')).join(), /none/);
});

test('a named condition on a screen keeps the fixed parameter that allowed a load', () => {
  const program = `app "Shelf"
  home Books
type Page
  revision: Number
screen Books(id: Id?)
  data page: Page = GET /books/{id} when id != none
  state seen: Number = page.revision ?? 0
  let changed = id != none and page.revision != seen
  card when changed
    button "Reload" -> set seen = page.revision then refresh
`;
  typecheck(new Map([['namedCondition', clean(program).files]]));
  for (const invalid of [
    program.replace('id != none and page.revision != seen', 'id == none or page.revision != seen'),
    program.replace('when id != none', 'when id != none and id == none'),
    program.replace('page: Page =', 'page: Page? =').replace('and page.revision != seen', 'and seen > 0'),
  ]) assert.match(found(invalid).join(), /maybe-none/);
});

test('a parameter test cannot fill a different form field with the same name', () => {
  const text = `screen Books(n: Number?)
  let here = n != none
  card when here
    form "Submit" -> POST /foo then go Next(n)
      field n: Number? "N"
screen Next(x: Number)
  text x
`;
  for (const guard of ['here', 'n != none', 'true']) {
    assert.match(found(text.replace('card when here', 'card when ' + guard)).join(), /maybe-none/, guard);
  }
  clean(text.replace('field n:', 'field other:'));
});

test('a test on a form field cannot imply a request with a matching parameter ran', () => {
  const text = `type Page
  revision: Number
screen Books(n: Number?)
  data page: Page = GET /books/{n} when n != none
  let here = n != none
  form "Submit" -> POST /foo then go Next(page.revision if n != none else 0)
    field n: Number? "N"
screen Next(x: Number)
  text x
`;
  assert.match(found(text).join(), /maybe-none/);
  clean(text.replace('if n != none', 'if here'));
});

test('a name for the same signed-in roles preserves a conditional load', () => {
  const program = `app "Store"
  home Home
  users people: Person
type Person
  id: Id
  username: Text
  password: Password
  role: admin | staff | guest
type Stock
  quantity: Number
screen Home
  data stock: Stock = GET /stock when user.role in [admin, staff]
  let manages = user.role in [admin, staff]
  card when manages
    button "Count" -> go Count(stock.quantity)
screen Count(n: Number)
  text n
`;
  const single = program.replace('let manages = user.role in [admin, staff]', 'let manages = user.role == staff');
  const direct = program.replace('card when manages', 'card when user.role == admin');
  typecheck(new Map([['roles', clean(program).files], ['single', clean(single).files], ['direct', clean(direct).files]]));
  const either = direct.replace('in [admin, staff]', '== admin or user.role == staff');
  const staff = either.replace('card when user.role == admin', 'card when user.role == staff');
  typecheck(new Map([['eitherAdmin', clean(either).files], ['eitherStaff', clean(staff).files]]));
  for (const unsafe of [
    either.replace('card when user.role == admin', 'card when user.role == guest'),
    either.replace('stock: Stock =', 'stock: Stock? ='),
    either.replace('user.role == admin or user.role == staff', '(user.role == admin or user.role == staff) and false'),
    either.replace('== admin or user.role == staff', '== admin and false or user.role == staff'),
  ]) assert.match(found(unsafe).join(), /maybe-none/);
  assert.match(found(direct.replace('== admin', '== guest')).join(), /maybe-none/);
  assert.match(found(direct.replace('stock: Stock =', 'stock: Stock? =')).join(), /maybe-none/);
  assert.match(found(direct.replace('in [admin, staff]', 'in [admin, staff] and false')).join(), /maybe-none/);
  assert.match(found(program.replace('manages = user.role in [admin, staff]', 'manages = user.role in [staff, guest]')).join(), /maybe-none/);
  assert.match(found(program.replace('stock: Stock =', 'stock: Stock? =')).join(), /maybe-none/);
});

test('a preview can start empty, accept returned records and be cleared', () => {
  const preview = snapshot.replace('  data books: [Book] = GET /books when filter != none\n', '')
    .replace('[Book] = books', '[Book] = []')
    .replace('  list book in opened', '  button "Clear" -> set opened = []\n  list book in opened');
  const files = clean(preview).files;
  typecheck(new Map([['preview', files]]));
  assert.match(found(preview.replace('set opened = latest', 'set opened = [1]')).join(), /bad-assign/);
});

test('a successful GET action refreshes the screen data before using its new selection', () => {
  const home = clean(snapshot).files.get('Books.tsx')!;
  assert.match(home, /await api<[^]*?await screenData\.refresh\(\);[^]*?setOpened\(/);
  const explicit = clean(snapshot.replace('then set opened', 'then refresh then set opened')).files.get('Books.tsx')!;
  assert.equal(explicit.match(/await screenData\.refresh\(\);/g)?.length, 1);
});

test('opening the same detail again starts with fresh values, without another back step', () => {
  const program = snapshot.replace('GET /books as latest then set opened = latest', 'go Books(filter)')
    .replace('  list book in opened', '  button "Clear" -> set opened = []\n  list book in opened');
  const files = clean(program).files;
  assert.match(files.get('Books.tsx')!, /navigation\.replace\('Books'/);
  const tab = clean(program.replace('home Books', 'tabs Books, More') + '\nscreen More\n  text "More"\n').files;
  assert.doesNotMatch(tab.get('Books.tsx')!, /navigation\.replace/);
  typecheck(new Map([['self', files], ['tab', tab]]));
});

test('a selection keeps its visible label and submitted id together during a live update', () => {
  const program = `app "Visits"
  home Home
type Slot
  id: Id
  label: Text
table slots: Slot
screen Home
  data options = GET /slots
  form "Request" -> POST /request
    field slot: Id "Slot" from item in options: item.label required
    field quantity: Number "Quantity" required
api GET /slots
  allow anyone
  return slots
api POST /request
  allow anyone
  input slot: Id
  input quantity: Number
  require any(s in slots where s.id == slot) else "Slot closed"
  return true
`;
  const files = clean(program).files;
  assert.match(files.get('Home.tsx')!, /holds=\{\[options\]\}/);
  typecheck(new Map([['selection', files]]));
});

test('a state can remember a field of a row named before it was opened', () => {
  const program = `app "Library"
  home Home
type Book
  id: Id
  revision: Number
table books: Book
screen Home
  data catalogue = GET /books
  let current = first(b in catalogue where b.revision > 0)
  state shown: Number = current.revision ?? 0
  text shown
api GET /books
  allow anyone
  return books
`;
  const files = clean(program).files;
  assert.match(files.get('Home.tsx')!, /useLoadedState<number>/);
  assert.ok(found(program.replace('b.revision > 0', 'b.revision > shown')).length);
  const conditional = program.replace('screen Home', 'screen Home(bookId: Id?)').replace(
    'first(b in catalogue where b.revision > 0)',
    'first(b in catalogue where b.id == bookId) if bookId != none else first(catalogue)',
  );
  const chosen = clean(conditional).files;
  assert.match(chosen.get('Home.tsx')!, /useLoadedState<number>/);
  assert.ok(found(conditional.replace('bookId != none', 'shown > 0')).length);
  const filtered = program.replace('let current = first(b in catalogue where b.revision > 0)',
    'let matches = b in catalogue where b.revision > 0\n  let current = first(matches)');
  const selected = clean(filtered).files;
  assert.match(selected.get('Home.tsx')!, /useLoadedState<number>/);
  assert.ok(found(filtered.replace('b.revision > 0', 'b.revision > shown')).length);
  typecheck(new Map([['namedSnapshot', files], ['chosenSnapshot', chosen], ['filteredSnapshot', selected]]));
});

test('a skipped load starts an id list empty, but a nullable response still needs a check', () => {
  const program = `app "Events"
  home Home
type Race
  runners: [Id]
screen Home(id: Id?)
  data race: Race = GET /race/{id} when id != none
  state seen: [Id] = race.runners
  button "Clear" -> set seen = []
  text count(seen)
`;
  const files = clean(program).files;
  assert.match(found(program.replace('race: Race =', 'race: Race? =')).join(), /none/);
  typecheck(new Map([['seenRunners', files]]));
});

test('button emphasis waits for a previous action’s conditional data without re-reading it', () => {
  const program = `app "Shelf"
  home Home
type Book
  id: Id
  listed: Bool
screen Home
  data item: Book = GET /item
  data other: Book = GET /other/{item.id}
  button "Select" -> go Next when item.listed and other.listed
  button "Next" -> go Next
screen Next
  text "Next"
`;
  const files = clean(program).files;
  const form = clean(program.replace('button "Select" -> go Next', 'form "Select" -> POST /select')
    .replace('  button "Next"', '    field label: Text "Label" required\n  button "Next"')).files;
  typecheck(new Map([['buttonStyle', files], ['formStyle', form]]));
});

test('live defaults do not redirect a new entry while its other fields are being typed', () => {
  const program = `app "Orders"
  home Home
type Schedule
  period: Number
screen Home
  data schedule: Schedule = GET /schedule
  form "Order" -> POST /orders
    field period: Number "Period" = schedule.period required
    field quantity: Number "Quantity" required
`;
  const files = clean(program).files;
  assert.match(files.get('Home.tsx')!, /holds=\{\[schedule\]\}/);
  typecheck(new Map([['period', files]]));
});

test('an explicit view argument projection keeps only the requested record fields', () => {
  const program = `app "Directory"
  home Home
type Label
  title: Text
type Entry
  title: Text
  note: Text
view Caption(item: Label)
  text item.title
screen Home
  data entry: Entry = GET /entry
  use Caption(item: entry as Label)
`;
  const files = clean(program).files;
  assert.match(files.get('Home.tsx')!, /item=\{\(\{ title: entry.title \}\)\}/);
  for (const invalid of [
    program.replace('  title: Text\n  note', '  name: Text\n  note'),
    program.replace('  title: Text\n  note', '  title: Number\n  note'),
    program.replace('entry as Label', 'entry as Entry'),
    program.replace('entry: Entry', 'entry: Entry?'),
  ]) assert.ok(found(invalid).length);
  typecheck(new Map([['explicitLabel', files]]));
});

test('a form sends its own snapshot while set targets the screen state of the same name', () => {
  const source = `app "Review"
  home Home
type Status
  revision: Number
screen Home
  data pending = GET /pending
  state revision: Number = pending.revision
  form "Accept" -> POST /accept then refresh then set revision = pending.revision
    field revision: Number = revision
api GET /pending
  allow anyone
  return {revision: 5}
api POST /accept
  allow anyone
  input revision: Number
  return {seen: revision}
`;
  const files = clean(source).files;
  const page = files.get('Home.tsx')!;
  assert.match(page, /revision: toNumber\(f\.revision\)/);
  assert.match(page, /await screenData.refresh\(\)[\s\S]*setRevision\(/);
  assert.match(found(source.replace('then set revision', 'then set missing')).join(), /unknown-name/);
  assert.match(found(source.replace('set revision = pending.revision','set revision = "wrong"')).join(), /bad-assign/);
  typecheck(new Map([['formSnapshot', files]]));
});

test('a named load condition proves a route parameter present only on every true path', () => {
  const program = `app "Shelf"
  home Home
type Book
  title: Text
screen Home(id: Id?)
  data ids: [Id] = GET /available
  let listed = id != none and any(i in ids where i == id)
  data book: Book = GET /books/{id} when listed
  text book.title when listed
`;
  const files = clean(program).files;
  assert.match(found(program.replace('and any', 'or any')).join(), /none/);
  assert.match(found(program.replace('when listed', 'when not listed')).join(), /none/);
  typecheck(new Map([['namedLoadGuard', files]]));
});

test('state holds a whole report and its version until an explicit refresh', () => {
  const report = `app "Library"
  home Books
type Book
  id: Id
  title: Text
type Report
  version: Number
  books: [Book]
table catalogue: Book
api GET /report
  allow anyone
  return {version: 1, books: catalogue} as Report
screen Books
  data latest = GET /report
  state opened: Report = latest
  text "Version {opened.version}"
  list b in opened.books
    text b.title
  button "Review" -> GET /report as fresh then set opened = fresh
`;
  const files = clean(report).files;
  assert.match(files.get('Books.tsx')!, /useLoadedState/);
  typecheck(new Map([['wholeReport', files]]));
  assert.match(found(report.replace('data latest = GET /report', 'data latest = GET /report when false')).join(), /none/);
  assert.match(found(report.replace('state opened: Report = latest', 'state opened: Report = none')).join(), /bad-state-type/);
});

test('state can capture ordered rows or an explicitly defaulted list from a reply', () => {
  const selected = snapshot.replace('books: [Book] = GET /books when filter != none', 'books = GET /books')
    .replace('  state opened: [Book] = books', '  state opened: [Book] = b in books sort b.title');
  const fallback = snapshot.replace('  state opened: [Book] = books', '  state opened: [Book] = books ?? []');
  typecheck(new Map([['orderedBooks', clean(selected).files], ['defaultBooks', clean(fallback).files]]));
});

test('a hidden field follows a state change without waiting for a query to reload', () => {
  const text = `screen Saved
  state marks: Text = ""
  button "Mark" -> set marks = "A"
  form "Save" -> POST /save
    field name: Text "Name"
    field extra: Text? = marks
api POST /save
  allow anyone
  input name: Text
  input extra: Text?
  return {}
`;
  const files = clean(text).files;
  assert.match(files.get('Saved.tsx')!, /data=\{\[marks\]\}/);
  typecheck(new Map([['marks', files]]));
});

test('a selected row proves its matching state or screen parameter id is present only while the match holds', () => {
  const page = `app "Desk"
  home Home
type Item
  id: Id
  owner: Id?
  title: Text
table items: Item
api GET /items
  allow anyone
  return items
api POST /items/{id}
  allow anyone
  return {saved: id}
screen Home
  data rows = GET /items
  state editing: Id? = none
  let selected = first(r in rows where r.id == editing)
  list row in rows
    button row.title -> set editing = row.id
  column when selected != none
    text selected.title
    button "Save" -> POST /items/{editing} then set editing = none
`;
  const result = clean(page);
  const route = page.replace('screen Home', 'screen Home(editing: Id?)')
    .replace('  state editing: Id? = none\n', '')
    .replace('set editing = row.id', 'go Home(row.id)')
    .replace('then set editing = none', 'then go Home');
  const parameter = clean(route);
  typecheck(new Map([['selected', result.files], ['route', parameter.files]]));
  for (const other of [
    route.replace('r.id == editing', 'r.owner == editing'),
    route.replace('r.id == editing', 'r.id == editing or r.title == "Other"'),
    route.replace('selected != none', 'selected == none').replace('    text selected.title\n', ''),
  ]) assert.match(found(other).join(), /maybe-none/);
  for (const other of [
    page.replace('r.id == editing', 'r.owner == editing'),
    page.replace('r.id == editing', 'r.id == editing or r.title == "Other"'),
    page.replace('selected != none', 'selected == none').replace('    text selected.title\n', ''),
    page.replace('-> POST', '-> set editing = none then POST'),
  ]) assert.match(found(other).join(), /maybe-none/);
});

test('a required snapshot from a role-only reply is available only under the same role', () => {
  const page = `app "Stock"
  home Home
  users people: Person
type Person
  id: Id
  username: Text
  password: Password
  role: admin | staff
type Report
  version: Number
screen Home
  data report: Report = GET /report when user.role == admin
  state opened: Number = report.version
  state original: Report = report
  text "No access" when user.role != admin
  column when user.role == admin
    button "Count" -> go Count(opened + original.version)
screen Count(n: Number)
  text n
`;
  const made = clean(page);
  const home = made.files.get('Home.tsx')!;
  assert.match(home, /return eq\(user.role, 'admin'\) \? report!\.version : null/);
  assert.match(home, /return eq\(user.role, 'admin'\) \? report! : null/);
  const next = page.replace('= report.version', '= report.version + 1');
  const calculated = clean(next).files;
  assert.match(calculated.get('Home.tsx')!, /return eq\(user.role, 'admin'\) \? decimalAdd\(report!\.version, 1\) : null/);
  for (const bad of [
    next.replace('column when user.role == admin', 'column'),
    next.replace('version: Number', 'version: Number?'),
    next.replace('report: Report =', 'report: Report? ='),
  ]) assert.match(found(bad).join(), /maybe-none/);
  const excluded = page.replaceAll('user.role == admin', 'user.role != staff');
  const included = page.replaceAll('user.role == admin', 'user.role in [admin]');
  typecheck(new Map([
    ['guardedReport', made.files],
    ['nextVersion', calculated],
    ['excludedRole', clean(excluded).files],
    ['includedRole', clean(included).files],
  ]));
  for (const source of [excluded, included]) {
    assert.match(found(source.replace(/column when .*/, 'column when user.role == staff')).join(), /maybe-none/);
  }
  for (const invalid of [
    page.replace('column when user.role == admin', 'column when user.role == staff'),
    page.replace('column when user.role == admin', 'column'),
    page.replace('report: Report =', 'report: Report? ='),
    page.replace('version: Number', 'version: Number?'),
    page.replace('-> go Count', '-> set opened = none then go Count'),
  ]) assert.match(found(invalid).join(), /maybe-none|type-mismatch/);
});

test('editor snapshots follow fixed role and optional address checks in either order', () => {
  const source = `app "Stock"
  home Home
  users people: Person
type Person
  id: Id
  username: Text
  password: Password
  role: admin | staff
type Report
  version: Number
screen Home
  button "New" -> go Edit
screen Edit(id: Id?)
  let allowed = user.role in [admin]
  data report: Report = GET /reports/{id} when allowed and id != none
  state opened: Number = report.version
  state original: Report = report
  column when allowed
    text "New" when id == none
    button "Count" -> go Count(opened + original.version) when id != none
screen Count(n: Number)
  text n
`;
  const direct = source.replaceAll('when allowed', 'when user.role == admin').replace('  let allowed = user.role in [admin]\n', '');
  const reversed = direct.replace('user.role == admin and id != none', 'id != none and user.role == admin');
  typecheck(new Map([['roleAndId', clean(direct).files], ['reversed', clean(reversed).files], ['namedRole', clean(source).files]]));
  for (const bad of [
    source.replace('column when allowed', 'column'),
    source.replace('original.version) when id != none', 'original.version)'),
    source.replace('report: Report =', 'report: Report? ='),
    source.replace('version: Number', 'version: Number?'),
    source.replace('let allowed = user.role in [admin]', 'state allowed: Bool = true\n  toggle allowed "Load"'),
  ]) assert.match(found(bad).join(), /maybe-none|type-mismatch/);
});

test('a snapshot may depend on either of two fixed conditions without assuming either one alone', () => {
  const source = `app "Visits"
  home Home
  users people: Person
type Person
  id: Id
  username: Text
  password: Password
  role: admin | staff
type Report
  version: Number
screen Home
  button "New" -> go Edit
screen Edit(id: Id?, closed: Bool?)
  let allowed = id == none or user.role == admin
  data report: Report = GET /report when closed != true and allowed
  state original: Report = report
  column when closed != true and allowed
    button "Count" -> go Count(original.version)
screen Count(n: Number)
  text n
`;
  const direct = source.replaceAll('and allowed', 'and (id == none or user.role == admin)');
  typecheck(new Map([['namedEither', clean(source).files], ['directEither', clean(direct).files]]));
  for (const bad of [
    source.replace('column when closed != true and allowed', 'column when closed != true'),
    source.replace('column when closed != true and allowed', 'column when allowed'),
    source.replace('let allowed = id == none', 'state visible: Bool = false\n  let allowed = visible == true'),
    source.replace('report: Report =', 'report: Report? ='),
    source.replace('id == none', 'id != none').replace('go Count(original.version)', 'go View(id)') + 'screen View(id: Id)\n  text id\n',
  ]) assert.match(found(bad).join(), /maybe-none|type-mismatch/);
});

test('a loaded record proves its fixed lookup key and required field aliases exist', () => {
  const source = `app "Schedule"
  home Home
type Night
  id: Id
  title: Text
screen Home(id: Id?)
  data nights: [Night] = GET /nights
  let selected = id ?? first(nights).id
  data night: Night = GET /nights/{selected} when selected != none
  let loadedId = night.id
  section "Reply" when night != none
    button "View" -> go Detail(selected)
    button "Edit" -> go Detail(loadedId)
screen Detail(id: Id)
  text id
`;
  typecheck(new Map([['guardedKeys', clean(source).files]]));
  for (const bad of [
    source.replace('when night != none', 'when any(nights)'),
    source.replace('id: Id\n  title', 'id: Id?\n  title'),
    source.replace('when selected != none', 'when selected != none or true').replace('/nights/{selected}', '/latest'),
    source.replace('let selected = id ?? first(nights).id', 'state pick: Id? = none\n  let selected = pick').replace('go Detail(selected)', 'set pick = none then go Detail(selected)'),
    source.replace('button "View" -> go Detail(selected)', 'form "View" -> POST /choose then go Detail(selected)\n      field selected: Id? "Pick" from n in nights: n.title'),
  ]) assert.match(found(bad).join(), /maybe-none/);
});

test('set can replace a loaded record with a checked literal', () => {
  const text = source.slice(0, source.indexOf('  state opened')) + `  state saved: Profile = profile
  button "Hide" -> set saved = {revision: saved.revision, visible: false}
  text "Listed" when saved.visible
`;
  const files = clean(text).files;
  typecheck(new Map([['replace', files]]));
  assert.match(found(text.replace('visible: false', 'visible: 3')).join(), /Bool/);
});

test('explicit record snapshots copy only selected fields on load and refresh', () => {
  const text = `app "Desk"
  home Home
type Version
  revision: Number
type Report
  revision: Number
  details: Text
screen Home
  data latest: Report = GET /report
  state opened: Version = latest as Version
  text opened.revision
  button "Reload" -> refresh then set opened = latest as Version
`;
  const gated = text.replace('screen Home', 'screen Home(id: Id?)')
    .replace('/report', '/report/{id} when id != none')
    .replace('text opened.revision', 'text opened.revision when id != none')
    .trimEnd() + ' when id != none\n';
  const files = clean(text).files;
  const code = files.get('Home.tsx')!;
  assert.equal(code.match(/\(\{ revision: [\w.$!]+\.revision \}\)/g)?.length, 2);
  typecheck(new Map([['projected', files], ['gated', clean(gated).files]]));
  for (const bad of [
    text.replace('latest: Report', 'latest: Report?'),
    text.replace('as Version', 'as Report'),
    text.replace('revision: Number\n  details', 'revision: Text\n  details'),
    text.replace('revision: Number\n  details', 'number: Number\n  details'),
    text.replace('opened.revision', 'opened.details'),
  ]) assert.ok(found(bad).length);
});

test('a screen passes only the fields of an included view type', () => {
  const text = `app "Books"
  home Home
type Cover
  title: Text
type Book
  ...Cover
  author: Text
type Copy
  ...Book
  shelf: Number
view Caption(item: Cover)
  text item.title
screen Home
  data copy: Copy = GET /copy
  use Caption(item: copy)
`;
  const files = clean(text).files;
  assert.match(files.get('Home.tsx')!, /item=\{\(\{ title: copy.title \}\)\}/);
  typecheck(new Map([['included', files]]));
  for (const bad of [
    text.replace('...Cover', 'title: Text'),
    text.replace('...Book', '...Book\n  title: Number'),
    text.replace('copy: Copy', 'copy: Copy?'),
  ]) assert.match(found(bad).join(), /wrong-arg-type|maybe-none/);
});

test('switches can edit required settings only where the initial reply is available', () => {
  const screen = `app "Visibility"
  home Home
  users people: Person
type Person
  id: Id
  username: Text
  password: Password
  role: admin | staff
type Settings
  visible: Bool
screen Home
  data prefs: Settings = GET /prefs when user.role == admin
  state listed: Bool = prefs.visible
  column when user.role == admin
    toggle listed "Visible" -> POST /save {visible: listed}
`;
  const local = screen.replace(' -> POST /save {visible: listed}', '');
  typecheck(new Map([['writeSwitch', clean(screen).files], ['localSwitch', clean(local).files]]));
  for (const source of [screen, local]) {
    for (const guard of ['column', 'column when user.role == staff']) {
      assert.match(found(source.replace('column when user.role == admin', guard)).join(), /needs a Bool state/);
    }
    assert.match(found(source.replace('listed: Bool = prefs.visible', 'listed: Bool? = none')).join(), /needs a Bool state/);
    const shadowed = source + '    form "Reset" -> POST /go then set listed = none\n      field listed: Bool "Listed"\n';
    assert.match(found(shadowed).join(), /listed.*none/);
    assert.match(found(source + '    button "Clear" -> set listed = none\n').join(), /none/);
  }
});

test('an unseen id set from the guarded reply cannot be cleared by an editor', () => {
  const page = `app "Meetings"
  home Home
type Meeting
  id: Id
table meetings: Meeting
api GET /current
  allow anyone
  return {meeting: first(meetings).id}
api POST /finish
  allow anyone
  input meetingId: Id
  input minutes: Number
  return meetingId
screen Home
  data current = GET /current
  form "Finish" -> POST /finish when current.meeting != none
    field meetingId: Id? = current.meeting
    field minutes: Number "Minutes" required
`;
  typecheck(new Map([['hiddenId', clean(page).files]]));
  for (const unsafe of [
    page.replace(' when current.meeting != none', ''),
    page.replace('current.meeting != none', 'current.meeting == none'),
    page.replace('= current.meeting', '= none'),
    page.replace('= current.meeting', '= current.meeting when false'),
  ]) assert.match(found(unsafe).join(), /api-mismatch/);
});

test('returning to the current tab after a save opens a fresh snapshot', () => {
  const program = source.replace('home Home', 'tabs Home, Notes')
    + '  button "Save" -> POST /save then go Home\nscreen Notes\n  button "Home" -> go Home\n';
  const files = clean(program).files;
  const tab = files.get('Home.tsx')!;
  assert.match(tab, /key=\{visit\}/);
  assert.match(tab, /await api[\s\S]*if \(navigation.isFocused\(\)\) reopen\$\(\)/);
  assert.doesNotMatch(tab, /navigation\.replace/);
  assert.match(files.get('Notes.tsx')!, /navigation\.navigate\('Home'\)/);
  typecheck(new Map([['saved_tab', files]]));
});

test('a required nested list starts empty when its load is skipped, without hiding nullable fields', () => {
  const program = `app "Events"
  home Home
type Lineup
  runners: [Id]
type Race
  team: Lineup
screen Home(id: Id?)
  data race: Race = GET /race/{id} when id != none
  state seen: [Id] = race.team.runners
  button "Clear" -> set seen = []
  text count(seen)
`;
  for (const part of ['team: Lineup', 'runners: [Id]', 'race: Race']) {
    assert.match(found(program.replace(part, part + '?')).join(), /none/);
  }
  const files = clean(program).files;
  assert.match(files.get('Home.tsx')!, /runners[)]* \?\? \[\]/);
  typecheck(new Map([['nestedLineup', files]]));
});

test('an optional Boolean route flag can guard the first reply but a changing switch cannot', () => {
  const page = `app "Stock"
  home Home
type Report
  version: Number
screen Home
  button "Edit" -> go Edit
screen Edit(preview: Bool?)
  data report: Report = GET /report when preview != true
  state original: Report = report
  column when preview != true
    button "Count" -> go Count(original.version)
screen Count(n: Number)
  text n
`;
  const variants = ['!= true', '== true', '== false', '!= false'];
  typecheck(new Map(variants.map((guard, i) => {
    const program = page.replaceAll('!= true', guard);
    const files = clean(program).files;
    assert.match(files.get('Edit.tsx')!, /report! : null/);
    assert.match(found(program.replace('column when preview ' + guard, 'column')).join(), /maybe-none/);
    return ['preview' + i, files];
  })));
  for (const bad of [
    page.replace('column when preview != true', 'column when preview == true'),
    page.replace('report: Report =', 'report: Report? ='),
    page.replace('Edit(preview: Bool?)','Edit\n  state preview: Bool = false\n  toggle preview "Preview"'),
  ]) assert.match(found(bad).join(), /maybe-none/);
});

test('a field from a fixed initial request can start an editable filter for later requests', () => {
  const page = `app "Diary"
  home Home
type Settings
  initial: Date
type Entry
  title: Text
screen Home
  data settings: Settings = GET /settings
  state day: Date = settings.initial
  data entries: [Entry] = GET /entries?day={day}
  date day "Day"
  list entry in entries
    text entry.title
`;
  const files = clean(page).files;
  const home = files.get('Home.tsx')!;
  assert.match(home, /settingsQuery\.data !== undefined[\s\S]+settingsQuery\.data!\.initial/);
  assert.match(home, /day\$Loaded === undefined \? undefined : .*entries/);
  const gated = page.replace('day={day}', 'day={day} when day != today');
  typecheck(new Map([['chooseDay', files], ['today', clean(gated).files]]));
  for (const bad of [
    page.replace('GET /settings', 'GET /settings?day={day}'),
    page.replace('GET /settings', 'GET /settings when true'),
    page.replace('data settings: Settings =', 'data settings: Settings? ='),
    page.replace('data settings:', 'state mine: Bool = true\n  toggle mine "Mine"\n  data settings:').replace('GET /settings','GET /settings?mine={mine}'),
  ]) assert.match(found(bad).join(), /before loading|maybe-none/);
});

const namedReply = `app "Library"
  home Home
type Book
  id: Id
  status: available | reserved
  revision: Number
  shelf: Id?
type Catalogue
  book: Book?
screen Home(key: Id?)
  data catalogue: Catalogue = GET /books/{key} when key != none
  let selected = catalogue.book
  let ready = selected.status == available
  state opened: Number = selected.revision ?? 0
  text opened
  row when ready
    button "Open" -> go Detail(selected.id)
    button "Reload" -> go Detail(key)
screen Detail(id: Id)
  text id
`;

test('a member of a named reply can initialise a snapshot without waiting for screen lets', () => {
  const example = namedReply.split('  row when')[0]!;
  const files = clean(example).files;
  assert.match(files.get('Home.tsx')!, /useLoadedState<number>/);
  assert.match(found(example.replace('catalogue.book', 'catalogue.book if opened > 0 else none')).join(), /unknown-name|before loading/);
  typecheck(new Map([['replySnapshot', files]]));
});

test('a named test of a reply proves its record and guarded request key, but not optional siblings', () => {
  const program = namedReply.replace('selected.revision ?? 0', '0').replace('  text opened', '  button "Count" -> set opened = opened + 1');
  const explicit = program.replace('selected.status == available', 'selected != none and selected.status == available');
  typecheck(new Map([['replyTest', clean(program).files], ['explicitTest', clean(explicit).files]]));
  for (const bad of [
    program.replace('selected.id', 'selected.shelf'),
    program.replace('selected.status == available', 'selected.status != reserved'),
    program.replace('selected.status == available', 'selected != none or true'),
    program.replace('GET /books/{key} when key != none', 'GET /books'),
    program.replace('row when ready', 'row when not ready'),
    program.replace('button "Reload" -> go Detail(key)', 'form "Reload" -> POST /save then go Detail(key)\n      field key: Id? "Key" from b in [selected]: b.revision'),
  ]) assert.match(found(bad).join(), /maybe-none/);
});

test('a form waits for a conditional reply without reading its fields before mounting', () => {
  const text = `app "Notes"
  home Home
type Preferences
  enabled: Bool
screen Home
  state active: Bool = true
  toggle active "Active"
  data options: Preferences = GET /options when active
  column when options != none
    form "Save" -> POST /save
      field mode: brief | full "Mode" = brief
      field note: Text? "Note" when mode == full and options.enabled
`;
  const files = clean(text).files;
  const page = files.get('Home.tsx')!;
  assert.doesNotMatch(page, /eq\(,|ready=\{.*f\.mode/);
  assert.match(page, /eq\(f\.mode, 'full'\)/);
  typecheck(new Map([['formWait', files]]));
});

test('a live reply and a named snapshot can share an exact record shape in either order', () => {
  const source = `app "Counter"
  home Main
type Totals
  version: Number
  scores: [Number]
screen Main
  data latest = GET /totals
  state opened: Totals = latest
  let visible = latest if latest.version == opened.version else opened
  text visible.version
  text sum(visible.scores)
api GET /totals
  allow anyone
  return {version: 1, scores: [1, 2]}
`;
  const reverse = source.replace('latest if latest.version == opened.version else opened', 'opened if latest.version != opened.version else latest');
  typecheck(new Map([['liveFirst', clean(source).files], ['savedFirst', clean(reverse).files]]));
  const other = source.replace('  let visible', '  data other = GET /other\n  let visible').replace('visible = latest', 'visible = other');
  for (const body of ['{version: 1}', '{version: 1, scores: [1], extra: true}', '{version: 1, scores: ["x"]}']) {
    assert.match(found(other + 'api GET /other\n  allow anyone\n  return ' + body + '\n').join(), /type-mismatch/);
  }
});

test('a whole optional record can be captured from a named first reply or lookup', () => {
  const home = namedReply.split('  row when')[0]!
    .replace('state opened: Number = selected.revision ?? 0', 'state opened: Book? = selected')
    .replace('text opened', 'text opened.revision ?? 0');
  const lookup = home.replace('catalogue: Catalogue', 'catalogue: [Book]')
    .replace('catalogue.book', 'first(b in catalogue where b.id == key)');
  const files = new Map<string, Map<string, string>>();
  for (const [name, program, expression] of [
    ['field', home, 'catalogue.book'],
    ['lookup', lookup, 'first(b in catalogue where b.id == key)'],
  ] as const) {
    const output = clean(program).files;
    assert.equal(output.get('Home.tsx'), clean(program.replace('Book? = selected', 'Book? = ' + expression)).files.get('Home.tsx'));
    files.set(name, output);
    assert.match(found(program.replace('Book? = selected', 'Book = selected')).join(), /maybe-none/);
    assert.match(found(program.replace('when key != none', 'when opened != none')).join(), /before loading|unknown-name/);
  }
  assert.match(found(lookup.replace('b.id == key', 'b.id == opened.id')).join(), /unknown-name|before loading/);
  typecheck(files);
});

test('a named filter of the first reply can initialise a count or presence test', () => {
  const program = `app "Desk"
  home Main
type Item
  id: Id
  ready: Bool
screen Main
  data items: [Item] = GET /items
  let matches = item in items where item.ready
  state total: Number = count(matches)
  state available: Bool = any(matches)
  text total
  text "Available" when available
`;
  const files = clean(program).files;
  assert.equal(files.get('Main.tsx'), clean(program.replaceAll('(matches)', '(item in items where item.ready)')).files.get('Main.tsx'));
  assert.match(found(program.replace('where item.ready', 'where available')).join(), /unknown-name|before loading/);
  typecheck(new Map([['initialFilter', files]]));
});

test('a title includes indirect lookups even when their generated names need escaping', () => {
  const program = `app "Catalog"
  home Home
type Book
  id: Id
  title: Text
screen Home(id: Id?)
  data books: [Book] = GET /books
  let current = first(b in books where b.id == id)
  let editing = current != none
  title "Edit" if editing else "Create"
  text current.title ?? "New book"
`;
  const files = clean(program).files;
  const header = files.get('Home.tsx')!.split('useTitle(navigation')[1]!.split('return (')[0]!;
  assert.match(header, /const current\$ = .*\n\s*const editing = /);
  typecheck(new Map([['headerLookup', files]]));
});

test('state may take the latest item of a filtered reply using an independent sort', () => {
  const program = `app "Readings"
  home Home
type Reading
  position: Number
  value: Number
  accepted: Bool
screen Home
  data readings: [Reading] = GET /readings
  let matching = r in readings where r.accepted sort r.position
  let latest = first(r in matching sort r.position desc)
  state initial: Number = latest.value ?? 0
  text initial
`;
  const direct = program.replace('latest.value', 'first(r in matching sort r.position desc).value');
  const files = clean(program).files;
  assert.equal(files.get('Home.tsx'), clean(direct).files.get('Home.tsx'));
  for (const bad of [
    program.replace('where r.accepted', 'where r.value == initial'),
    program.replace('sort r.position desc', 'where r.value > initial sort r.position desc'),
    program.replace('GET /readings', 'GET /readings?before={initial}'),
  ]) assert.match(found(bad).join(), /unknown-name|before loading/);
  typecheck(new Map([['latestReading', files]]));
});

test('choosing a required field of a gated reply or snapshot needs that same source', () => {
  const source = `app "Edit"
  home Home
  users people: Person
type Person
  id: Id
  username: Text
  password: Password
  role: editor | reader
type Versions
  firstDay: Number
  secondDay: Number
screen Home
  data latest: Versions = GET /versions when user.role == editor
  state saved: Versions = latest
  state second: Bool = false
  toggle second "Second"
  let revision = saved.secondDay if second else saved.firstDay
  button "Publish" when user.role == editor -> go Publish(revision)
screen Publish(version: Number)
  text version
`;
  const current = source.replaceAll('saved.', 'latest.');
  const direct = source.replace('saved.secondDay if second else saved.firstDay', 'saved.firstDay');
  typecheck(new Map([['snapshotChoice', clean(source).files], ['replyChoice', clean(current).files], ['snapshotField', clean(direct).files]]));
  for (const unsafe of [
    source.replace('button "Publish" when user.role == editor', 'button "Publish"'),
    source.replace('secondDay: Number', 'secondDay: Number?'),
    source.replace('firstDay: Number', 'firstDay: Number?'),
    source.replace('else saved.firstDay', 'else none'),
    source.replace('state saved: Versions', 'state saved: Versions?').replace('  toggle second', '  button "Clear" -> set saved = none\n  toggle second'),
    current.replace('latest: Versions =', 'latest: Versions? =').replace('state saved: Versions =', 'state saved: Versions? ='),
    source.replace('  state saved:', '  data other: Versions = GET /other when user.role == reader\n  state saved:').replace('else saved.firstDay', 'else other.firstDay'),
  ]) assert.match(found(unsafe).join(), /maybe-none/);
});

test('an untouched snapshot of a gated reply proves its fixed screen parameter was supplied', () => {
  const source = `app "Edit"
  home Home
type Entry
  version: Number
type Reply
  entry: Entry?
screen Home(id: Id?)
  data access: Reply = GET /entries/{id} when id != none
  state opened: Entry? = access.entry
  column when opened != none
    button "Show" -> go Detail(id)
screen Detail(id: Id)
  text id
`;
  const direct = source.replace('Entry? = access.entry', 'Reply? = access');
  typecheck(new Map([['savedMember', clean(source).files], ['savedReply', clean(direct).files]]));
  for (const unsafe of [
    source.replace('when opened != none', 'when true'),
    source.replace('GET /entries/{id} when id != none', 'GET /entries when id != none or true'),
    source.replace('  column', '  data other: Reply = GET /other\n  button "Switch" -> set opened = other.entry\n  column'),
    source.replace('access.entry', 'access.entry ?? backup.entry').replace('  state opened', '  data backup: Reply = GET /backup\n  state opened'),
    source.replace('  column', '  column\n    row\n      button "Copy" -> set opened = {version: 1}\n  column'),
    source.replace('    button "Show" -> go Detail(id)', '    form "Show" -> POST /save then go Detail(id)\n      field id: Id? = none'),
  ]) assert.match(found(unsafe).join(), /maybe-none/);
});

test('an account-specific opening record can seed a separate editable list', () => {
  const source = `app "Picks"
  home Home
  users people: Person
type Person
  id: Id
  username: Text
  password: Password
type Draft
  version: Number
  picks: [Id]
screen Home
  button "Open" -> go Edit
screen Edit(owner: Id?)
  let target = owner ?? user.id
  let allowed = target == user.id
  data draft: Draft = GET /draft/{target} when allowed
  state original: Draft = draft
  state chosen: [Id] = original.picks
  column when allowed
    button "View" -> go Details(original.version)
    text count(chosen)
    button "Clear" -> set chosen = []
  text "Unavailable" when not allowed
screen Details(version: Number)
  text version
`;
  const files = clean(source).files;
  typecheck(new Map([['accountDraft', files]]));
  assert.match(files.get('Edit.tsx')!, /useLoadedState/);
  for (const bad of [
    source.replace('column when allowed', 'column'),
    source.replace('data draft: Draft', 'data draft: Draft?'),
    source.replace('let target = owner ?? user.id', 'state chosenOwner: Id? = none\n  let target = chosenOwner ?? user.id'),
    source.replace('let allowed = target == user.id', 'let allowed = user.id == first(draft.picks)'),
  ]) assert.match(found(bad).join(), /maybe-none|unknown-name|before loading|out-of-order/, bad);
});
