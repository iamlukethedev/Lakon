'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test, before } = require('node:test');
const textmate = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');

const here = path.join(__dirname, '..');
const lakon = path.join(here, '../../lakon');
let grammar;

before(async () => {
  const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));
  await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
  const registry = new textmate.Registry({
    onigLib: Promise.resolve({
      createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns),
      createOnigString: (text) => new oniguruma.OnigString(text),
    }),
    loadGrammar: async () => JSON.parse(fs.readFileSync(path.join(here, 'syntaxes/lakon.tmLanguage.json'), 'utf8')),
  });
  grammar = await registry.loadGrammar('source.lakon');
});

const lakonFiles = (folder) =>
  fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(folder, entry.name);
    return entry.isDirectory() ? lakonFiles(file) : entry.name.endsWith('.lakon') ? [file] : [];
  });

function sources() {
  const spec = ['SPEC.md', 'APP.md', 'SITE.md'].map((file) => fs.readFileSync(path.join(lakon, file), 'utf8')).join('\n');
  const blocks = [...spec.matchAll(/^```\n([\s\S]*?)^```$/gm)].map((match, i) => [`SPEC block ${i + 1}`, match[1]]);
  const files = [...lakonFiles(path.join(lakon, 'examples')), path.join(__dirname, 'fixtures/extra.lakon')];
  return [...files.map((file) => [path.relative(here, file), fs.readFileSync(file, 'utf8')]), ...blocks];
}

/** The tokens of one line, tokenised on its own, with their scopes. */
function tokens(line) {
  return grammar.tokenizeLine(line, textmate.INITIAL).tokens.map((t) => ({ text: line.slice(t.startIndex, t.endIndex), at: t.startIndex, scopes: t.scopes }));
}

test('no string, comment or other construct carries over to the next line', () => {
  let lines = 0;
  for (const [name, text] of sources()) {
    let stack = textmate.INITIAL;
    text.split(/\r?\n/).forEach((line, i) => {
      const carried = grammar.tokenizeLine(line, stack);
      const fresh = grammar.tokenizeLine(line, textmate.INITIAL);
      assert.deepEqual(carried.tokens, fresh.tokens, `${name}:${i + 1} ${line}`);
      assert.equal(carried.stoppedEarly, false);
      stack = carried.ruleStack;
      lines++;
    });
  }
  assert.ok(lines > 300, `only ${lines} lines`);
});

// A smoke test only: the grammar's last rules scope any word. The `scopes:` tests below say which.
test('every word of every example gets a scope', () => {
  for (const [name, text] of sources()) {
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*</.test(line)) continue; // the `<views>` placeholder in the spec
      for (const token of tokens(line)) {
        if (/\w/.test(token.text)) assert.ok(token.scopes.length > 1, `${name}: "${token.text}" in: ${line}`);
      }
    }
  }
});

/** Asserts the innermost scope of the nth token equal to `word` (trimmed); `null` means plain source. */
function scoped(line, word, scope, nth = 0) {
  const found = tokens(line).filter((t) => t.text.trim() === word)[nth];
  assert.ok(found, `no token "${word}" #${nth} in: ${line} -> ${tokens(line).map((t) => JSON.stringify(t.text)).join(' ')}`);
  const inner = found.scopes.at(-1);
  assert.equal(inner, scope === null ? 'source.lakon' : `${scope}.lakon`, `"${word}" in: ${line}`);
}

const cases = {
  declarations: [
    ['page Home at "/"', 'page', 'keyword.declaration'], ['page Home at "/"', 'Home', 'entity.name.function.screen'],
    ['content guides: Guide from "guides/*.md"', 'content', 'keyword.declaration'], ['site "Notes"', 'site', 'keyword.declaration'],
    ['  menu Guides', 'menu', 'keyword.other.statement'], ['  hero "A" "B"', 'hero', 'support.function.view'],
    ['  aside "All pages"', 'aside', 'support.function.view'], ['  url "https://a.example"', 'url', 'keyword.other.statement'],
    ['  markdown guide.body', 'markdown', 'support.function.view'], ['  link "All" -> open "https://a.example"', 'open', 'keyword.other.statement'],
    ['type Order', 'type', 'keyword.declaration'], ['type Order', 'Order', 'entity.name.type'],
    ['screen Name(id: Id)', 'Name', 'entity.name.function.screen'], ['screen Name(id: Id)', 'Id', 'support.type.primitive'],
    ['table orders: Order', 'orders', 'entity.name.variable.table'], ['table orders: Order', 'Order', 'entity.name.type'],
    ['api POST /orders', 'api', 'keyword.declaration'], ['api POST /orders', 'POST', 'keyword.other.method'],
    ['api POST /orders', '/orders', 'string.unquoted.path'],
    ['flow tidy every 1d', 'tidy', 'entity.name.function.flow'], ['flow tidy every 1d', 'every', 'keyword.control.schedule'],
    ['flow tidy every 1d', '1', 'constant.numeric.duration'], ['flow tidy every 1d', 'd', 'keyword.other.unit.duration'],
    ['app "Deliveries"', 'app', 'keyword.declaration'], ['  tabs Orders, Drivers', 'Drivers', 'entity.name.function.screen'],
    ['  users people: Person', 'users', 'keyword.other.statement'], ['  users people: Person', 'Person', 'entity.name.type'],
  ],
  types: [
    ['  notes: Text?', 'notes', 'variable.other.property'], ['  notes: Text?', 'Text', 'support.type.primitive'],
    ['  notes: Text?', '?', 'keyword.operator.optional'], ['  items: [Item]', 'Item', 'entity.name.type'],
    ['  status: open | shipped', 'open', 'constant.other.choice'], ['  status: open | shipped', 'shipped', 'constant.other.choice'],
    ['  status: open | shipped', '|', 'keyword.operator.choice'], ['  title: Text', 'title', 'variable.other.property'],
    ['  data: [Text]?', 'data', 'variable.other.property'], ['  due: DateTime', 'DateTime', 'support.type.primitive'],
  ],
  'screens and views': [
    ['  data order: Order = GET /orders/{id}', 'data', 'keyword.other.statement'],
    ['  data order: Order = GET /orders/{id}', 'id', 'variable.parameter.path'],
    ['  state query: Text = ""', 'query', 'variable.other.declaration'],
    ['      text i.title bold', 'title', 'variable.other.member'], ['      text i.title bold', 'bold', 'support.constant.style'],
    ['  text title bold', 'title', 'variable.other'],
    ['    row spread', 'row', 'support.function.view'], ['    row spread', 'spread', 'support.constant.style'],
    ['        text d.dueAt as time danger', 'time', 'support.constant.format'], ['        text d.dueAt as time danger', 'danger', 'support.constant.style'],
    ['      text d.due as date danger if d.due < today else muted', 'danger', 'support.constant.style'],
    ['      text d.due as date danger if d.due < today else muted', 'muted', 'support.constant.style'],
    ['  button "Delete" danger -> confirm "Sure?" then DELETE /c/{id} then back', 'danger', 'support.constant.style'],
    ['  button "Delete" danger -> confirm "Sure?" then DELETE /c/{id} then back', 'confirm', 'keyword.other.statement'],
    ['  button "Delete" danger -> confirm "Sure?" then DELETE /c/{id} then back', 'DELETE', 'keyword.other.method'],
    ['  button "Delete" danger -> confirm "Sure?" then DELETE /c/{id} then back', 'back', 'keyword.other.statement'],
    ['  button "New" -> go NewOrder', 'NewOrder', 'entity.name.function.screen'],
    ['  list t in tasks -> go Task(t.id)', 'Task', 'entity.name.function.screen'],
    ['  button "Out" -> signOut', 'signOut', 'keyword.other.statement'],
    ['  use Chart(points: list)', 'Chart', 'support.class.component'],
    ['  grid 2', '2', 'constant.numeric'],
    ['view Card1(t: Task)', 'view', 'keyword.declaration'], ['view Card1(t: Task)', 'Card1', 'support.class.component'],
    ['  icon truck muted', 'icon', 'support.function.view'], ['  icon truck muted', 'muted', 'support.constant.style'],
    ['  button "Add" icon plus -> back', 'icon', 'support.constant.style'], ['  button "Add" icon plus -> back', 'plus', 'constant.other.icon'],
    ['  tabs Orders icon cart, Drivers', 'cart', 'constant.other.icon'], ['  tabs Orders icon cart, Drivers', 'Drivers', 'entity.name.function.screen'],
    ['  list t in tasks sort t.due limit 5 numbered', 'limit', 'keyword.control'], ['  list t in tasks sort t.due limit 5 numbered', 'numbered', 'support.constant.style'],
    ['  text plan.limit', 'limit', 'variable.other.member'],
    ['    field email: Email "Email" required', 'email', 'variable.other.declaration'],
    ['    field email: Email "Email" required', 'required', 'keyword.other.rule'],
    ['    field notes: Text? "Notes" lines 4 max 500', 'lines', 'keyword.other.rule'],
    ['  search query "Search"', 'query', 'variable.other.readwrite'],
    ['  let late = d in ds where d.at < now sort d.at desc', 'where', 'keyword.control'],
    ['  let late = d in ds where d.at < now sort d.at desc', 'now', 'constant.language'],
    ['  stat "n" count(x in xs) when user.role == admin', 'count', 'support.function.aggregate'],
    ['  stat "n" count(x in xs) when user.role == admin', 'user', 'variable.language.user'],
  ],
  'apis, flows and durations': [
    ['api GET /d?day=today', '/d?day=today', 'string.unquoted.path'],
    ['  allow dispatcher, admin', 'dispatcher', 'entity.name.tag.role'], ['  allow anyone', 'anyone', 'constant.language.access'],
    ['  input notes: Text? max 500', 'max', 'keyword.other.rule'],
    ['  require a == open else "No"', 'require', 'keyword.other.statement'], ['  require a == open else "No"', 'else', 'keyword.control'],
    ['  send email to order.email "S" "B" retry 3', 'email', 'keyword.other.channel'],
    ['  send email to order.email "S" "B" retry 3', 'email', 'variable.other.member', 1],
    ['  send email to order.email "S" "B" retry 3', 'retry', 'keyword.control'],
    ['  on fail -> run callCustomer(order)', 'fail', 'keyword.control'],
    ['  POST "https://example.com/hook" {email: a}', 'POST', 'keyword.other.method'],
    ['  home Orders', 'home', 'keyword.other.statement'], ['  home Orders', 'Orders', 'entity.name.function.screen'],
    ['  on fail -> run callCustomer(order)', 'callCustomer', 'entity.name.function.flow'],
    ['  ask dispatcher "Q?"', 'dispatcher', 'entity.name.tag.role'],
    ['  wait 10m', '10', 'constant.numeric.duration'], ['  wait 10m', 'm', 'keyword.other.unit.duration'],
    ['  for o in orders where o.status == shipped', 'for', 'keyword.other.statement'],
    ['  let x = today - 7d', 'd', 'keyword.other.unit.duration'],
    ['  return {total: x, late: y}', 'total', 'variable.other.property'],
  ],
  'app, views and rules of v0.4': [
    ['  public Welcome, SignUp', 'public', 'keyword.other.statement'], ['  public Welcome, SignUp', 'SignUp', 'entity.name.function.screen'],
    ['  theme "#0f766e" soft', 'theme', 'keyword.other.statement'], ['  theme "#0f766e" soft', '"#0f766e"', 'constant.other.color'],
    ['  theme "#0f766e" soft', 'soft', 'support.constant.style'],
    ['  image p.photo "Photo" round small', 'image', 'support.function.view'], ['  image p.photo "Photo" round small', 'round', 'support.constant.style'],
    ['  image p.photo "Photo" wide when p.ok', 'wide', 'support.constant.style'],
    ['  currency EUR', 'currency', 'keyword.other.statement'], ['  currency EUR', 'EUR', 'constant.other.currency'],
    ['  tabs Orders, Account', 'tabs', 'keyword.other.statement'],
    ['  date day "Day"', 'date', 'support.function.view'], ['  date day "Day"', 'day', 'variable.other.readwrite'],
    ['  pick court "Court" from c in courts: c.name', 'pick', 'support.function.view'],
    ['  pick court "Court" from c in courts: c.name', 'from', 'keyword.control'],
    ['    field court: Id "Court" from c in courts: c.name required', 'from', 'keyword.control'],
    ['    field court: Id "Court" from c in courts: c.name required', 'required', 'keyword.other.rule'],
    ['    tick picked p.id "Label"', 'tick', 'support.function.view'], ['    tick picked p.id "Label"', 'picked', 'variable.other.readwrite'],
    ['    field seats: Number "Seats" whole min 1', 'whole', 'keyword.other.rule'],
    ['  input seats: Number whole', 'whole', 'keyword.other.rule'],
    ['    field brand: Text "Brand" = item.brand required', 'required', 'keyword.other.rule'],
    ['    field by: Text "By" = ticket.author max 80', 'max', 'keyword.other.rule'],
    ['    field floor: Number "Floor" = room.floor whole min 0', 'whole', 'keyword.other.rule'],
    ['  stat "n" sum(i in items: i.price)', 'items', 'variable.other'],
    ['  date date "Date"', 'date', 'support.function.view'], ['  date date "Date"', 'date', 'variable.other.readwrite', 1],
    ['  button "Go" disabled if count(picked) == 0', 'disabled', 'support.constant.style'],
    ['  button "Go" danger disabled if x -> back', 'danger', 'support.constant.style'],
    ['  button "Go" danger disabled if x -> back', 'disabled', 'support.constant.style'],
    ['  state picked: [Id] = []', 'Id', 'support.type.primitive'],
    ['  state sizes: [small | large] = [small]', 'large', 'constant.other.choice'],
    ['  input status: open | shipped?', 'shipped', 'constant.other.choice'], ['  input status: open | shipped?', '?', 'keyword.operator.optional'],
  ],
  'what v0.5 added': [
    ['  name: Text max 60', 'max', 'keyword.other.rule'], ['  name: Text max 60', 'Text', 'support.type.primitive'],
    ['  n: Number? whole min 1', 'whole', 'keyword.other.rule'], ['  n: Number? whole min 1', 'n', 'variable.other.property'],
    ['    rows products "Product" min 1 max 10', 'rows', 'keyword.other.statement'],
    ['    rows products "Product" min 1 max 10', 'max', 'keyword.other.rule'],
    ['  text x as iso', 'iso', 'support.constant.format'],
    ['  text length(x)', 'length', 'support.function.builtin'],
    ['  button "Full" disabled', 'disabled', 'support.constant.style'],
    ['  button "Full" disabled when x', 'disabled', 'support.constant.style'],
    ['    rows answers from o in poll.options: "{o.day}"', 'rows', 'keyword.other.statement'],
    ['    rows answers from o in poll.options: "{o.day}"', 'from', 'keyword.control'],
    ['      field optionId: Id = o.id', 'Id', 'support.type.primitive'],
    ['  text rows', 'rows', 'variable.other'], ['  text length', 'length', 'variable.other'],
  ],
  'expressions, functions and schedules of v0.4': [
    ['  text x as decimal', 'decimal', 'support.constant.format'],
    ['  text x as longDate', 'longDate', 'support.constant.format'],
    ['  text x as grouped', 'grouped', 'support.constant.format'],
    ['  button "A" -> POST /o {a: 1} as saved then toast "x"', 'as', 'keyword.control'],
    ['  button "A" -> POST /o {a: 1} as saved then toast "x"', 'saved', 'variable.other.declaration'],
    ['  return people as PublicPerson', 'as', 'keyword.control'], ['  return people as PublicPerson', 'PublicPerson', 'entity.name.type'],
    ...['avg', 'min', 'max', 'first', 'any', 'unique', 'range'].map((f) => [`  let x = ${f}(y)`, f, 'support.function.aggregate']),
    ...['days', 'hours', 'round', 'floor', 'ceil', 'sqrt', 'weekday', 'year', 'month', 'hour', 'minute', 'lower', 'upper', 'replace', 'split', 'join', 'random', 'validEmail', 'alphanumeric', 'plural', 'flat'].map((f) => [`  let x = ${f}(y)`, f, 'support.function.builtin']),
    ['  input n: Number = max(a, b) min 1', 'max', 'support.function.aggregate'],
    ['  let x = today - 2w', 'w', 'keyword.other.unit.duration'], ['  let x = today + 1mo', 'mo', 'keyword.other.unit.duration'],
    ['  let x = today + 1y', 'y', 'keyword.other.unit.duration'],
    ['  text a ?? b', '??', 'keyword.operator.coalescing'],
    ['  require a not in [b] else 400 "No"', 'not', 'keyword.operator.word'], ['  require a not in [b] else 400 "No"', 'in', 'keyword.operator.word'],
    ['  require a not in [b] else 400 "No"', '400', 'constant.numeric'],
    ['flow a every day at 08:00', 'day', 'keyword.control.schedule'], ['flow a every day at 08:00', 'at', 'keyword.control.schedule'],
    ['flow a every day at 08:00', '08:00', 'constant.numeric.time'],
    ...['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((d) => [`flow a every ${d} at 08:00`, d, 'keyword.control.schedule']),
  ],
  'ordinary names that v0.4 words must not colour': [
    ['  date: Date', 'date', 'variable.other.property'], ['  pick: Text', 'pick', 'variable.other.property'],
    ['  tick: Bool', 'tick', 'variable.other.property'], ['  public: Bool', 'public', 'variable.other.property'],
    ['  currency: Text', 'currency', 'variable.other.property'], ['  whole: Number', 'whole', 'variable.other.property'],
    ['  disabled: Bool', 'disabled', 'variable.other.property'], ['  first: Text', 'first', 'variable.other.property'],
    ['    field date: Date "D"', 'date', 'variable.other.declaration'], ['  text d.date as date', 'date', 'variable.other.member'],
    ['  text date bold', 'date', 'variable.other'], ['  text whole', 'whole', 'variable.other'],
    ['  text disabled', 'disabled', 'variable.other'], ['  text a when disabled', 'disabled', 'variable.other'],
    ['  state disabled: Bool = false', 'disabled', 'variable.other.declaration'], ['  toggle disabled "Off"', 'disabled', 'variable.other.readwrite'],
    ['    field n: Number "N" when whole > 0', 'whole', 'variable.other'],
    ['  text hours * room.price', 'hours', 'variable.other'], ['  text days(from, to)', 'from', 'variable.other'],
    ['  text a when from not in b', 'from', 'variable.other'],
    ['  let x = {min: 1, max: 2}', 'min', 'variable.other.property'], ['  text x.first + min', 'min', 'variable.other'],
    ...['avg', 'first', 'any', 'range', 'year', 'month', 'hour', 'minute', 'lower', 'replace'].map((w) => [`  text ${w}`, w, 'variable.other']),
    ['  add first: DayRecord = {day: today}', 'first', 'variable.other.declaration'],
    ['flow f(day: Date)', 'day', 'variable.other.property'],
    ['  text at + day', 'at', 'variable.other'], ['  text w + y + mo', 'mo', 'variable.other'],
  ],
  'strings, escapes, interpolation and comments': [
    ['  text "a # b"', 'a # b', 'string.quoted.double'],
    ['  text "a" # note "x', '# note "x', 'comment.line.number-sign'],
    ['  text "say \\"hi\\" \\{x}"', '\\"', 'constant.character.escape'],
    ['  text "say \\"hi\\" \\{x}"', '\\{', 'constant.character.escape'],
    ['  section "Late ({count(late)})"', 'count', 'support.function.aggregate'],
    ['  section "Late ({count(late)})"', ')', 'string.quoted.double', 1],
    ['  text "a {x if x == "y}" else z} b"', 'else', 'keyword.control'],
    ['  text "a {x if x == "y}" else z} b"', 'b', 'string.quoted.double'],
    ['  POST /a {b: "c"}', 'b', 'variable.other.property'],
  ],
};

for (const [name, list] of Object.entries(cases)) {
  test(`scopes: ${name}`, () => {
    for (const [line, word, scope, nth] of list) scoped(line, word, scope, nth);
  });
}

test('increase-indent pattern matches block starters only', () => {
  const config = JSON.parse(fs.readFileSync(path.join(here, 'language-configuration.json'), 'utf8'));
  const pattern = new RegExp(config.indentationRules.increaseIndentPattern);
  for (const line of ['screen A', 'view V', 'type T', 'api GET /a', 'flow f', 'app "x"', '  row spread', '  for o in os', '    list x in y -> go Z']) assert.match(line, pattern);
  for (const line of ['  text a', '  list: [Item]', '  title "x"', '  form.x', 'table a: A']) assert.doesNotMatch(line, pattern);
});

test('scopes: what 0.7.0 adds', () => {
  scoped('  progress raised, goal danger', 'progress', 'support.function.view');
  scoped('  text price as money whole', 'money whole', 'support.constant.format');
  scoped('    rows items "Item" add "Add another" remove "x"', 'add', 'keyword.other.rule');
  scoped('    rows items "Item" add "Add another" remove "x"', 'remove', 'keyword.other.rule');
  scoped('  date day "Day" min today max today + 14d', 'min', 'keyword.other.rule');
  scoped('  date day "Day" min today max today + 14d', 'max', 'keyword.other.rule');
  scoped('    field day: Date "Day" typed "DD/MM/YYYY" else "No"', 'else', 'keyword.control');
});
