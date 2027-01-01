// 0.6.1, forms: what a button or a body reads of a field that may be empty.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import * as pure from '../../app/src/lakon/pure.ts';
import { compile } from '../src/compile.ts';
import * as format from '../src/server-format.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const HEAD = `app "A"
  home S

type P
  id: Id
  name: Text
  ref: Id?

table ps: P

api GET /ps
  allow anyone
  return ps

api POST /n
  allow anyone
  input a: Number?

api POST /x
  allow anyone
  input a: Number

api POST /i
  allow anyone
  input a: Id?

api POST /z
  allow anyone
  input a: Id

screen S
  data all = GET /ps
`;
const build = (screen: string) => compile([{ file: 'a.lakon', text: HEAD + screen }]);
const said = (screen: string) => build(screen).diagnostics.map((d) => d.message);
const made = (screen: string) => {
  const built = build(screen);
  assert.deepEqual(built.diagnostics.map((d) => d.message), []);
  typecheck(new Map([['forms', built.files]]));
  return built.files.get('S.tsx')!;
};

test('`??` on an empty field of a form keeps what it stands for, in a button of the form', () => {
  const code = made('  form "Send" -> POST /n\n    field a: Number? "A"\n    button "Go" -> POST /x {a: a ?? 0}\n');
  assert.match(code, /a: toNumber\(f\.a\) \?\? 0/);
});

test('a picked `Id?` is sent by the form to an input that may be none', () => {
  made('  form "Send" -> POST /i {a: a}\n    field a: Id? "P" from p in all: p.name\n');
});

test('a button of a form shown `when` a field is filled sends it where it is required', () => {
  made('  form "Send" -> POST /i\n    field a: Id? "P" from p in all: p.name\n    button "Go" -> POST /z {a: a} when a != none\n');
  made('  form "Send" -> POST /n\n    field a: Number? "A"\n    button "Go" -> POST /x {a: a} when a != none\n');
});

test('`?? ""` on a picked field, where an `Id` is required, is said to be no id, with what to write', () => {
  const found = said('  form "T" -> POST /z {a: a ?? ""}\n    field a: Id? "P" from p in all: p.name\n');
  assert.equal(found.length, 1);
  assert.match(found[0]!, /`""` is no id/);
  made('  form "T" -> POST /z {a: a}\n    field a: Id? "P" from p in all: p.name required\n');
});

const ORDER = `app "A"
  home S

type P
  id: Id
  name: Text

table ps: P

api GET /ps
  allow anyone
  return ps

type Line
  productId: Id
  qty: Number min 1

api POST /o
  allow anyone
  input lines: [Line]
  return count(lines)

screen S
  data products = GET /ps
`;

test('a field in `rows` picks an item with `from`, in each row', () => {
  const built = compile([{ file: 'a.lakon', text: `${ORDER}  form "Order" -> POST /o
    rows lines "Lines" max 5
      field productId: Id "Product" from p in products: p.name
      field qty: Number "Qty"
` }]);
  assert.deepEqual(built.diagnostics.map((d) => d.message), []);
  typecheck(new Map([['rows', built.files]]));
  const code = built.files.get('S.tsx')!;
  assert.match(code, /<PickField[\s\S]*?options=\{products\.map[\s\S]*?\{\.\.\.cell\('productId'\)\}/);
  // The screen waits for a list that only a field of a row reads.
  assert.match(code, /data=\{\[products\]\}|\{\(products\)/);
});

test('an item field in `rows` is an `Id`, and its list cannot read another field', () => {
  const found = (part: string) => compile([{ file: 'a.lakon', text: `${ORDER}  form "Order" -> POST /o {lines: lines}
    field name: Text "Name"
    rows lines "Lines"
      ${part}
      field qty: Number "Qty"
` }]).diagnostics.map((d) => d.message);
  assert.match(found('field productId: Text "Product" from p in products: p.name').join(), /its type is `Id`/);
  assert.match(found('field productId: Id "Product" from p in products where p.name == name: p.name').join(), /cannot read another field/);
});

test('a button of a form that posts its fields leaves the form as new', () => {
  const screen = (action: string) => made(`  form "Send" -> POST /n\n    field a: Number? "A"\n    button "Go" -> ${action}\n`);
  assert.match(screen('POST /n {a: a}'), /await screenData\.refresh\(\);\n\s+form\.reset\(\);/);
  // One that sends nothing typed leaves it.
  assert.doesNotMatch(screen('POST /x {a: 1}'), /form\.reset/);
  // Nor does one that sends a part of it, such as to check a price.
  assert.doesNotMatch(made('  form "Send" -> POST /n {a: a}\n    field a: Number? "A"\n    field b: Text? "B"\n    button "Go" -> POST /n {a: a}\n'), /form\.reset/);
});

test('a date field with `max` gives the picker that day', () => {
  const code = made('  form "Send" -> POST /n {a: a}\n    field d: Date "Day" max today\n    field a: Number? "A"\n');
  assert.match(code, /maximumDate=\{toDate\(today\(\)\)\}/);
});

test('a field with a start value and no label is sent and not shown', () => {
  const code = made('  text "x"\n\nscreen T(id: Id)\n  form "Send" -> POST /z\n    field a: Id = id\n').replace(/$/, '');
  assert.doesNotMatch(code, /TextField|PickField/);
  const sent = build('  text "x"\n\nscreen T(id: Id)\n  form "Send" -> POST /z\n    field a: Id = id\n').files.get('T.tsx')!;
  assert.match(sent, /a: f\.a/);
  assert.doesNotMatch(sent, /TextField|PickField/);
  assert.match(said('  form "Send" -> POST /z\n    field a: Id\n').join(), /needs a label/);
});

test('a page form has no field that is not shown', () => {
  const found = compile([{ file: 'a.lakon', text: 'site "S"\n\napi POST /a\n  allow anyone\n  input a: Number\n\npage Home at "/"\n  form "Send" -> POST /a\n    field a: Number = 1\n' }]).diagnostics.map((d) => d.message);
  assert.match(found.join(), /shows every field/);
});

test('a list of values is shown joined; a list of items says how', () => {
  const code = made('  text "Who: {(p in all: p.name)}"\n  text (p in all: p.name)\n  badge (p in all: p.name)\n');
  assert.match(code, /join\(', '\)/);
  assert.match(said('  text "{all}"\n').join(), /Write `\(a in all: a\.name\)` in place of `all`/);
  made('  text "{(a in all: a.name)}"\n');
});

test('`as decimal 2` has two decimals and no comma', () => {
  const code = made('  text "{sum(p in all: 1234.5) as decimal 2}"\n');
  assert.match(code, /decimal2\(/);
  assert.equal(format.decimal2(1234.5), '1234.50');
  assert.match(said('  text "{1 as decimal 4}"\n').join(), /`as decimal 2` has two/);
});

test('only a-z, A-Z and 0-9 are alphanumeric', () => {
  assert.ok(pure.alphanumeric('Ab9'));
  for (const text of ['Ä', 'café', 'a b', '']) assert.ok(!pure.alphanumeric(text), text);
});

test('latest first, items of one day come last added first; other ties stay', () => {
  const server = (body: string) => {
    const built = compile([{ file: 'a.lakon', text: `type N\n  id: Id\n  day: Date\n  size: Number\n\ntable ns: N\n\napi GET /a\n  allow anyone\n${body}\n` }]);
    assert.deepEqual(built.diagnostics.map((d) => d.message), []);
    return built.server.get('apis.ts')!;
  };
  assert.match(server('  return n in ns sort n.day desc'), /\.slice\(\)\.reverse\(\)/);
  assert.match(server('  let big = n in ns where n.size > 1\n  return n in big sort n.size, n.day desc'), /\.slice\(\)\.reverse\(\)/);
  for (const other of ['sort n.day', 'sort n.size desc']) assert.doesNotMatch(server(`  return n in ns ${other}`), /reverse/);
  // Sorted already, a list is not turned again: the second sort keeps the order of the first.
  assert.equal(server('  let first = n in ns sort n.day desc\n  return n in first sort n.day desc').match(/reverse/g)!.length, 1);
  // A screen sorts what an api sends in the order of the table the same way.
  const screen = (sent: string) => made(`  list p in all\n    text p.name\n`) && compile([{ file: 'a.lakon', text: `app "A"\n  home S\ntype N\n  id: Id\n  day: Date\ntable ns: N\napi GET /a\n  allow anyone\n  return ${sent}\nscreen S\n  data all = GET /a\n  list n in all sort n.day desc\n    text n.day\n` }]).files.get('S.tsx')!;
  assert.match(screen('ns'), /\.slice\(\)\.reverse\(\)/);
  assert.doesNotMatch(screen('n in ns sort n.day desc'), /reverse/);
});

test('a list of values is shown joined wherever a value is shown: screen, page and email', () => {
  const head = `type N
  id: Id
  tag: a | b
  day: Date
  cost: Money

table ns: N

api GET /a
  allow anyone
  return ns

flow tell(to: Email)
  send email to to "Tags {(n in ns: n.tag)}" "{(n in ns: n.day)} {(n in ns: n.cost)}"

api POST /t
  allow anyone
  input to: Email
  run tell(to)
`;
  const app = compile([{ file: 'a.lakon', text: `app "A"\n  home S\n${head}\nscreen S\n  data all = GET /a\n  stat "Days" (n in all: n.day)\n  text "{(n in all: n.cost)}"\n` }]);
  assert.deepEqual(app.diagnostics.map((d) => d.message), []);
  typecheck(new Map([['joined', app.files]]));
  const site = compile([{ file: 'a.lakon', text: `site "S"\n${head}\npage Home at "/"\n  data all = GET /a\n  title "{(n in all: n.tag)}"\n  text (n in all: n.day)\n  stat "Cost" (n in all: n.cost)\n  badge (n in all: n.tag)\n` }]);
  assert.deepEqual(site.diagnostics.map((d) => d.message), []);
  const temp = mkdtempSync(join(tmpdir(), 'lakon-v19-'));
  try {
    writeServer(join(temp, 'joined'), sharedRuntime(temp), site.server);
    typecheckServers(temp, ['joined']);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('a form that keeps a loaded value can be emptied by its button', () => {
  made('  form "Send" -> POST /i {a: a}\n    field a: Id? "P" from p in all: p.name = first(p in all).ref\n    button "Go" -> POST /i {a: a}\n');
});

test('`as decimal2` is not a way to write it, and `as decimal` keeps its comma', () => {
  assert.match(said('  text "{1 as decimal2}"\n').join(), /written `as decimal 2`/);
  assert.equal(format.decimal(1234.5), '1,234.5');
});
