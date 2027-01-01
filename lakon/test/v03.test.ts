// The rules added after the review of v0.2: what the language now takes, and what it refuses.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import * as pure from '../../app/src/lakon/pure.ts';
import { roundMoney } from '../server/index.ts';
import { compile } from '../src/compile.ts';
import { checks, clean, one, serving, source } from './behaviour-support.ts';
import { root, typecheck } from './support.ts';

const PEOPLE = `type Person
  id: Id
  name: Text
  mail: Email?
  secret: Text?

type Public
  id: Id
  name: Text

table people: Person
`;

test('1: `return x as Type` sends only the fields of the type, for an item, a list and inside an object', async () => {
  const api = `api POST /people
  allow anyone
  input name: Text
  add person: Person = {name: name, secret: "s"}
  return person as Public

api GET /people
  allow anyone
  return p in people where p.name != "" sort p.name as Public

api GET /first
  allow anyone
  return {one: first(people) as Public, all: people as Public, sorted: p in people sort p.name as Public}
`;
  await serving('cast', PEOPLE + api, async (call) => {
    const made = await call('POST', '/people', { name: 'Ann' });
    assert.deepEqual(Object.keys(made.body).sort(), ['id', 'name']);
    assert.deepEqual((await call('GET', '/people')).body, [made.body]);
    assert.deepEqual((await call('GET', '/first')).body, { one: made.body, all: [made.body], sorted: [made.body] });
  });
});

test('1: a screen type has exactly the fields of the reply', () => {
  const screen = 'screen A\n  data all: [Public] = GET /people #!\n  text "{count(all)}"\n';
  one(`${PEOPLE}api GET /people\n  allow anyone\n  return people\n${screen}`, 'api-mismatch', /`mail`, `secret`.*return \.\.\. as Public/);
  clean(`${PEOPLE}api GET /people\n  allow anyone\n  return people as Public\n${screen}`);
  one('type A\n  id: Id\ntype B\n  id: Id\n  more: Text\ntable as_: A\napi GET /x\n  allow anyone\n  return as_ as B #!\n', 'type-mismatch', /no field `more`/);
  one(`${PEOPLE}api GET /people\n  allow anyone\n  return people as Publik #!\n`, 'unknown-type', /Public/);
});

const SIGNED = `app "T"
  users people: Person
  home A
type Person
  id: Id
  email: Email
  role: admin | member
table people: Person
type Note
  id: Id
  owner: Id?
table notes: Note
screen A
  text "a"
`;

test('2: under `allow anyone`, `user.id` and `user.role` are checked before any comparison', () => {
  const api = (line: string) => `${SIGNED}api GET /n\n  allow anyone\n  ${line}\n`;
  for (const test of ['n.owner == user.id', 'n.owner != user.id', 'user.role == admin', 'user.role != admin', 'user.id in [n.owner]']) {
    one(api(`return n in notes where ${test} #!`), 'maybe-none', /user\.(id|role) != none/);
  }
  // A copy is no way round it.
  one(api('let me = user.id\n  return n in notes where n.owner == me #!'), 'maybe-none', /me != none/);
  one(api('let r = user.role\n  return n in notes where r == admin #!'), 'maybe-none', /r != none/);
  one(api('return n in notes where n.owner == (user.id if true else none) #!'), 'maybe-none', /user\.id/);
  clean(api('let me = user.id\n  return n in notes where me != none and n.owner == me'));
  clean(api('return n in notes where user.id != none and n.owner == user.id'));
  clean(api('return n in notes where user.role != none and user.role == admin'));
});

test('3: a role without `users` is one error that says to add it', () => {
  one('api GET /x\n  allow admin #!\n  return 1\n', 'no-users', /users people: Person/);
  one('api GET /x\n  allow signedIn #!\n  return 1\n', 'no-users', /signedIn/);
  one('flow f\n  ask admin "?" #!\n', 'no-users', /admin/);
});

const DOCS = `type Doc
  id: Id
  mail: Email?
  done: Bool
table docs: Doc
`;

test('4: what was known of an item field is forgotten when the item may have changed', () => {
  const flow = (...steps: string[]) => `${DOCS}flow f(d: Doc)\n${steps.map((step) => `  ${step}`).join('\n')}\n`;
  const send = 'send email to d.mail "s" "b" #!';
  const known = 'send email to d.mail "s" "b" when d.mail != none';
  clean(flow(known));
  // A check on the step itself is the way to read it again.
  for (const between of [
    ['for x in docs', '  set x.mail = none'],
    ['send email to "a@b.co" "s" "b"', 'on fail -> set d.mail = none'],
    ['send email to "a@b.co" "s" "b" retry 2'],
    ['wait 1h'],
  ]) {
    const text = `${DOCS}flow f(d: Doc) #\n  add e: Doc = {mail: "a@b.co", done: false}\n  set d.mail = "a@b.co"\n${between.map((l) => `  ${l}`).join('\n')}\n  ${send}\n`;
    one(text, 'maybe-none', /d\.mail != none/);
    clean(text.replace(' #!', ' when d.mail != none'));
  }
  // The loop comes round: what its last step undoes does not hold at its first.
  one(flow('set d.mail = "a@b.co"', 'for x in docs', `  ${send}`, '  set x.mail = none'), 'maybe-none', /d\.mail/);
});

test('5: money is rounded to 2 decimals the same way on both sides, and dividing by zero gives 0', async () => {
  for (const value of [1.005, 2.675, -1.005, -2.675, 0.1 + 0.2, 1e9 + 0.005, -0.004, 123456.785]) {
    assert.equal(pure.cents(value), roundMoney(value), String(value));
  }
  assert.equal(pure.cents(1.005), 1.01);
  assert.equal(pure.cents(-2.675), -2.68);
  assert.equal(pure.cents(null), null);
  assert.equal(pure.divide(1, 0), 0);
  const text = `type L
  id: Id
  price: Money
  qty: Number
table lines: L
api POST /l
  allow anyone
  input price: Money
  input qty: Number
  add line: L = {price: price, qty: qty}
  return {total: line.price * line.qty, third: line.price / 3, each: line.price / line.qty, sum: sum(l in lines: l.price * 0.5), ratio: line.qty / 0, plus: line.price + 0.001}
`;
  await serving('money', text, async (call) => {
    const { body } = await call('POST', '/l', { price: 10, qty: 0.3335 });
    assert.deepEqual(body, { total: 3.34, third: 3.33, each: 29.99, sum: 5, ratio: 0, plus: 10 });
  });
});

test('6: `avg` `min` `max` `first` `days` `hours` `round`', async () => {
  assert.equal(pure.days('2027-04-03', '2027-04-05'), 2);
  assert.equal(pure.days('2027-04-05', '2027-04-03'), -2);
  // Across the end of summer time in Auckland a day has 25 hours, and counts as one.
  const before = new Date(2027, 3, 3, 12).toISOString();
  const after = new Date(2027, 3, 4, 12).toISOString();
  assert.equal(pure.days(before, after), 1);
  assert.equal(pure.hours(before, after), 25);
  assert.equal(pure.whole(-2.5), -3);
  assert.equal(pure.avg([], (x: number) => x), null);
  assert.equal(pure.lowest(['b', 'a'], (x) => x), 'a');
  const text = `type L
  id: Id
  n: Number
  day: Date
table lines: L
api POST /l
  allow anyone
  input n: Number
  input day: Date
  add line: L = {n: n, day: day}
  return line
api GET /s
  allow anyone
  let top = first(l in lines sort l.n desc)
  return {avg: avg(l in lines: l.n), low: min(l in lines: l.n), last: max(l in lines: l.day), top: top, span: days(today, today + 3d), half: hours(now, now + 30m), r: round(2.4)}
`;
  await serving('stats', text, async (call) => {
    assert.deepEqual((await call('GET', '/s')).body, { avg: null, low: null, last: null, top: null, span: 3, half: 0.5, r: 2 });
    await call('POST', '/l', { n: 1, day: '2026-01-02' });
    const second = (await call('POST', '/l', { n: 2, day: '2026-01-01' })).body;
    assert.deepEqual((await call('GET', '/s')).body, { avg: 1.5, low: 1, last: '2026-01-02', top: second, span: 3, half: 0.5, r: 2 });
  });
  const screen = clean(
    'type L\n  id: Id\n  n: Number\n  cost: Money\n  at: DateTime\nscreen A\n  data all: [L] = GET /l\n  let top = first(all)\n  stat "a" avg(l in all: l.n)\n  stat "b" min(l in all: l.at) as date\n  stat "c" max(l in all: l.cost)\n  text "{days(today, today + 2d)} {round(hours(now, now))}"\n  text top.n when top != none\n  bars l in all: l.at as date, avg(x in all: x.n)\n',
  );
  checks.set('funcs', screen.files);
  one('screen A\n  text days(today) #!\n', 'syntax', /two dates/);
});

const TABBED = `app "T"
  users people: Person
  tabs A, B
  public Join
  currency EUR
type Person
  id: Id
  email: Email
  role: admin | member
table people: Person
type N
  id: Id
table notes: N
api GET /n
  allow signedIn
  return notes
api GET /all
  allow admin
  return notes
api POST /join
  allow anyone
  input email: Email
screen A
  data n: [N] = GET /n
  text "{count(n)}"
screen B
  data n: [N] = GET /all
  text "{count(n)}"
screen Join
  form "Join" -> POST /join then go Thanks
    field email: Email "Email" required
screen Thanks
  text "Thanks"
`;

test('7: public screens, the currency, and tabs a role cannot read', () => {
  const PUBLIC = TABBED.replace('public Join', 'public Join, Thanks');
  const { files, currency } = clean(PUBLIC);
  const entry = files.get('_app.tsx')!;
  assert.match(entry, /tabRoles=\{\{ B: \['admin'\] \}\}/);
  assert.match(entry, /open=\{\['Join', 'Thanks'\]\}/);
  assert.match(entry, /currency="EUR"/);
  assert.equal(currency, 'EUR');
  one(TABBED.replace('then go Thanks', 'then go Thanks #!'), 'no-role', /public screens/);
  one(PUBLIC.replace('currency EUR', 'currency EURO #!'), 'bad-app', /EUR/);
  one(PUBLIC.replace('text "Thanks"', 'text "{user.role}" #!'), 'no-users', /public/);
  one(PUBLIC.replace('text "Thanks"', 'button "Out" -> signOut #!'), 'no-users', /nobody/);
  one(PUBLIC.replace('api POST /join\n  allow anyone', 'api POST /join\n  allow signedIn').replace('then go Thanks', 'then go Thanks #!'), 'no-role', /allow anyone/);
  one(PUBLIC.replace('tabs A, B', 'tabs B, B2 #!').replace('screen Join', 'screen B2\n  data n: [N] = GET /all\n  text "x"\nscreen Join'), 'no-role', /member would see no tab/);
  one('app "T"\n  home A\n  public A #!\nscreen A\n  text "x"\n', 'bad-app', /already/);
});

test('8: `load` in flows, and `when` and `-> action` in either order', async () => {
  const text = `${DOCS}api POST /d
  allow anyone
  add doc: Doc = {done: false}
  run finish(doc.id)
  return doc
api GET /d
  allow anyone
  return docs
flow finish(key: Id)
  wait 1h
  load doc: Doc = key
  set doc.done = true
`;
  await serving('load', text, async (call, pass) => {
    await call('POST', '/d');
    await pass(0);
    await pass(3_600_000);
    assert.equal((await call('GET', '/d')).body[0].done, true);
  });
  clean('screen A\n  state on: Bool = false\n  button "x" -> set on = true when not on\n  button "y" when on -> set on = false\n  form "Go" -> POST /x when on\n    field a: Text "A"\n  form "Go" when on -> POST /x\n    field a: Text "A"\n  row spread when on\n    text "a"\n');
  one('screen A\n  button "x" -> refresh when true then back #!\n', 'syntax', /two buttons/);
});

test('8: a `DateTime` field takes a date and a time', () => {
  const { files } = clean(
    'type B\n  id: Id\n  at: DateTime\ntable bs: B\napi POST /b\n  allow anyone\n  input at: DateTime min now\n  add b: B = {at: at}\nscreen A\n  data b: B = GET /b\n  form "Go" -> POST /b\n    field at: DateTime "When" = b.at required min now\napi GET /b\n  allow anyone\n  return first(bs) as B\n'.replace('return first(bs) as B', 'load b: B = "1"\n  return b'),
  );
  assert.match(files.get('A.tsx')!, /momentOf\(f\.at\)/);
  assert.match(files.get('A.tsx')!, /<DateField label="When" time/);
  checks.set('moment', files);
});

test('9: `sort` in an object stops before the next field, and a list may stand in parentheses', () => {
  const text = `${DOCS}api GET /x
  allow anyone
  return {a: d in docs sort d.done, d.mail desc, n: count(docs), mine: "x" in (d in docs where d.done)}
`;
  one(text.replace('(d in docs where d.done)}', '(d in docs where d.done)} #!'), 'type-mismatch', /Text with Doc/);
  clean(text.replace(', mine: "x" in (d in docs where d.done)', ''));
  clean(`${DOCS}api GET /x\n  allow anyone\n  return count((d in docs where d.done))\n`);
});

test('10: a `none` value is left out of the query, and `select` offers "All"', () => {
  assert.equal(pure.path`/o?status=${null}`, '/o');
  assert.equal(pure.path`/o?status=${null}&q=${'a b'}`, '/o?q=a%20b');
  assert.equal(pure.path`/o?status=${'open'}&q=${undefined}`, '/o?status=open');
  const api = 'type O\n  id: Id\n  status: open | shipped\ntable orders: O\napi GET /orders\n  allow anyone\n  input status: open | shipped?\n  return o in orders where status == none or o.status == status\n';
  const { files } = clean(`${api}screen A\n  state status: open | shipped? = none\n  data all: [O] = GET /orders?status={status}\n  select status "Status"\n  text "{count(all)}"\n`);
  assert.match(files.get('A.tsx')!, /label: 'All'/);
  checks.set('all', files);
  one(`${api.replace('open | shipped?', 'open | shipped').replace('status == none or ', '')}screen A\n  state status: open | shipped? = none\n  data all: [O] = GET /orders?status={status} #!\n  select status "S"\n  text "{count(all)}"\n`, 'api-mismatch', /input status: open \| shipped\?/);
});

test('11: a choice word that is also a name is read by its type, or refused', () => {
  const head = 'type O\n  id: Id\n  status: open | shipped\nscreen A\n  data o: O = GET /o\n';
  clean(`${head}  let shipped = o\n  text shipped.id when o.status == shipped and shipped == o.status\n`);
  one(`${head}  state shipped: open | shipped = open\n  text "x" when o.status == shipped #!\n`, 'shadowed-choice', /Rename/);
});

test('12: text into an email is an error, and a looser field takes its input\'s rules', () => {
  const api = 'api POST /p\n  allow anyone\n  input mail: Email\n  input title: Text min 3 max 10\n  input n: Number min 0\n  input day: Date min today\n';
  const form = (mail: string, title: string, n: string, day: string) =>
    `${api}screen A\n  form "Go" -> POST /p\n    field mail: ${mail}\n    field title: ${title}\n    field n: ${n}\n    field day: ${day}\n`;
  const good = ['Email "M" required', 'Text "T" required min 3 max 10', 'Number "N" required min 1', 'Date "D" required min today + 1d'] as const;
  clean(form(...good));
  one(form('Text "M" required #!', good[1], good[2], good[3]), 'api-mismatch', /Email/);
  // What a field leaves out or says more loosely is the input's: the input's rule holds.
  const rules = (title: string, n: string, day: string) => clean(form(good[0], title, n, day)).files.get('A.tsx')!;
  assert.match(rules('Text "T" min 1 max 20', 'Number "N"', 'Date "D" min today - 1d'), /title: \[rules\.required\(\), minLength\(3\), rules\.maxLength\(10\)\]/);
  assert.match(rules(good[1], 'Number "N"', good[3]), /minNumber\(0\)/);
  one(`${api.split('  input title')[0]}screen A\n  state t: Text = "x"\n  button "b" -> POST /p {mail: t} #!\n`, 'api-mismatch', /Email/);
});

test('13: indentation is fixed only when the whole file is off the same way', () => {
  const fixes = (text: string) => compile([source(text)]).diagnostics.map((d) => d.fix);
  assert.deepEqual(fixes('screen A\n  card\n      text "a"\n  text "b"\n'), [undefined]);
  assert.ok(fixes('screen A\n    card\n        text "a"\n    text "b"\n').every((fix) => fix !== undefined));
});

test('14: habits from other languages get their own message', () => {
  one('screen A\n  text "${1}" #!\n', 'foreign-syntax', /\{value\}/);
  one('screen A\n  data a: [O] = GET /a\n  list x in a sort x.id descending #!\n    text x.id\ntype O\n  id: Id\n', 'syntax', /`desc`/);
  one('type O\n  diet: vegan | none #!\nscreen A\n  data o: O = GET /o\n  text o.diet\n', 'reserved-name', /vegetarian \| vegan\?/);
  one('screen A\n  button "x" -> POST /x {item: {a: 1}} #!\n', 'syntax', /no objects inside/);
});

test('10: a screen\'s own "all" choice is pointed to an empty state', () => {
  const text = `type T
  id: Id
  status: open | done
table ts: T
api GET /ts
  allow anyone
  input status: open | done?
  return t in ts where status == none or t.status == status
screen A
  state status: all | open | done = all
  data ts: [T] = GET /ts?status={status} #!
  select status "Status"
`;
  one(text, 'api-mismatch', /state name: open \| done\? = none/);
});

test('14: generated names never collide', async () => {
  const { files, server } = clean(
    ['Row', 'Flow', 'Config', 'Route'].map((name) => `type ${name}\n  id: Id\n  constructor: Text\n  toString: Text?\ntable ${name.toLowerCase()}s: ${name}\n`).join('') +
      'api GET /rows\n  allow anyone\n  return rows\napi POST /rows\n  allow anyone\n  input constructor: Text\n  add toString: Row = {constructor: constructor}\n  run Flow(toString)\n  return toString\nflow Flow(row: Row)\n  set row.toString = row.constructor\nflow Config\n  for flow in flows\n    remove flow\n' +
      'screen Screens\n  data row: [Row] = GET /rows\n  list x in row\n    row spread\n      text x.constructor\n      text x.toString\n',
  );
  assert.ok(server.size);
  checks.set('names', files);
});

test('14: a field named like a method of every object is stored, left out and changed as any other', async () => {
  const text = `type Row
  id: Id
  constructor: Text?
  toString: Text?
  n: Number
table rows: Row
api POST /rows
  allow anyone
  input constructor: Text?
  add row: Row = {n: 1}
  set row.n = 2
  return row
api POST /rows/{id}
  allow anyone
  load row: Row = id
  set row.toString = "x"
  set row.n = 3
  return row
`;
  await serving('inherited', text, async (call) => {
    const made = await call('POST', '/rows', {});
    assert.deepEqual(made.body, { id: made.body.id, constructor: null, toString: null, n: 2 });
    assert.deepEqual((await call('POST', `/rows/${made.body.id}`, {})).body, { id: made.body.id, constructor: null, toString: 'x', n: 3 });
  });
});

test('16: `contains " "` looks for a space', () => {
  assert.equal(pure.contains('New York', ' '), true);
  assert.equal(pure.contains('York', ' '), false);
});

/** What is left of each first draft written from the spec alone: nothing, or one error for its one mistake. */
const DRAFTS: Record<string, string[]> = {
  '01-habits': [],
  '02-expenses': [],
  '03-library': [],
  '04-clinic': [],
  '05-recipes': [],
  '06-stock': [],
  '07-rsvp': ['10 reserved-name'],
  '08-invoices': [],
  '09-maintenance': ['105 type-mismatch'],
  '10-gym': [],
  '11-timesheets': [],
  '12-survey': [],
};

const project = (folder: string) =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.lakon'))
    .sort()
    .map((file) => source(readFileSync(join(folder, file), 'utf8'), file));

for (const [name, expected] of Object.entries(DRAFTS)) {
  test(`first draft ${name}`, () => {
    const { diagnostics } = compile(project(join(root, 'trials/review-v02/projects-first-draft', name)));
    assert.deepEqual(diagnostics.map((d) => `${d.line} ${d.code}`), expected);
  });
}

test('the finished projects and the template compile and type-check', () => {
  const projects = new Map<string, Map<string, string>>();
  for (const name of Object.keys(DRAFTS)) {
    const result = compile(project(join(root, 'trials/review-v02/projects', name)));
    assert.deepEqual(result.diagnostics.map((d) => `${d.file}:${d.line} ${d.message}`), []);
    projects.set(`p${name.slice(0, 2)}`, result.files);
  }
  const template = compile(project(join(root, 'template')).map((s) => ({ ...s, text: s.text.replaceAll('{{name}}', 'Tasks') })));
  assert.deepEqual(template.diagnostics.map((d) => d.message), []);
  projects.set('template', template.files);
  // The first drafts that pass, too: nothing accepted may fail to type-check.
  for (const [name, expected] of Object.entries(DRAFTS)) {
    if (!expected.length) projects.set(`d${name.slice(0, 2)}`, compile(project(join(root, 'trials/review-v02/projects-first-draft', name))).files);
  }
  typecheck(new Map([...projects, ...checks]));
});

test('a signed-in ID proves the role on that branch only, including a named check', async () => {
  const api = (line: string) => SIGNED + 'api GET /access\n  allow anyone\n  ' + line + '\n';
  const body = 'let known = user.id != none\n  let owner = known and user.role == admin\n  return {owner: owner, member: user.id != none and user.role == member}';
  await serving('identity', api(body), async (call) => {
    for (const role of [undefined, 'admin', 'member']) {
      assert.deepEqual((await call('GET', '/access', undefined, role)).body, { owner: role === 'admin', member: role === 'member' });
    }
  });
  clean(api('return user.email if user.id != none else none'));
  one(api('return user.id != none or user.role == admin #!'), 'maybe-none', /user.role/);
  one(api('let signed = user.id != none or true\n  return signed and user.role == admin #!'), 'maybe-none', /user.role/);
  one(api('return user.id == none and user.role != admin #!'), 'maybe-none', /user.role/);
});

test('first of a missing candidate list returns none and a present one still has its first option', async () => {
  await serving('optionalCandidates', `api GET /plan
  allow anyone
  input ready: Bool
  let candidates = [4, 8] when ready
  return {choice: first(candidates), total: count(candidates)}
`, async (call) => {
    assert.deepEqual((await call('GET', '/plan?ready=false')).body, {choice: null, total: 0});
    assert.deepEqual((await call('GET', '/plan?ready=true')).body, {choice: 4, total: 2});
  });
});

test('a sign-out destination must be a public screen that can open without arguments', () => {
  const landing = TABBED.replace('public Join', 'public Join, Thanks')
    .replace('then go Thanks', 'then signIn')
    .replace('screen Thanks', 'screen Thanks(filter: Text?)')
    .replace('screen A\n', 'screen A\n  button "Out" -> signOut Thanks #!\n  button "Default" -> signOut quiet icon logout when user.role == admin\n');
  const files = clean(landing).files;
  assert.match(files.get('A.tsx')!, /await signOut\('Thanks'\)/);
  assert.match(files.get('A.tsx')!, /await signOut\(\)/);
  assert.deepEqual(clean(landing.replace('signOut Thanks', 'signOut then go Thanks')).files, files);
  one(landing.replace('signOut Thanks', 'signOut then go B'), 'no-role', /public/);
  one(landing.replace('signOut Thanks', 'signOut then go Thanks(user.email)'), 'bad-action', /signOut.*last/);
  typecheck(new Map([['signout', files]]));
  one(landing.replace('signOut Thanks', 'signOut Missing'), 'unknown-screen', /signOut/);
  one(landing.replace('signOut Thanks', 'signOut B'), 'no-role', /public/);
  one(landing.replace('filter: Text?', 'filter: Text'), 'wrong-arg-count', /signOut/);
  for (const step of ['signOut', 'signOut Thanks']) {
    one(landing.replace('signOut Thanks', `${step} then confirm "Bye {user.email}"`), 'bad-action', /signOut.*last/);
  }
});

test('an app sign-out line gives headers and untargeted actions the same public destination', () => {
  const source = TABBED.replace('public Join', 'public Join, Thanks\n  signOut Thanks #!')
    .replace('then go Thanks', 'then signIn')
    .replace('screen Thanks', 'screen Thanks(filter: Text?)')
    .replace('screen A\n', 'screen A\n  button "Out" -> signOut\n  button "Other" -> signOut Join\n');
  const files = clean(source).files;
  assert.match(files.get('_app.tsx')!, /signOutTo=\{'Thanks'\}/);
  assert.match(files.get('_app.tsx')!, /customSignOut=\{\['A'\]\}/);
  assert.match(files.get('A.tsx')!, /await signOut\('Thanks'\)/);
  assert.match(files.get('A.tsx')!, /await signOut\('Join'\)/);
  one(source.replace('signOut Thanks', 'signOut B'), 'no-role', /public/);
  one(source.replace('signOut Thanks', 'signOut Missing'), 'unknown-screen', /signOut/);
  one(source.replace('filter: Text?', 'filter: Text'), 'wrong-arg-count', /signOut/);
  one('app "T"\n  home A\n  signOut A #!\nscreen A\n  text "Hi"', 'no-users', /users/);
  typecheck(new Map([['appexit', files]]));
});

test('a dedicated exit tab covers only its own public destination', () => {
  const source = TABBED.replace('tabs A, B', 'tabs A, B, News, Leave "Sign out" when user.role == admin')
    .replace('public Join', 'public Join, News, Thanks') + `
screen News
  text "Updates"
screen Leave
  title "Sign out"
  button "Sign out" -> signOut News
`;
  const app = (text: string) => clean(text).files.get('_app.tsx')!;
  assert.match(app(source), /signOutTabs=\{\[\['Leave', 'News'\]\]\}/);
  assert.match(app(source.replace('-> signOut News', '-> confirm "Leave?" then signOut News')), /signOutTabs/);
  for (const other of [
    source.replace('-> signOut News', '-> signOut News when user.role == admin'),
    source.replace('Leave "Sign out"', 'Leave "Account"'),
    source.replace('-> signOut News', 'disabled if true -> signOut News'),
    source.replace('  title "Sign out"', '  data n = GET /n'),
    source.replace('-> signOut News', '-> signOut'),
    source.replace('screen Leave', 'screen Leave\n  button "Go" -> go News'),
    source.replace('  currency EUR', '  signOut News\n  currency EUR'),
  ]) assert.doesNotMatch(app(other), /signOutTabs/);
  typecheck(new Map([['exitTab', clean(source).files]]));
});
