// One test per finding of the review, and the reviewer's own screens.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { compile, type Source } from '../src/compile.ts';
import type { Diagnostic } from '../src/diagnostics.ts';
import { typecheck } from './support.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

const TYPES = `type O
  id: Id
  name: Text
  total: Money
  note: Text?
  at: DateTime
  due: Date
  status: open | shipped
  paid: Bool

`;
/** `screen A` with a loaded `o`; the given lines start at line 3 of the program. */
const screen = (...lines: string[]) => ['screen A', '  data o: O = GET /o', ...lines.map((line) => `  ${line}`), ''].join('\n');
const run = (program: string) => compile([{ file: 'a.lakon', text: TYPES + program }]);
const codes = (diagnostics: Diagnostic[]) => diagnostics.map((d) => `${d.line - 10}:${d.column} ${d.code} ${d.message}`);
const clean = (program: string) => assert.deepEqual(codes(run(program).diagnostics), []);
const only = (program: string): Diagnostic => {
  const { diagnostics } = run(program);
  assert.equal(diagnostics.length, 1, codes(diagnostics).join('\n'));
  return diagnostics[0]!;
};
const fixed = (diagnostic: Diagnostic) => diagnostic.fix?.map((edit) => edit.replacement).join('|');

const apply = (text: string, diagnostics: Diagnostic[]) => {
  const lines = text.split('\n');
  const edits = diagnostics.flatMap((d) => d.fix ?? []).sort((a, b) => b.line - a.line || b.column - a.column);
  for (const { line, column, length, replacement } of edits) {
    const row = lines[line - 1]!;
    lines[line - 1] = row.slice(0, column - 1) + replacement + row.slice(column - 1 + length);
  }
  return lines.join('\n');
};

const output = (program: string, name: string) => {
  const result = run(program);
  assert.deepEqual(codes(result.diagnostics), []);
  typecheck(new Map([[name, result.files]]));
  return result.files;
};

test('1: reads of defaulted number, money and date fields type-check', () => {
  output(
    screen(
      'form "Save" -> POST /t {cost: miles * 2} then go B(miles, start)',
      '  field miles: Number "Miles" = 1 required min 1',
      '  field start: Date "Start" = today required',
      '  field end: Date "End" required min start',
      '  field lift: Bool "Lift" = false when miles > 20',
      '  field total: Money "Total" = 10 required',
      '  field deposit: Money "Deposit" required max total',
      '  field late: Text "Why" required when start > today and miles != none',
    ) + 'screen B(n: Number, d: Date)\n  text n\n  text d\n',
    'one',
  );
});

test('2: a declared choice word is accepted in a request body', () => {
  const files = output(screen('button "x" -> PATCH /x {status: shipped}'), 'two');
  assert.match(files.get('A.tsx')!, /status: 'shipped'/);
});

test('2: fixes in request bodies are only given when certain', () => {
  const body = (word: string) => only(screen(`button "x" -> PATCH /x {v: ${word}}`));
  for (const [word, want] of [['True', 'true'], ['False', 'false'], ['null', 'none'], ['undefined', 'none'], ['Open', 'open'], ['SHIPPED', 'shipped']]) {
    assert.equal(fixed(body(word!)), want, word);
  }
  assert.equal(body('tru').fix, undefined);
  assert.equal(body('shiped').fix, undefined);
  assert.equal(body('shiped').suggestion, 'shipped');
  const paid = run(screen('let paids = 1', 'button "x" -> PATCH /x {v: paid}')).diagnostics;
  assert.equal(paid.length, 1);
  assert.equal(paid[0]!.fix, undefined);
  for (const word of ['tru', 'nil', 'paid', 'yes']) assert.doesNotMatch(body(word).message, /"/);
});

test('2: an uncertain misspelling keeps the suggestion and drops the fix', () => {
  for (const line of ['text o.nme', 'text "x" when o.status == opne', 'let paids = 1\n  text paid']) {
    for (const diagnostic of run(screen(line)).diagnostics) assert.equal(diagnostic.fix, undefined, diagnostic.message);
  }
});

test('3: a file indented by 3, 4 or tabs gets one error whose fixes recover it', () => {
  const folder = join(root, 'examples');
  const sources: Source[] = readdirSync(folder).filter((f) => f.endsWith('.lakon')).map((file) => ({ file, text: readFileSync(join(folder, file), 'utf8') }));
  const expected = compile(sources).files;
  for (const unit of ['   ', '    ', '\t']) {
    const bad = sources.map(({ file, text }) => ({
      file,
      text: text.replace(/^( +)/gm, (spaces) => unit.repeat(spaces.length / 2)),
    }));
    const { diagnostics } = compile(bad);
    assert.deepEqual(diagnostics.map((d) => d.file).sort(), sources.map((s) => s.file).sort(), JSON.stringify(unit));
    const repaired = bad.map(({ file, text }) => ({ file, text: apply(text, diagnostics.filter((d) => d.file === file)) }));
    const result = compile(repaired);
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.files, expected);
  }
});

test('6: `set` to a possibly empty value forgets the `!= none` check', () => {
  const chain = (value: string, after: string) =>
    screen('state picked: Id? = none', `button "x" when picked != none -> set picked = ${value} then ${after}`) + 'screen B(id: Id)\n  text id\n';
  assert.equal(only(chain('none', 'go B(picked)')).code, 'maybe-none');
  assert.equal(only(chain('o.note', 'go B(picked)')).code, 'maybe-none');
  clean(chain('o.id', 'go B(picked)'));
});

test('10: `form` and other views take `when` on either side of style words', () => {
  output(
    screen(
      'form "Save" when o.paid -> POST /x',
      '  field a: Text "A"',
      'text "a" when o.paid bold muted',
      'text "b" bold when o.paid muted',
      'button "c" when o.paid danger -> refresh',
      'column when o.paid',
      '  text "c"',
    ),
    'ten',
  );
});

test('11: a required field is present in its own action, and limits may name empty fields', () => {
  output(
    screen(
      'form "Go" -> POST /x {total: n * 2} then go B(n, d, k, t)',
      '  field n: Number "N" required',
      '  field d: Date "D" required',
      '  field k: a | b "K" required',
      '  field t: Text? "T" required',
      '  field e: Date "E" required min d',
      '  field m: Number "M" max n',
      '  field s: Text? "S" max m',
    ) + 'screen B(n: Number, d: Date, k: a | b, t: Text)\n  text n\n',
    'eleven',
  );
});

test('12: `{expr}` works in field labels', () => {
  const files = output(screen('form "Pay {o.name}" -> POST /x', '  field a: Money "Amount for {o.name}"', '  field b: Text "After {a}"'), 'twelve');
  assert.match(files.get('A.tsx')!, /label=\{`Amount for \$\{o\.name\}`\}/);
});

test('13: a DateTime compares with a Date or today by calendar day', () => {
  output(
    screen('text "a" when o.at == today', 'text "b" when o.at > o.due', 'text "c" when o.due <= now', 'text "d" when o.at in [today]'),
    'thirteen',
  );
});

test('14: a name that hides a choice word is named', () => {
  const diagnostic = only(screen('state shipped: open | shipped = open', 'text "x" when o.status == shipped'));
  assert.match(diagnostic.message, /choice `shipped` or the state `shipped`.*Rename/);
});

test('15: `== null` is one error with the fix `none`', () => {
  for (const line of ['text "x" when o.note == null', 'text o.note when o.note != null and o.note contains "a"']) {
    assert.equal(fixed(only(screen(line))), 'none');
  }
});

test('16: a conditional button label is one error that says what to do', () => {
  const diagnostic = only(screen('button "Save" if o.paid else "Edit" -> refresh'));
  assert.match(diagnostic.message, /two buttons.*`when`/);
});

test('17: a screen parameter may be optional', () => {
  output(screen('button "x" -> go B(none)', 'button "y" -> go B(o.note)') + 'screen B(name: Text?)\n  text name\n  text "x" when name != none and name contains "a"\n', 'optional');
});

test('minor: names that collide with generated code', () => {
  const program =
    'type ScreenProps\n  id: Id\ntype NewValues\n  name: Text\ntype any\n  id: Id\ntype string\n  id: Id\n' +
    'screen New\n  data f: NewValues = GET /v\n  data f_: any = GET /w\n  data p: [ScreenProps] = GET /p\n  data s: string = GET /s\n' +
    '  let valueOf = 1\n  text valueOf\n  text f.name\n  text f_.id\n  text s.id\n  list x in p\n    text x.id\n' +
    '  form "s" -> POST /x\n    field name: Text "N" = f.name\n  use map(a: 1)\n';
  output(program, 'names');
  assert.equal(only(screen('text valueOf')).code, 'unknown-name');
  assert.equal(only(screen('text constructor')).code, 'unknown-name');
});

test('the behaviour fixtures type-check', () => {
  const folder = join(root, 'test/fixtures/behaviour');
  const result = compile([{ file: 'behaviour.lakon', text: readFileSync(join(folder, 'behaviour.lakon'), 'utf8') }]);
  assert.deepEqual(result.diagnostics, []);
  typecheck(new Map([['behaviour', result.files]]));
});

/** Screens of the review that the spec does not allow, with the errors they must give. */
const REJECTED: Record<string, [code: string, file: string, line: number][]> = {
  // `success` is not a button style.
  s19: [['bad-style', 'Approvals.lakon', 11]],
};

test('the reviewer’s screens compile and type-check, or give the expected error', () => {
  const folder = join(root, 'test/fixtures/review');
  const projects = new Map<string, Map<string, string>>();
  const names = readdirSync(folder).sort();
  assert.equal(names.length, 22);
  for (const name of names) {
    const sources = readdirSync(join(folder, name)).map((file) => ({ file, text: readFileSync(join(folder, name, file), 'utf8') }));
    const { diagnostics, files } = compile(sources);
    assert.deepEqual(diagnostics.map((d) => [d.code, d.file, d.line]), REJECTED[name] ?? [], `${name}: ${diagnostics.map((d) => d.message).join(' / ')}`);
    if (!REJECTED[name]) projects.set(name, files);
  }
  typecheck(projects);
});

test('a bad indent that could mean a child or a sibling gets no fix', () => {
  const indented = run('screen A\n  row\n  text "a"\n   text "b"\n').diagnostics.find((d) => d.code === 'bad-indent')!;
  assert.equal(indented.fix, undefined);
  for (const program of ['screen A\n  card\n    text "a"\n   text "b"\n']) {
    for (const diagnostic of run(program).diagnostics) if (diagnostic.code === 'bad-indent' && diagnostic.line === 14) assert.equal(diagnostic.fix, undefined);
  }
});

test('reads of every kind of form field type-check wherever an action can use them', () => {
  const types: [type: string, start: string][] = [
    ['Number', '1'],
    ['Money', '1'],
    ['Date', 'today'],
    ['Text', '"a"'],
    ['Email', '"a@b.c"'],
    ['Bool', 'true'],
    ['a | b', 'a'],
  ];
  let program = '';
  let n = 0;
  for (const [type, start] of types) {
    for (const optional of ['', '?']) {
      for (const fallback of ['', ` = ${start}`]) {
        for (const required of ['', ' required']) {
          for (const when of ['', ' when on']) {
            if (type === 'Bool' && required) continue;
            const spelled = optional && type === 'a | b' ? 'a | b?' : type + optional;
            const present = !when && (required !== '' || !optional);
            const number = type === 'Number' || type === 'Money';
            const limit = number ? ' max other' : type === 'Date' ? ' min day' : type === 'Text' ? ' max other' : '';
            const read = type === 'Bool' ? 'x' : number ? 'x > 1' : type === 'Date' ? 'x > today' : type === 'a | b' ? 'x == a' : 'x contains "a"';
            // Only a `T`, not a `T?`, that always starts with something may be compared unchecked.
            const plain = !optional && (type === 'Bool' || type === 'Text' || type === 'Email' || fallback !== '');
            const guarded = plain ? read : `x != none and ${read}`;
            const sum = number && (required !== '' || !optional) ? ', d: x * 2' : '';
            const go = present || optional ? ` then go T${n}(x)` : '';
            program +=
              `screen S${n}\n  state on: Bool = false\n  toggle on "On"\n  form "s" -> POST /x {v: x${sum}, w: later} then confirm "{x}?" then toast "{x}"${go}\n` +
              `    field other: Number "O"\n    field day: Date "D"\n` +
              `    field x: ${spelled} "X"${fallback}${required}${limit}${when}\n` +
              `    field later: Text "L {x}" when ${guarded}\n`;
            if (go) program += `screen T${n}(p: ${spelled.endsWith('?') && present ? spelled.slice(0, -1) : spelled})\n  text p\n`;
            n++;
          }
        }
      }
    }
  }
  output(program, 'matrix');
});

test('a message after navigating is shown before it', () => {
  const { diagnostics, files } = run(screen('button "Save" -> POST /save then back then toast "Saved"'));
  assert.deepEqual(codes(diagnostics), []);
  const code = files.get('A.tsx')!;
  assert.ok(code.indexOf("toast('Saved')") > code.indexOf('await api('));
  assert.ok(code.indexOf("toast('Saved')") < code.indexOf('navigation.goBack()'));
});

test('a label may choose its words using a parenthesized expression', () => {
  const result = run(screen('section ("Paid" if o.paid else "Pending")', '  text o.name', 'button ("Close" if o.paid else "Cancel") -> back'));
  assert.deepEqual(codes(result.diagnostics), []);
  const code = result.files.get('A.tsx')!;
  assert.match(code, /o\.paid \? 'Paid' : 'Pending'/);
  assert.match(code, /o\.paid \? 'Close' : 'Cancel'/);
});

test('a form button sending the same input twice emits one error mapping', () => {
  const source = `screen Save
  state current: Number = 1
  form "Save" -> POST /save
    field version: Number = current
    field title: Text "Title" required
    button "Publish" -> POST /save {title: title, version: current} as saved then set current = saved.version then POST /publish {version: saved.version}
api POST /save
  allow anyone
  input title: Text
  input version: Number
  return {version: version + 1}
api POST /publish
  allow anyone
  input version: Number
  return version
`;
  const result = run(source);
  assert.deepEqual(codes(result.diagnostics), []);
  const code = result.files.get('Save.tsx')!;
  assert.match(code, /}, { version: '' }\);/);
  typecheck(new Map([['twoRequests', result.files]]));
});

test('section titles accept the same formatting and conditional expressions as text', () => {
  const program = screen('section o.due as date icon clock', '  text o.name', 'section "Done" if o.paid else "Open" when o.total > 0', '  text o.name');
  const result = run(program);
  assert.deepEqual(codes(result.diagnostics), []);
  const code = result.files.get('A.tsx')!;
  assert.match(code, /o\.paid \? 'Done' : 'Open'/);
  assert.match(code, /o\.due/);
});
