// What writing app features from the rulebook alone went wrong on: each error says the code to write.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { parseInputs, t } from '../server/schema.ts';
import { compile } from '../src/compile.ts';
import { sharedRuntime, typecheckServers, withUsers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const built = (text: string) => compile(withUsers([{ file: 'a.lakon', text }]));
const errors = (text: string) => built(text).diagnostics.map((found) => found.message).join('\n');
const clean = (text: string) => {
  const result = built(text);
  assert.deepEqual(result.diagnostics.map((found) => `${found.line} ${found.message}`), []);
  return result;
};
const has = (text: string, ...parts: string[]) => {
  const said = errors(text);
  for (const part of parts) assert.ok(said.includes(part), `${part}\n--- said:\n${said}`);
};

const HEAD = `type Back
  id: Id
  name: Text
  email: Email
  quantity: Number?
  state: open | done

table backs: Back

type Line
  quantity: Number

api GET /backs
  allow anyone
  return backs

api POST /lines
  allow anyone
  input lines: [Line]

api POST /backs/{id}/cancel
  allow anyone
  input reason: Text
  load b: Back = id
  set b.name = reason

`;
const screen = (body: string) => `${HEAD}screen Home\n  data all: [Back] = GET /backs\n${body}`;

describe('after `where x.f != none` the items have an `f`', () => {
  const program = `${HEAD}api POST /bump
  allow anyone
  let kept = b in backs where b.quantity != none
  for k in kept
    set k.quantity = k.quantity + 1

screen Home
  data all: [Back] = GET /backs
  let kept = b in all where b.quantity != none and b.quantity > 0
  let top = first(b in all where b.quantity != none sort b.quantity desc)
  list k in kept
    text k.quantity * 2
  text sum(k in kept: k.quantity)
  text "some" when any(k in kept where k.quantity > 1)
  text "many" when any(b in all where b.quantity != none and b.quantity > 1)
  text sum(k in all where k.quantity != none: k.quantity)
  list k in (b in all where b.quantity != none sort b.quantity)
    text k.quantity
  button "Send" -> POST /lines {lines: kept}
  button "Top" -> POST /lines {lines: [{quantity: top.quantity}]} when top != none
`;
  test('in a `let`, a `list`, `first`, `sum`, `for` and what is sent', () => {
    const result = clean(program);
    typecheck(new Map([['narrow', result.files]]));
  });
  test('only where the condition is one that must hold', () => {
    has(screen('  let kept = b in all where b.quantity != none or b.name == "x"\n  button "Send" -> POST /lines {lines: kept}\n'), '`quantity` may be empty');
  });
});

describe('on the server', () => {
  test('what is generated for a filtered list type-checks', () => {
    const result = clean(`${HEAD}api POST /bump
  allow anyone
  let kept = b in backs where b.quantity != none
  let top = first(b in backs where b.quantity != none sort b.quantity)
  for k in kept
    set k.quantity = k.quantity + 1
  return {sum: sum(k in kept: k.quantity), top: 0 if top == none else top.quantity * 2, doubled: (k in kept: k.quantity * 2)}

screen Home
  text "x"
`);
    const folder = mkdtempSync(join(tmpdir(), 'lakon-practice-'));
    try {
      writeServer(join(folder, 'bump'), sharedRuntime(folder), result.server);
      typecheckServers(folder, ['bump']);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('a list sent where `[Type]` is wanted', () => {
  test('may hold more fields, and only the wanted ones are sent', () => {
    const result = clean(screen('  button "Send" -> POST /lines {lines: (b in all where b.quantity != none)}\n'));
    assert.match(result.files.get('Home.tsx')!, /\.map\(\(row\$\) => \(\{ quantity: row\$\.quantity \}\)\)/);
    typecheck(new Map([['extra', result.files]]));
  });
  test('the code in the message compiles', () => {
    for (const value of ['all', '(b in all: {q: 1})', '(b in all: {quantity: b.name})']) {
      const said = errors(screen(`  button "Send" -> POST /lines {lines: ${value}}\n`));
      const code = /`(lines: .+?)`[.]/.exec(said)![1]!;
      clean(screen(`  button "Send" -> POST /lines {${code}}\n`));
    }
  });
  test('the message names the field and how it differs, and says what to write', () => {
    has(screen('  button "Send" -> POST /lines {lines: all}\n'), '`quantity` may be empty here', '`lines: (x in all where x.quantity != none)`');
    assert.doesNotMatch(errors(screen('  button "Send" -> POST /lines {lines: all}\n')), /\[Back\]/);
    has(screen('  button "Send" -> POST /lines {lines: (b in all: {q: 1})}\n'), 'has no `quantity`');
    has(screen('  button "Send" -> POST /lines {lines: (b in all: {quantity: b.name})}\n'), '`quantity` is Text here', 'Number');
  });
});

describe('`rows ... from` items without an `id`', () => {
  const program = (field: string) => `type Dish
  dishId: Id
  name: Text
  other: Text

type Pick
  dishId: Id
  portions: Number

api GET /dishes
  allow anyone
  return [{dishId: "a", name: "A", other: "x"}]

api POST /picks
  allow anyone
  input picks: [Pick]

screen Home
  data dishes: [Dish] = GET /dishes
  form "Order" -> POST /picks
    rows picks from d in dishes: d.name
${field}      field portions: Number "Portions"
`;
  test('the server limits rows from a list equally in implicit and explicit request bodies', () => {
    const src = program('      field dishId: Id = d.dishId\n').replace('input picks: [Pick]', 'input picks: [Pick] max 8');
    clean(src);
    clean(src.replace('-> POST /picks', '-> POST /picks {picks: picks}'));
  });
  test('are told apart by an `Id` field filled from the item', () => {
    const result = clean(program('      field dishId: Id = d.dishId\n'));
    assert.match(result.files.get('Home.tsx')!, /key: d\.dishId/);
    typecheck(new Map([['rows', result.files]]));
  });
  test('or are refused with the field to write', () => {
    has(program(''), '`field dishId: Id = d.dishId`');
    has(program('').replaceAll('dishId: Id\n  name', 'code: Text\n  name').replace('dishId: "a"', 'code: "a"'), '`id: Id`', '`id: x.id`');
  });
});

describe('a method call', () => {
  const cases: [string, string][] = [
    ['b.name.padStart(2)', 'no methods'],
    ['all.filter(x => x.id == b.id)', '`x in all where x.id == b.id`'],
    ['all.map((x) => x.name)', '`x in all: x.name`'],
    ['all.find(x => x.id == b.id)', '`first(x in all where x.id == b.id)`'],
    ['all.some(x => x.state == open)', '`any(x in all where x.state == open)`'],
    ['all.every(x => x.state == open)', '`count(x in all where not (x.state == open)) == 0`'],
    ['all.join(", ")', '`list x in all`'],
    ['b.quantity.toFixed(2)', '`round(b.quantity, 2)`'],
    ['all.push(b)', '`add`'],
    ['b.name.replace(" ", "")', '`replace(b.name, " ", "")`'],
  ];
  for (const [written, instead] of cases) {
    test(written, () => has(screen(`  list b in all\n    text ${written}\n`), instead));
  }
});

describe('the code a method message gives', () => {
  const forms: [string, (code: string) => string][] = [
    ['b.name.replace("(", "")', (code) => `text ${code}`],
    ['b.quantity.toFixed(2)', (code) => `text ${code}`],
    ['all.filter((x) => x.state === open && x.id !== b.id)', (code) => `text count(${code})`],
    ['all.every(x => x.state == open)', (code) => `text "y" when ${code}`],
    ['all.find(x => x.name == \'a\')', (code) => `text "y" when ${code} != none`],
    ['all.map((x) => x.name)', (code) => `text count(${code})`],
  ];
  for (const [written, line] of forms) {
    test(`compiles for ${written}`, () => {
      const said = errors(screen(`  list b in all\n    text ${written}\n`));
      const code = /Write `([^`]+)`/.exec(said)![1]!;
      clean(screen(`  list b in all\n    ${line(code)}\n`));
    });
  }
});

describe('what is typed is sent by a form', () => {
  const send = `  state reason: Text = ""
  list b in all
    button "Cancel" danger -> POST /backs/{b.id}/cancel {reason: reason} when b.state == open
`;
  test('a `search` that is sent is taken', () => {
    clean(screen(send.replace('    button', '    search reason "Why"\n    button')));
  });
  test('a state nothing edits is refused, with the form to write', () => {
    has(screen(send), 'Nothing on this screen changes `reason`', '`form "Cancel" -> POST /backs/{b.id}/cancel when b.state == open`', '`field reason: Text "Reason" required`', 'take out `state reason`');
  });
  test('the form it shows reads nothing of the state it takes away', () => {
    const said = errors(screen(send.replace('{reason: reason} when b.state == open', '{reason: reason} when reason != "" and b.state == open')));
    assert.match(said, /cancel when b\.state == open`/);
  });
  test('the form it shows compiles', () => {
    clean(screen('  list b in all\n    form "Cancel" -> POST /backs/{b.id}/cancel when b.state == open\n      field reason: Text "Why" required\n'));
  });
  test('a state nothing edits is only ever its first value', () => {
    has(screen('  state reason: Text = "x"\n  button "Cancel" -> POST /backs/1/cancel {reason: reason}\n'), 'Nothing on this screen changes `reason`', '`field reason: Text "Reason" required`');
  });
  test('a search that filters, and a state that is edited, are left alone', () => {
    clean(screen('  state q: Text = ""\n  search q "Find"\n  list b in all where b.name contains q\n    text b.name\n'));
    clean(screen('  state reason: Text = "x"\n  button "Change" -> set reason = "y"\n  button "Cancel" -> POST /backs/1/cancel {reason: reason}\n'));
  });
});

describe('`when` on a `list`', () => {
  const list = (line: string) => `${screen(`${line}\n    text b.name\n`)}screen One(id: Id)\n  text id\n`;
  test('after `->`, says which rows can be tapped, and every row is shown', () => {
    const result = clean(list('  list b in all -> go One(b.id) when user.role == admin and b.state == open'));
    const code = result.files.get('Home.tsx')!;
    assert.match(code, /run=\{[^\n]*user\.role[^\n]*\? [^\n]*/);
    assert.doesNotMatch(code, /&& \(\s*<List/);
    typecheck(new Map([['tap', result.files]]));
  });
  test('it narrows what the tap is given', () => {
    clean(`${screen('  list b in all -> go Two(b.quantity) when b.quantity != none\n    text b.name\n')}screen Two(n: Number)\n  text n\n`);
  });
  test('before `->`, or with none, it hides the list as before', () => {
    assert.match(clean(list('  list b in all when user.role == admin -> go One(b.id)')).files.get('Home.tsx')!, /user\.role[^\n]*&& \(/);
    assert.match(clean(list('  list b in all when user.role == admin')).files.get('Home.tsx')!, /user\.role[^\n]*&& \(/);
  });
  test('on a page, a row that cannot be tapped is not a link', () => {
    const result = clean('site "S"\ntype G\n  title: Text\n  open: Bool\ncontent gs: G from "g/*.md"\npage Home at "/"\n  list g in gs -> go One(g.slug) when g.open\n    text g.title\npage One(slug: Text) at "/{slug}"\n  text slug\n');
    assert.match(result.server.get('site.ts')!, /go: \(g\) => g\.open \? [^\n]* : ''/);
  });
});

test('`as` on a choice says how a choice is shown', () => {
  for (const as of ['text']) has(screen(`  list b in all\n    text "{b.state as ${as}}"\n`), '`{b.state}` shows the word', '`{b.state as word}`');
});

describe('a 404 check below a 409 one', () => {
  const api = (checks: string) => `${HEAD}api POST /x/{id}
  allow anyone
  input n: Number
  load b: Back = id
${checks}
screen Home
  text "x"
`;
  test('is warned of, and still builds', () => {
    const result = clean(api('  require b.state == open else "Done"\n  require b.name != "" else 404\n'));
    assert.match(result.notes.map((note) => note.message).join(), /404 is usually decided first: move this line above/);
  });
  test('in the usual order it is not', () => {
    assert.deepEqual(clean(api('  require b.name != "" else 404\n  require b.state == open else "Done"\n')).notes, []);
  });
});

describe('the rulebook', () => {
  const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  test('the clearable choice example offers None without a blank label', () => {
    const field = read('SPEC.md').match(/`(field shade: [^`]+)`/)?.[1];
    assert.ok(field);
    const result = clean(`api POST /paint
  allow anyone
  input shade: amber | blue?
screen Main
  form "Paint" -> POST /paint
    ${field}
`);
    assert.match(result.files.get('Main.tsx')!, /value: '', label: 'None'/);
  });
  const example = read('APP.md').slice(read('APP.md').indexOf('## Example'));
  test('shows a form on the list’s own screen, and a typed reason on the detail', () => {
    const blocks = [...example.matchAll(/^```\n([\s\S]*?)^```$/gm)].map((found) => found[1]!).join('\n');
    assert.match(blocks, /list [^\n]*-> go (\w+)[\s\S]*form "[\s\S]*screen \1\(id: Id\)[\s\S]*form "[^\n]*\n\s+field reason: Text/);
    assert.match(blocks, /when user\.role == \w+/);
    assert.doesNotMatch(blocks, /go New\w+/);
    assert.match(example, /Put forms on requested screens\./);
  });
  test('the example compiles', () => {
    const [screens] = [...example.matchAll(/^```\n([\s\S]*?)^```$/gm)].map((found) => found[1]!);
    const result = clean(`type Task
  id: Id
  name: Text
  due: Date
  state: open | dropped
  note: Text?

table tasks: Task

api GET /tasks
  allow signedIn
  return tasks

api GET /tasks/{id}
  allow signedIn
  load task: Task = id
  return task

api POST /tasks
  allow admin
  input name: Text
  input due: Date
  add task: Task = {name: name, due: due, state: open}

api POST /tasks/{id}/drop
  allow admin
  load task: Task = id
  input reason: Text
  set task.state = dropped
  set task.note = reason

${screens}`);
    typecheck(new Map([['example', result.files]]));
  });
  test('says the rest in a line each', () => {
    assert.match(read('APP.md') + read('SPEC.md'), /Name input forms after buttons\./);
    assert.match(read('SPEC.md'), /`Email` is already checked/);
    assert.match(read('SPEC.md') + read('APP.md'), /`as word`/);
    assert.match(read('SPEC.md') + read('APP.md'), /`when` after `->` on a `list`/);
  });
});

describe('a narrowing does not reach further than it holds', () => {
  test('not into a list that also holds other items', () => {
    has(screen('  let some = b in all where b.quantity != none\n  button "Send" -> POST /lines {lines: (some if count(all) > 1 else all)}\n'), '`quantity` may be empty');
  });
  test('not past a step that empties the field', () => {
    const api = (between: string) => `${HEAD}api POST /clear
  allow anyone
  let kept = b in backs where b.quantity != none
  for k in kept
${between}    require k.quantity > 0 else "Low"

screen Home
  text "x"
`;
    clean(api(''));
    has(api('    set k.quantity = none\n'), 'none');
    // The loop comes round: what a later line empties is empty at the next turn.
    for (const value of ['none', 'first(backs).quantity']) has(`${api('')}`.replace('else "Low"', `else "Low"\n    for o in backs\n      set o.quantity = ${value}`), '`k.quantity` can be `none`');
    clean(`${api('')}`.replace('else "Low"', 'else "Low"\n    set k.quantity = k.quantity - 1'));
  });
});

describe('what a request sends', () => {
  test('keeps only what the input names, in one record and inside another, and the server takes it', () => {
    const result = clean(`type Back
  id: Id
  n: Number
  inner: Part

type Part
  q: Number
  note: Text

type Sent
  n: Number
  inner: Small

type Small
  q: Number

api GET /backs
  allow anyone
  return [{id: "a", n: 1, inner: {q: 1, note: "x"}}]

api POST /one
  allow anyone
  input one: Sent

screen Home
  data all: [Back] = GET /backs
  button "Send" -> POST /one {one: first(all)} when count(all) > 0
`);
    typecheck(new Map([['one', result.files]]));
    assert.match(result.files.get('Home.tsx')!, /inner: \(\{ q: /);
  });
  test('the server refuses a field its input does not name', () => {
    const shape = { lines: t.list(t.object({ quantity: t.number() })) };
    const now = '2026-01-01T00:00:00Z';
    assert.ok(parseInputs(shape, { lines: [{ id: 'a', quantity: 1 }] }, now, false).problems.size > 0);
    assert.equal(parseInputs(shape, { lines: [{ quantity: 1 }] }, now, false).problems.size, 0);
  });
  test('a slip in an object written out is not dropped', () => {
    has(screen('  button "Send" -> POST /lines {lines: [{quantity: 1, qty: 2}]}\n'), '`qty` is not one of its fields', '`lines: (x in [{quantity: 1, qty: 2}]: {quantity: x.quantity})`');
  });
  test('a `??` in a list built with `:` still sends text', () => {
    clean(`api POST /names\n  allow anyone\n  input names: [Text]\nscreen Names\n  state first: Text? = none\n  button "Go" -> set first = "a"\n  button "Send" -> POST /names {names: n in [first] where n != none: n ?? ""}\n`);
  });
});

test('recording the signed-in role preserves its choice type in server writes', () => {
  const result = compile([{ file: 'events.lakon', text: `app "Log"
  users people: Person
  home Home

type Person
  email: Email
  role: owner | member

type Event
  id: Id
  authorRole: owner | member

table events: Event

api POST /events
  allow signedIn
  add e: Event = {authorRole: user.role}
  return e.id

screen Home
  button "Log" -> POST /events
` }]);
  assert.deepEqual(result.diagnostics, []);
  const folder = mkdtempSync(join(tmpdir(), 'lakon-role-'));
  try {
    writeServer(join(folder, 'roles'), sharedRuntime(folder), result.server);
    typecheckServers(folder, ['roles']);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('uneditable versions are validated by the server just like explicit values', () => {
  const text = `api POST /save
  allow anyone
  input version: Number whole min 1

screen Home
  state seen: Number = 1
  form "Save" -> POST /save
    field version: Number = seen
`;
  for (const action of ['/save', '/save {version: version}']) {
    const result = clean(text.replace('-> POST /save', '-> POST ' + action));
    assert.match(result.server.get('apis.ts')!, /whole/);
    assert.match(result.server.get('apis.ts')!, /min\(1\)/);
  }
});

test('a fixed value loaded by a conditional request never emits an empty JSX expression', () => {
  const result = clean(`api GET /article
  allow anyone
  return {version: 1, body: "draft"}

api POST /save
  allow anyone
  input version: Number
  input body: Text

screen Home
  state editing: Bool = true
  data article = GET /article when editing
  form "Save" -> POST /save when article != none
    field version: Number = article.version
    field body: Text "Body" = article.body
`);
  assert.doesNotMatch(result.files.get('Home.tsx')!, /&& \(\s*\)\}/);
  typecheck(new Map([['fixed', result.files]]));
});
