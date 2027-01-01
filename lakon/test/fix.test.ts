// `lakon check --fix`: what it writes, what it must never write by itself, and that a file it does not
// improve is left as it was.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { compile } from '../src/compile.ts';
import { fix } from '../src/fix.ts';

const APP = `app "A"
  home Main
  users people: Person

type Person
  id: Id
  email: Email
  role: admin | member

table people: Person
`;
const ITEM = `
type Item
  id: Id
  name: Text
  due: Date
  state: open | done

table items: Item

api GET /items
  allow signedIn
  return i in items

api GET /account
  allow signedIn
  return {loans: i in items}
`;
const screen = (body: string) => `${ITEM}
screen Main
  data list = GET /items
  data account = GET /account
${body}`;

const errors = (text: string) => compile([{ file: 'a.lakon', text }]).diagnostics;
const mend = (text: string) => fix([{ file: 'a.lakon', text }], (sources) => compile(sources).diagnostics);

/** The line as written, and as it should be after. */
const FIXED: [string, string, string][] = [
  ['a label written bare on a button', '  button Add item -> go Main\n', '  button "Add item" -> go Main\n'],
  ['one word for a label', '  button Refresh -> go Main\n', '  button "Refresh" -> go Main\n'],
  ['a list with no name for its items', '  list account.loans\n    text l.name\n', '  list l in account.loans\n    text l.name\n'],
  ['`disabled when`', '  button "Go" -> go Main disabled when count(list) == 0\n', '  button "Go" -> go Main disabled if count(list) == 0\n'],
  ['largest first, in another word', '  list i in list sort i.name descending\n    text i.name\n', '  list i in list sort i.name desc\n    text i.name\n'],
  ['smallest first, in a word', '  list i in list sort i.name ascending\n    text i.name\n', '  list i in list sort i.name\n    text i.name\n'],
  ['a method with one meaning', '  text "{list.count()}"\n', '  text "{count(list)}"\n'],
  ['the first of something with no item named', '  text "{first(e.name in list)}"\n', '  text "{first(e in list: e.name)}"\n'],
  ['the least of something with no item named', '  text "{min(e.due in list)}"\n', '  text "{min(e in list: e.due)}"\n'],
  ['`sort` with no item named', '  text "{first(list sort name)?.name}"\n', '  text "{first(x in list sort x.name)?.name}"\n'],
  ['`limit` with no item named', '  list i in list limit 1\n    text i.name\n  text "{count(list limit 1)}"\n', '  list i in list limit 1\n    text i.name\n  text "{count(x in list limit 1)}"\n'],
  ['the date last in a sum', '  text "{7d + today}"\n', '  text "{today + 7d}"\n'],
  ['two fixes on one line', '  list i in list\n    text "Late" when i.state = "done" && i.due < today\n', '  list i in list\n    text "Late" when i.state == done and i.due < today\n'],
];

for (const [name, before, after] of FIXED) {
  test(`--fix: ${name}`, () => {
    const done = mend(APP + screen(before));
    assert.deepEqual(done.diagnostics.map((d) => d.message), []);
    assert.equal(done.sources[0]!.text, APP + screen(after));
    assert.ok(done.changes.length);
  });
}

const PARTS = `
type Part
  on: Date

api POST /all
  allow signedIn
  input all: [Part]
  return {ok: true}
`;

/** Fixes outside a screen: what the whole file should become. */
const MAIN = '\nscreen Main\n  text "x"\n';

const FILES: [string, string, [string, string]][] = [
  ['a table type with no id', `${APP}\ntype Note\n  text: Text # said\n\ntable notes: Note\n${MAIN}`, ['type Note\n  text', 'type Note\n  id: Id\n  text']],
  [
    'a type with no table',
    `${APP}${MAIN}\ntype Note\n  id: Id\n  text: Text\n\napi POST /notes\n  allow signedIn\n  input text: Text max 9\n  add note: Note = {text: text}\n  return {ok: true}\n`,
    ['table notes: Note\ntable', '  return {ok: true}\ntable notes: Note\n'],
  ],
  [
    'a label before the name',
    APP + PARTS + screen('  form "Send" -> POST /all {all: parts}\n    rows parts "Part"\n      field "On" on: Date\n'),
    ['field "On" on: Date', 'field on: Date "On"'],
  ],
  ['a label after the starting value', APP + PARTS + screen('  form "Send" -> POST /all {all: parts}\n    rows parts "Part"\n      field on: Date = today "On"\n'), ['= today "On"', '"On" = today']],
  ['one tab', `${APP.replace('  home Main', '  tabs Main')}${screen('  text "x"\n')}`, ['tabs Main', 'home Main']],
  ['a currency in small letters', `${APP.replace('  home Main\n', '  home Main\n  currency eur\n')}${screen('  text "x"\n')}`, ['currency eur', 'currency EUR']],
  [
    '`required` before the list of its rows',
    APP + PARTS.replace('  on: Date', '  id: Id\n  on: Date') + screen('  form "Send" -> POST /all {all: parts}\n    rows parts required from i in list: "{i.name}"\n      field id: Id = i.id\n      field on: Date "On"\n'),
    ['parts required from i in list: "{i.name}"\n', 'parts from i in list: "{i.name}" required\n'],
  ],
  [
    'a label written bare on a field and on a button',
    `${APP}${screen('  form "Send" -> POST /n\n    field n: Text First name max 9\n')}\napi POST /n\n  allow signedIn\n  input n: Text max 9\n  return {ok: true}\n`,
    ['Text First name max', 'Text "First name" max'],
  ],
  [
    'words for a link, and Markdown written as text',
    'site "S"\n  url "https://example.com"\n\ntype Note\n  id: Id\n  body: Markdown\n\ntable notes: Note\n\napi GET /notes\n  allow anyone\n  return notes\n\npage Home at "/"\n  data all = GET /notes\n  list n in all\n    text n.body\n  link Read more -> go Home\n',
    ['text n.body', 'markdown n.body'],
  ],
  [
    '`const` in an api',
    `${APP}${screen('  text "x"\n')}\napi GET /n\n  allow signedIn\n  const n = count(items)\n  return {n: n}\n`,
    ['const n', 'let n'],
  ],
];

for (const [name, text, [from, to]] of FILES) {
  test(`--fix: ${name}`, () => {
    assert.ok(errors(text).length, 'the file is wrong as written');
    const done = mend(text);
    assert.deepEqual(done.diagnostics.map((d) => d.message), []);
    assert.ok(done.sources[0]!.text.includes(to) && !done.sources[0]!.text.includes(from), done.sources[0]!.text);
  });
}

test('line endings are kept', () => {
  const text = `${APP}\ntype Note\n  text: Text\n\ntable notes: Note\n${MAIN}`.replaceAll('\n', '\r\n');
  const done = mend(text);
  assert.equal(done.sources[0]!.text, text.replace('type Note\r\n', 'type Note\r\n  id: Id\r\n'));
  assert.deepEqual(done.changes, [{ file: 'a.lakon', line: 13, old: '', new: '  id: Id' }]);
});

/** Each has a `fix`, and it is one for the author to choose. */
const CHOICES: [string, string][] = [
  ['how money is rounded for `limit`', APP + screen('  state left: Money = 2\n  list i in list limit left\n    text i.name\n')],
  ['taking `whole` out', `${APP}\ntype Note\n  id: Id\n  goal: Text whole min 1\n\ntable notes: Note\n`],
  ['whose text the last words are', `${APP}${screen('  form "Add" -> POST /add\n    field kind: aa "One" | bb "Kind"\n')}\napi POST /add\n  allow signedIn\n  input kind: aa | bb\n  return {ok: true}\n`],
  ['a role in another case on `allow`', `${APP}${screen('  text "x"\n').replace('allow signedIn', 'allow Admin')}`],
  ['a role in another case in a `when`', APP + screen('  text "x" when user.role == Admin\n')],
  ['a role in quotes in a `when`', APP + screen('  text "x" when user.role == "admin"\n')],
  ['a role in another case in a filter of who asks', `${APP}${screen('  text "x"\n').replace('return i in items\n\napi GET /account', 'return i in items where user.role == Admin\n\napi GET /account')}`],
  ['which table signs in', `${APP.replace('users people:', 'users folk:')}${screen('  text "x"\n')}`],
  ['a depth written with tabs and spaces', APP + screen('  card\n  \t  text "x"\n')],
  ['who may open a screen', `${APP.replace('  home Main\n', '  home Main\n')}${screen('  text "x"\n').replace('allow signedIn', 'allow admin')}`],
];

test('a fix that is a choice is marked so, and never applied', () => {
  for (const [name, text] of CHOICES) {
    const found = errors(text).filter((d) => d.fix);
    assert.ok(found.length, `${name}: ${errors(text).map((d) => d.message)}`);
    assert.deepEqual(found.map((d) => d.safe), found.map(() => false), name);
    assert.equal(mend(text).sources[0]!.text, text, name);
  }
});

test('a role that is not one is not made into one', () => {
  for (const line of ['allow admni', 'allow anyon', 'allow "admin"']) {
    const text = `${APP}${screen('  text "x"\n').replace('allow signedIn', line)}`;
    assert.equal(mend(text).sources[0]!.text, text, line);
  }
});

test('bare words with a style word among them are not all taken for the label', () => {
  for (const line of ['  button Save quite -> go Main\n', '  button Save quiet -> go Main\n']) {
    assert.ok(!mend(APP + screen(line)).sources[0]!.text.includes('"Save '), line);
  }
});

test('a fix that would uncover another error is not written', () => {
  // With the name put right, the line compares text with a number.
  const text = APP + screen('  list i in list\n    text "x" when i.Name > 1\n');
  assert.ok(errors(text).some((d) => d.safe), errors(text).map((d) => d.message).join());
  assert.equal(mend(text).sources[0]!.text, text);
});

test('of two safe fixes where one helps, that one is written', () => {
  const text = APP + screen('  list i in list\n    text "x" when i.Name > 1\n  button "Go" -> go Main disabled when count(list) == 0\n');
  const done = mend(text);
  assert.equal(done.sources[0]!.text, text.replace('disabled when', 'disabled if'));
  assert.equal(done.changes.length, 1);
});

test('of several files, only what is mended is changed', () => {
  const other = 'screen Other\r\n  text "x" # kept\r\n';
  const done = fix([{ file: 'a.lakon', text: APP + screen('  button Refresh -> go Main\n') }, { file: 'b.lakon', text: other }], (sources) => compile(sources).diagnostics);
  assert.deepEqual(done.diagnostics, []);
  assert.equal(done.sources[1]!.text, other);
});

test('every fix says whether it is safe', () => {
  for (const [, before] of FIXED) for (const d of errors(APP + screen(before))) assert.equal(d.safe !== undefined, d.fix !== undefined, d.message);
});

test('braces are taken out only where the indentation already says the same', () => {
  const nested = (indent: string) => APP + screen(`  list i in list {\n${indent}text i.name\n  }\n`);
  assert.deepEqual(mend(nested('    ')).diagnostics, []);
  const flat = nested('  ');
  assert.equal(errors(flat).find((d) => d.fix)?.safe, false);
  assert.equal(mend(flat).sources[0]!.text, flat);
});

test('the command writes a file it improves, and leaves any other byte for byte', () => {
  const folder = mkdtempSync(join(tmpdir(), 'lakon-fix-'));
  const at = join(folder, 'a.lakon');
  const cli = join(import.meta.dirname, '../src/cli.ts');
  const run = () => {
    try {
      return { out: execFileSync(process.execPath, [cli, 'check', '--fix', '--json', at], { encoding: 'utf8' }), code: 0 };
    } catch (error) {
      const failed = error as { stdout: string; status: number };
      return { out: failed.stdout, code: failed.status };
    }
  };
  // Only an error with a choice to make, and one with none.
  const stuck = `${CHOICES[0]![1]}\ntable odd: Nothing\n`.replaceAll('\n', '\r\n');
  writeFileSync(at, stuck);
  assert.equal(run().code, 1);
  assert.equal(readFileSync(at, 'utf8'), stuck);

  writeFileSync(at, APP + screen('  button "Go" -> go Main disabled when count(list) == 0\n'));
  const fixed = run();
  assert.equal(fixed.code, 0);
  assert.equal(JSON.parse(fixed.out).changes.length, 1);
  assert.equal(readFileSync(at, 'utf8'), APP + screen('  button "Go" -> go Main disabled if count(list) == 0\n'));
  assert.deepEqual(readdirSync(folder), ['a.lakon']);
});

test('a correction in a wrapped reply edits only the original field line', () => {
  const text = `api GET /report
  allow anyone
  return {
    active: true,
    rows: n in [1, 2]: {
      label: n == 1 ? "One" : "Two"
    }
  }
`;
  const result = mend(text);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.sources[0]!.text, text.replace('n == 1 ? "One" : "Two"', '"One" if n == 1 else "Two"'));
});
