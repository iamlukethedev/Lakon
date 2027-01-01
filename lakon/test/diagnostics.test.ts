import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compile } from '../src/compile.ts';
import { render, type Diagnostic } from '../src/diagnostics.ts';

// Nine lines, so the programs below start at file line 10; `line` in the table counts from the program.
const TYPES = `type O
  id: Id
  name: Text
  total: Money
  note: Text?
  at: DateTime
  due: Date
  status: open | shipped

`;

interface Expected {
  code: string;
  line: number;
  column: number;
  suggestion?: string;
  expected?: string[];
  fix?: string;
}

const run = (program: string): Diagnostic[] => compile([{ file: 'a.lakon', text: TYPES + program }]).diagnostics;
const list = (diagnostics: Diagnostic[]) => diagnostics.map((d) => `${d.line - 9}:${d.column} ${d.code} ${d.message}`);

/** A screen with one loaded record `o` and one loaded list `os`; the given lines start at line 4. */
const screen = (...lines: string[]) =>
  ['screen A', '  data o: O = GET /o', '  data os: [O] = GET /os', ...lines.map((line) => `  ${line}`), ''].join('\n');
const OTHER = 'screen B(id: Id)\n  text id\n';

const at = (code: string, line: number, column: number, more: Partial<Expected> = {}): Expected => ({ code, line, column, ...more });

const WRONG: [string, string, Expected[]][] = [
  ['tab indent', 'screen A\n\ttext "x"\n', [at('tab-indent', 2, 1, { fix: '  ' })]],
  ['one block indented too far', screen('card', '    text o.name', '    text o.id'), [at('bad-indent', 5, 1)]],
  ['odd indentation', screen(' text o.name', 'text o.id'), [at('bad-indent', 4, 1)]],
  ['children under a leaf', screen('text o.name', '  text o.id'), [at('unexpected-indent', 5, 5)]],
  ['unknown keyword', 'scren A\n  text "x"\n', [at('unknown-keyword', 1, 1, { suggestion: 'screen' })]],
  ['misspelt declaration', 'screen A\n  dat os: [O] = GET /o\n  list x in os\n    text x.name\n', [at('unknown-keyword', 2, 3, { suggestion: 'data' })]],
  ['unknown view', screen('colum', '  text o.name'), [at('unknown-view', 4, 3, { suggestion: 'column', fix: 'column' })]],
  ['unknown type', 'screen A\n  data x: Oo = GET /o\n  text x.name + 1\n', [at('unknown-type', 2, 11, { suggestion: 'O' })]],
  ['unknown field', screen('text o.nme'), [at('unknown-field', 4, 10, { suggestion: 'name' })]],
  ['unknown name', screen('text zzz.name'), [at('unknown-name', 4, 8)]],
  ['unknown function', screen('text total(os)'), [at('unknown-name', 4, 8, { expected: ['count', 'sum', 'avg', 'min', 'max', 'first', 'unique', 'random', 'days', 'hours', 'round', 'floor', 'ceil', 'sqrt', 'range', 'dates', 'weekday', 'year', 'month', 'hour', 'minute', 'codepoints', 'integer', 'lower', 'upper', 'replace', 'split', 'join', 'validEmail', 'alphanumeric', 'letters', 'digits', 'length', 'readingTime', 'plural', 'flat'] })]],
  ['unknown screen', screen('button "x" -> go Nope(1)'), [at('unknown-screen', 4, 20)]],
  ['unknown style word', screen('text o.name bld'), [at('unknown-style', 4, 15, { suggestion: 'bold' })]],
  ['style on the wrong view', screen('text o.name spread'), [at('bad-style', 4, 15)]],
  ['impossible choice', screen('text "x" when o.status == opne'), [at('bad-choice', 4, 29, { suggestion: 'open', expected: ['open', 'shipped'] })]],
  ['quoted choice', screen('text "x" when o.status == "open"'), [at('type-mismatch', 4, 29, { fix: 'open' })]],
  ['text compared with number', screen('text "x" when o.name > 1'), [at('type-mismatch', 4, 24)]],
  ['arithmetic on text', screen('text o.total + o.name'), [at('type-mismatch', 4, 16)]],
  ['money times money', screen('text o.total * o.total'), [at('type-mismatch', 4, 16)]],
  ['maybe none ordered', screen('text "x" when o.note < "a"'), [at('maybe-none', 4, 17)]],
  ['narrowing does not survive `or`', screen('text "x" when o.note != none or o.note < "a"'), [at('maybe-none', 4, 35)]],
  ['maybe none passed to a screen', screen('button "x" -> go B(o.note)') + OTHER, [at('maybe-none', 4, 22)]],
  ['wrong argument count', screen('button "x" -> go B') + OTHER, [at('wrong-arg-count', 4, 20)]],
  ['wrong argument type', screen('button "x" -> go B(o.total)') + OTHER, [at('wrong-arg-type', 4, 22)]],
  [
    'field rules that do not suit the type',
    'screen A\n  form "s" -> POST /x\n    field a: Bool "A" required\n    field b: Text "B" min today\n    field c: Number "C" lines 2\n    field d: x | y "D" max 5\n',
    [at('bad-field-rule', 3, 23), at('bad-field-rule', 4, 27), at('bad-field-rule', 5, 25), at('bad-field-rule', 6, 24)],
  ],
  ['field with no input type', 'screen A\n  form "s" -> POST /x\n    field a: [Text] "A"\n', [at('bad-field-type', 3, 14)]],
  ['select on a number', screen('state q: Number = 0', 'select q "Q"'), [at('type-mismatch', 5, 10)]],
  ['search on a choice', screen('state q: a | b = a', 'search q "Q"'), [at('type-mismatch', 5, 10)]],
  ['toggle on text', screen('state q: Text = ""', 'toggle q "Q"'), [at('type-mismatch', 5, 10)]],
  ['input for a missing state', screen('search q "Q"'), [at('unknown-name', 4, 10)]],
  ['set the wrong type', screen('state q: Number = 0', 'button "x" -> set q = "a"'), [at('bad-assign', 5, 25)]],
  ['starting value of the wrong type', screen('state q: Bool = 1'), [at('bad-assign', 4, 19)]],
  ['condition that is not Bool', screen('text "x" when o.total'), [at('not-bool', 4, 17)]],
  ['unclosed string', screen('text "abc', 'button "x -> back'), [at('unclosed-string', 4, 8), at('unclosed-string', 5, 10)]],
  ['unclosed interpolation', screen('text "a {o.name"'), [at('unclosed-interpolation', 4, 11)]],
  ['duplicate state and screen', screen('state o: Text = ""') + 'screen A\n  text "x"\n', [at('duplicate-name', 4, 9), at('duplicate-name', 5, 8)]],
  ['app with one tab', 'app "Deliveries"\n  tabs A\nscreen A\n  text "x"\n', [at('bad-app', 2, 3)]],
  ['button without an action', screen('button "x"'), [at('missing-action', 4, 3)]],
  ['container with nothing in it', screen('row spread', 'text "x"'), [at('empty-view', 4, 3)]],
  ['list without an item name', screen('list os', '  text "x"'), [at('syntax', 4, 10)]],
  ['broken list line does not cascade', screen('list x in os sort', '  text x.name'), [at('syntax', 4, 20)]],
  ['bare word in a request body', screen('button "x" -> PATCH /x {status: nope}'), [at('unknown-name', 4, 35)]],
  [
    'several independent errors at once',
    screen(
      'list x in os',
      '  text x.nme',
      '  badge x.status dange if x.status == opne else muted',
      '  text x.total + x.name',
      'button "x" -> go Nope',
      'text now + 1',
    ),
    [
      at('unknown-field', 5, 12, { suggestion: 'name' }),
      at('unknown-style', 6, 20, { suggestion: 'danger' }),
      at('bad-choice', 6, 41, { suggestion: 'open' }),
      at('type-mismatch', 7, 18),
      at('unknown-screen', 8, 20),
      at('type-mismatch', 9, 12),
    ],
  ],
];

for (const [name, program, expected] of WRONG) {
  test(name, () => {
    const actual = run(program);
    const shown = list(actual).join('\n');
    assert.deepEqual(
      actual.map((d) => [d.code, d.line - 9, d.column]),
      expected.map((d) => [d.code, d.line, d.column]),
      shown,
    );
    expected.forEach((want, index) => {
      const got = actual[index]!;
      if (want.suggestion) assert.equal(got.suggestion, want.suggestion, shown);
      if (want.expected) assert.deepEqual(got.expected, want.expected, shown);
      if (want.fix) assert.equal(got.fix?.map((edit) => edit.replacement).join(), want.fix, shown);
      assert.ok(got.length >= 1 && got.file === 'a.lakon' && got.message.length > 0);
    });
  });
}

const VALID: [string, string][] = [
  ['narrowing through `and`', screen('text "x" when o.note != none and o.note contains "a"')],
  ['narrowing through `or` after == none', screen('text "x" when o.note == none or o.note contains "a"')],
  ['narrowing through `not`', screen('text "x" when not (o.note == none) and o.note contains "a"')],
  ['narrowing through `if else`', screen('text "y" if o.note == none else "x" if o.note contains "a" else o.note')],
  ['narrowing through `when`, written last', screen('text "x" if o.note contains "a" else "y" when o.note != none')],
  ['narrowing through `where`', screen('let n = x in os where x.note != none and x.note contains "a" sort x.note', 'text count(n)')],
  ['narrowing reaches list children', screen('list x in os where x.note != none', '  text "y" when x.note contains "a"')],
  ['showing none is fine', screen('text o.note', 'text "{o.note}"')],
  ['a name that cannot be compared leaves the choice word', screen('state open: Bool = false', 'text "x" when o.status == open and open == o.status')],
  ['overlapping choices compare', screen('state f: all | open = all', 'text "x" when f == all or o.status == f')],
  ['bare word on the left', screen('text "x" when open == o.status')],
  ['membership in a let', screen('state f: open | shipped = open', 'let yes = f in [open]', 'text "x" when yes')],
  ['field names that look like keywords', 'type P\n  title: Text\n  data: Text\nscreen A\n  data p: P = GET /p\n  text p.title title\n  text p.data\n'],
  ['comments and blank lines', 'screen A # one\n\n  # two\n  text "# not a comment {1}" # three\n'],
  ['conditional style on a button', screen('button "x" danger if o.total > 1 else muted -> back')],
  ['Money with Number', screen('text o.total + 1 as money', 'text "x" when o.total > 5')],
  ['a possibly empty field compared with ==', 'screen A\n  form "s" -> POST /x\n    field k: a | b "K" required\n    field w: Text "W" when k == a\n'],
];

for (const [name, program] of VALID) {
  test(`valid: ${name}`, () => assert.deepEqual(list(run(program)), []));
}

test('the human form shows the source line with a caret', () => {
  const source = TYPES + screen('text o.nme');
  const [diagnostic] = compile([{ file: 'a.lakon', text: source }]).diagnostics;
  assert.equal(
    render(diagnostic!, source),
    'a.lakon:13:10 error[unknown-field]: `O` has no field `nme`. Did you mean `name`?\n' +
      '  13 |   text o.nme\n' +
      '     |          ^^^\n' +
      '  expected one of: id, name, total, note, at, due, status',
  );
});

test('a project shares types and screens across files', () => {
  const { diagnostics, files } = compile([
    { file: 'a.lakon', text: 'screen A\n  data x: [T] = GET /t\n  list t in x -> go B(t.id)\n    text t.id\n' },
    { file: 'b.lakon', text: 'type T\n  id: Id\nscreen B(id: Id)\n  text id\n' },
  ]);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual([...files.keys()], ['types.ts', 'params.ts', 'A.tsx', 'B.tsx', 'index.ts']);
});
