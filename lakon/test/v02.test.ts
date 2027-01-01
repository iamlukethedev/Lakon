// What v0.2 changed on the screen side.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';

import * as pure from '../../app/src/lakon/pure.ts';
import { compile } from '../src/compile.ts';
import type { Diagnostic } from '../src/diagnostics.ts';
import { root, typecheck, UNSAFE } from './support.ts';

const TYPES = `type O
  id: Id
  name: Text
  note: Text?
  other: Text?
  total: Money
  qty: Number
  score: Number?
  at: DateTime
  done: DateTime?
  due: Date
  dueOn: Date?
  paid: Bool
  flag: Bool?
  status: open | shipped
  tags: [Text]?
  end: DateTime?

`;
const OFFSET = TYPES.split('\n').length - 1;
const screen = (...lines: string[]) =>
  ['screen A', '  data o: O = GET /o', '  data os: [O] = GET /os', ...lines.map((line) => `  ${line}`), ''].join('\n');
const run = (program: string) => compile([{ file: 'a.lakon', text: TYPES + program }]);
const shown = (diagnostics: Diagnostic[]) => diagnostics.map((d) => `${d.line - OFFSET}:${d.column} ${d.code} ${d.message}`);
const clean = (program: string) => {
  const result = run(program);
  assert.deepEqual(shown(result.diagnostics), []);
  for (const content of result.files.values()) assert.doesNotMatch(content, UNSAFE);
  return result.files;
};
const only = (program: string): Diagnostic => {
  const { diagnostics } = run(program);
  assert.equal(diagnostics.length, 1, shown(diagnostics).join('\n') || 'no diagnostics');
  return diagnostics[0]!;
};
const apply = (text: string, diagnostics: Diagnostic[]) => {
  const lines = text.split('\n');
  const edits = diagnostics.flatMap((d) => d.fix ?? []).sort((a, b) => b.line - a.line || b.column - a.column);
  for (const { line, column, length, replacement } of edits) {
    const row = lines[line - 1]!;
    lines[line - 1] = row.slice(0, column - 1) + replacement + row.slice(column - 1 + length);
  }
  return lines.join('\n');
};

/** Evaluates `let` lines of the generated code over a record and a list. */
function evaluate(o: object, os: object[], lets: Record<string, string>): Record<string, unknown> {
  const lines = Object.entries(lets).map(([name, expression]) => `let v_${name} = ${expression}`);
  const files = clean(screen(...lines, 'text "x"'));
  const emitted = files.get('A.tsx')!.split('\n').filter((line) => /^\s*const v_\w+ = .*;$/.test(line));
  assert.equal(emitted.length, lines.length);
  const names = Object.keys(lets).map((name) => `${name}: v_${name}`);
  const code = stripTypeScriptTypes(`function go() {\n${emitted.join('\n')}\nreturn { ${names.join(', ')} };\n}`);
  const helpers = { ...pure, o, os };
  return new Function(...Object.keys(helpers), `${code}\nreturn go();`)(...Object.values(helpers)) as Record<string, unknown>;
}

// 4. sort

test('4: sort takes several keys, each with its own direction, Bool false first, none last', () => {
  const row = (id: string, paid: boolean, qty: number, score?: number | null) => ({ id, paid, qty, score, flag: undefined });
  const os = [row('a', true, 1, 1), row('b', false, 1, null), row('c', false, 2, 5), row('d', false, 1, 3), row('e', true, 9)];
  const result = evaluate({}, os, {
    two: 'x in os sort x.paid, x.qty desc',
    bool: 'x in os sort x.paid desc, x.id desc',
    none: 'x in os sort x.paid, x.score desc',
    sum: 'x in os sort x.qty * 2, x.id',
    test: 'x in os sort x.qty > 1, x.id',
    maybe: 'x in os sort x.flag, x.id desc',
  });
  const ids = (value: unknown) => (value as { id: string }[]).map((r) => r.id).join('');
  assert.equal(ids(result.two), 'cbdea');
  assert.equal(ids(result.bool), 'eadcb');
  assert.equal(ids(result.none), 'cdbae');
  assert.equal(ids(result.sum), 'abdce');
  assert.equal(ids(result.test), 'abdce');
  assert.equal(ids(result.maybe), 'edcba');
});

test('4: several keys work in lists, bars and aggregates; unsortable keys are errors', () => {
  typecheck(
    new Map([
      [
        'sort',
        clean(
          screen(
            'list x in os where x.paid sort x.paid, x.due desc, x.done, x.status, x.name desc',
            '  text x.name',
            'bars x in os sort x.paid, x.qty desc: x.name, x.qty',
            'text count(x in os sort x.paid, x.name)',
            'text sum(x in os sort x.paid, x.name: x.qty)',
          ),
        ),
      ],
    ]),
  );
  assert.equal(only(screen('list x in os sort x.paid, x', '  text x.name')).code, 'type-mismatch');
  assert.match(only(screen('list x in os sort x.due as date', '  text x.name')).message, /without `as`/);
});

// 5. `as` binds tighter than `if else`

test('5: `as` formats what is before it', () => {
  const files = clean(screen('text o.end as time if o.end != none else "now"', 'text o.qty * o.total as money', 'text "{o.total as money if o.paid else "-"}"'));
  const code = files.get('A.tsx')!;
  assert.match(code, /o\.end!?\)? *\? time\(o\.end!?\) : 'now'|has\(o\.end\) \? time\(o\.end!\) : 'now'/);
  assert.match(code, /money\(cents\(o\.qty \* o\.total\)\)/);
  typecheck(new Map([['as', files]]));
});

const AS: [line: string, corrected: string][] = [
  ['text o.total if o.paid else "now"', 'text o.total as money if o.paid else "now"'],
  ['text o.at if o.paid else "now"', 'text o.at as datetime if o.paid else "now"'],
  ['text "-" if o.paid else o.due', 'text "-" if o.paid else o.due as date'],
  ['text o.qty if o.paid else "none"', 'text "{o.qty}" if o.paid else "none"'],
  ['text o.total as money if o.paid else o.total', 'text o.total as money if o.paid else o.total as money'],
  ['text o.at as time if o.paid else o.done', 'text o.at as time if o.paid else o.done as time'],
];

for (const [line, corrected] of AS) {
  test(`5: \`${line}\` is one error showing the corrected line`, () => {
    const diagnostic = only(screen(line));
    assert.ok(diagnostic.message.includes(`\`${corrected}\``), diagnostic.message);
    clean(screen(corrected));
  });
}

test('5: `as` on only the last of two alike branches asks for both or parentheses', () => {
  for (const [line, both, grouped] of [
    ['text o.total if o.paid else o.total * 2 as money', 'text o.total as money if o.paid else o.total * 2 as money', 'text (o.total if o.paid else o.total * 2) as money'],
    ['text "{o.at if o.paid else o.done as time}"', 'text "{o.at as time if o.paid else o.done as time}"', 'text "{(o.at if o.paid else o.done) as time}"'],
  ]) {
    const diagnostic = only(screen(line!));
    assert.ok(diagnostic.message.includes(`\`${both}\``) && diagnostic.message.includes(`\`${grouped}\``), diagnostic.message);
    clean(screen(both!));
    clean(screen(grouped!));
  }
  // A parenthesised condition is kept in the corrected line.
  assert.ok(only(screen('text o.total if (o.paid or o.qty > 1) else o.total as money')).message.includes('`text (o.total if (o.paid or o.qty > 1) else o.total) as money`'));
});

// 6. `T?` unchecked

test('6: equality, `in` and `contains` take a `T?` unchecked, whether null or missing', () => {
  const lets = {
    both: 'o.note == o.other',
    differ: 'o.note != o.other',
    literal: 'o.note == "a"',
    notLiteral: 'o.note != "a"',
    number: 'o.score == 1',
    dates: 'o.dueOn == today',
    times: 'o.done == o.end',
    mixed: 'o.done == o.dueOn',
    inside: 'o.note in ["a", "b"]',
    member: 'o.note in o.tags',
    nowhere: '"a" in o.tags',
    dated: 'o.dueOn in [today]',
    listDated: 'today in [o.dueOn, o.dueOn]',
    has: 'o.note contains "a"',
    hasNone: 'o.name contains o.note',
    bare: 'none == none',
    noneHas: 'none contains "a"',
  };
  const empty = { both: true, differ: false, literal: false, notLiteral: true, number: false, dates: false, times: true, mixed: true, inside: false, member: false, nowhere: false, dated: false, listDated: false, has: false, hasNone: false, bare: true, noneHas: false };
  assert.deepEqual(evaluate({ name: 'abc' }, [], lets), empty);
  assert.deepEqual(evaluate({ name: 'abc', note: null, other: undefined, score: null, dueOn: null, done: null, end: undefined, tags: null }, [], lets), empty);
  // One empty side.
  const one = evaluate({ name: 'abc', note: 'a', done: new Date().toISOString() }, [], lets);
  assert.deepEqual([one.both, one.differ, one.times, one.mixed, one.has, one.hasNone, one.inside], [false, true, false, false, true, true, true]);
  typecheck(new Map([['optional', clean(screen(...Object.entries(lets).map(([n, e]) => `let ${n} = ${e}`), ...Object.keys(lets).map((n) => `text ${n}`)))]]));
});

test('6: ordering still needs the check, also of a sum', () => {
  for (const line of ['text "x" when o.score > 1', 'text "x" when o.score + 1 > 2', 'text "x" when o.dueOn <= today']) {
    assert.equal(only(screen(line)).code, 'maybe-none', line);
  }
  // Arithmetic itself gives `none`.
  clean(screen('text o.score + 1'));
});

// 7. spaces around the searched-for text

test('7: `contains` ignores spaces around what is searched for', () => {
  // What a `search` box holds is trimmed where it is compared; a written `" "` means a space.
  const found = clean(['screen S', '  state q: Text = ""', '  data r: [O] = GET /s', '  search q "Find"', '  list x in r where x.name contains q', '    text x.name'].join('\n') + '\n');
  assert.match(found.get('S.tsx')!, /contains\(x\.name, q\.trim\(\)\)/);
  assert.equal(pure.contains('Box', ''), true);
  assert.equal(pure.contains('Box of pens', ' of '), true);
  assert.equal(pure.contains('Box', ' '), false);
  assert.equal(pure.contains('New York', 'w Y'), true);
  assert.equal(pure.contains(' x', 'xx '), false);
});

test('7: a search term in a request path is sent without surrounding spaces, and other state is not touched', () => {
  const files = clean(
    ['screen S', '  state q: Text = ""', '  state raw: Text = ""', '  data r: [O] = GET /s?q={q}&r={raw}', '  search q "Find"', '  list x in r', '    text x.name', '  button "go" -> POST /log/{q}'].join('\n') + '\n',
  );
  const code = files.get('S.tsx')!;
  assert.match(code, /\$\{q\.trim\(\)\}&r=\$\{raw\}/);
  assert.match(code, /\/log\/\$\{live\.current\.q\.trim\(\)\}|\/log\/\$\{q\.trim\(\)\}/);
  assert.match(code, /value=\{q\}/);
});

// 8. title

test('8: a title is any Text, quoted or not', () => {
  const files = clean(
    screen('title o.name') + 'screen B\n  data o: O = GET /o\n  title "a" if o.paid else o.note\nscreen C(id: Id)\n  title id\n  text id\nscreen D\n  let t = "x {1}"\n  title t\n  text t\nscreen E\n  data o: O = GET /o\n  title o.status\n  text o.id\n',
  );
  typecheck(new Map([['title', files]]));
  assert.equal(only(screen('title o.qty')).code, 'type-mismatch');
});

// 3. empty lists

test('3: a list or chart without `empty` shows nothing when empty', () => {
  const files = clean(screen('list x in os', '  text x.name', 'bars x in os: x.name, x.qty'));
  assert.doesNotMatch(files.get('A.tsx')!, /emptyMessage|Nothing to show/);
});

// Trial answers

test('the trial answers and the examples compile unedited and type-check', () => {
  const projects = new Map<string, Map<string, string>>();
  const read = (path: string) => ({ file: path, text: readFileSync(path, 'utf8') });
  const answers = join(root, 'trials/answers/lakon');
  const names = readdirSync(answers).filter((f) => f.endsWith('.lakon'));
  assert.equal(names.length, 6);
  const sources = [read(join(root, 'trials/types.lakon')), ...names.map((f) => read(join(answers, f)))];
  // The briefs' screens go to screens the trial project does not have.
  const targets = ['HabitDetail(id: Id)', 'NewHabit', 'ProductDetail(id: Id)', 'LeaveHistory'];
  const stubs = targets.map((t) => `screen ${t}\n  text "x"\n`).join('');
  const result = compile([...sources, { file: 'stubs.lakon', text: stubs }]);
  assert.deepEqual(shown(result.diagnostics), []);
  assert.doesNotMatch(result.files.get('Habits.tsx')!, /emptyMessage|Nothing to show/);
  projects.set('trials', result.files);
  const examples = join(root, 'examples');
  const built = compile(readdirSync(examples).filter((f) => f.endsWith('.lakon')).map((f) => read(join(examples, f))));
  assert.deepEqual(shown(built.diagnostics), []);
  projects.set('examples', built.files);
  typecheck(projects);
});

// 10. common slips

/** One wrong line (or block), the message it must give, and whether its fix is certain. */
const SLIPS: [name: string, lines: string[], says: RegExp, fixed: boolean][] = [
  ['`=` for `==`', ['text "x" when o.qty = 1'], /`==`/, true],
  ['`===`', ['text "x" when o.qty === 1'], /`==`/, true],
  ['`!==`', ['text "x" when o.qty !== 1'], /`!=`/, true],
  ['`&&`', ['text "x" when o.paid && o.qty > 1'], /`and`/, true],
  ['`&&` unspaced', ['text "x" when o.paid&&o.paid'], /`and`/, true],
  ['`||`', ['text "x" when o.paid || o.qty > 1'], /`or`/, true],
  ['`!x`', ['text "x" when !o.paid'], /`not`/, true],
  ['`!(..)`', ['text "x" when !(o.paid and o.qty > 1)'], /`not`/, true],
  ['`!x == y`', ['text "x" when !o.paid == true'], /`not`/, false],
  ['`? :`', ['text o.paid ? "yes" : "no"'], /`"yes" if o\.paid else "no"`/, true],
  ['`? :` inside text', ['text "is {o.paid ? o.qty : 0}"'], /if o\.paid else/, true],
  ['single quotes', ["text 'hello'"], /double quotes|`"`/, true],
  ['single quotes in a comparison', ["text \"x\" when o.name == 'a b'"], /double quotes/, true],
  ['template literal', ['text `Hi ${o.name}`'], /template literals.*\{value\}/, true],
  ['`.filter(`', ['text count(os.filter(x => x.paid))'], /where/, false],
  ['`.map(`', ['text os.map(x => x.name)'], /`list/, false],
  ['trailing comma', ['text o.name,'], /`,`/, true],
  ['trailing semicolon', ['text o.name;'], /`;`/, true],
  ['`else if`', ['text "a" if o.paid else if o.qty > 1 "b" else "c"'], /`a if c else b if d else e`/, false],
  ['`elif`', ['text "a" if o.paid elif o.qty > 1 else "c"'], /`else/, false],
  ['`if` statement', ['if o.paid', '  text "a"', 'else', '  text "b"'], /`when/, false],
  ['`else if` statement', ['text "a" when o.paid', 'else if o.qty > 1', '  text "b"'], /`when/, false],
  ['`import`', ['import Chart from "x"'], /no imports/, true],
  ['`onPress`', ['button "x" onPress={refresh}'], /`->`/, false],
  ['`onPress` with an action', ['button "x" onPress: back'], /`->`/, true],
  ['`onClick` line', ['button "x" -> back', 'onClick back'], /`->`/, false],
  ['JSX', ['<View>', '  <Text>{o.name}</Text>', '</View>'], /not JSX/, false],
  ['braces around children', ['card {', '  text o.name', '}'], /indent/, true],
  ['braces for a value', ['text {o.name}'], /quotes|without/, true],
  ['a request body over lines', ['button "x" -> POST /x {', '  a: 1', '}'], /one line/, false],
];

for (const [name, lines, says, fixed] of SLIPS) {
  test(`10: ${name} is one error that says what was meant`, () => {
    const program = screen(...lines);
    const diagnostic = only(program);
    assert.match(diagnostic.message, says);
    assert.doesNotMatch(diagnostic.message, /One statement per line/);
    assert.equal(diagnostic.fix !== undefined, fixed, `${diagnostic.message} ${JSON.stringify(diagnostic.fix)}`);
    if (fixed) {
      const repaired = apply(TYPES + program, [diagnostic]).slice(TYPES.length);
      clean(repaired);
    }
  });
}

test('`.length` and `.includes(` are read as Lakon says them', () => {
  clean(screen('text o.tags.length when o.tags != none', 'text os.length', 'text "x" when o.name.includes("a")'));
});

test('10: a top-level `import` and an unquoted title are each one error', () => {
  const imported = only('import x from "y"\nscreen A\n  text "a"\n');
  assert.match(imported.message, /no imports/);
  clean(apply(TYPES + 'import x from "y"\nscreen A\n  text "a"\n', [imported]).slice(TYPES.length));
  for (const title of ['title My Orders', 'title Orders']) {
    const program = `screen A\n  ${title}\n  text "a"\n`;
    const diagnostic = only(program);
    assert.match(diagnostic.message, /quotes/);
    clean(apply(TYPES + program, [diagnostic]).slice(TYPES.length));
  }
});

test('10: slips are not looked for inside text or comments', () => {
  clean(screen("text \"Don't && can't; ? : || ! = `x`\" # a && 'b';", 'text "{o.name} isn\'t .length"'));
});

// 2. views between the fields of a form

const ROOM = ['screen F', '  data o: O = GET /o', '  data os: [O] = GET /os', '  state extra: Bool = false', '  state n: Number = 0'];
const inForm = (...lines: string[]) => [...ROOM, '  form "Book" -> POST /book', ...lines.map((line) => `    ${line}`), ''].join('\n');

test('2: views and containers may sit between fields, and every output type-checks', () => {
  const program = inForm(
    'field hours: Number "Hours" = 2 required min 1',
    'field purpose: Text "Purpose"',
    'field kind: small | large "Kind"',
    'field day: Date "Day"',
    'field price: Money "Price"',
    'field note: Text? "Note"',
    'field count: Number? "Count"',
    'text hours * o.total as money',
    'text "For {purpose}" bold',
    'badge kind danger if hours > 8 else muted',
    'stat "Total" price * hours as money',
    'text day as date',
    'text day',
    'text note',
    'text count + 1',
    'text "a" when hours > 3 and kind == large',
    'text "b" when not (hours > 3)',
    'text "c" when hours == none or count == none',
    'text "d" when note contains "x" or purpose in ["y"]',
    'text "e" if count == none else "{count * 2}"',
    'text "f" when day > today',
    'toggle extra "Extra"',
    'card',
    '  field catering: Bool "Catering" = false',
    '  row spread',
    '    field from: Date "From"',
    '    field people: Number "People"',
    '  text "{people * hours} seats"',
    'column when catering',
    '  field diet: Text? "Diet" required',
    '  text "Diet: {diet}"',
    'section "Slots of {hours}h" when extra',
    '  field code: Text "Code" = "x"',
    '  grid 2 when kind == large',
    '    field big: Number "Big"',
    '    text big * 2',
    '  list x in os where x.qty >= hours sort x.qty',
    '    text "{x.name} {x.qty * hours}"',
    '    empty "Nothing for {hours}h"',
    'text count(x in os where x.qty > hours)',
    'text "g" when extra and sum(x in os: x.qty * hours) < 3',
    'text sum(x in os: x.qty * hours)',
    'bars x in os: x.name, x.qty * hours',
    'button "Check {purpose}" -> set n = hours then POST /check {hours: hours, note: note, people: people} then toast "{price}" then go F',
    'row',
    '  button "Clear" danger if hours > 2 else muted -> set extra = false',
  );
  const files = clean(program);
  typecheck(new Map([['form', files]]));
});

test('2: fields keep their names and rules wherever they are', () => {
  const misplaced: [string, RegExp][] = [
    [screen('field a: Text "A"'), /inside a `form`/],
    [screen('card', '  field a: Text "A"'), /inside a `form`/],
    [inForm('list x in os', '  field a: Text "A"'), /`list`/],
    [inForm('form "x" -> back', '  field a: Text "A"'), /form/],
    [inForm('field a: Text "A"', 'row', '  field a: Text "B"'), /already/],
    [inForm('card when a != none', '  field a: Number "A"'), /inside it/],
  ];
  for (const [program, says] of misplaced) assert.match(only(program).message, says, program);
  assert.equal(only(inForm('field a: Number "A"', 'feild b: Text "B"')).suggestion, 'field');
  // A field under a condition is not sure to have a value in the action.
  const unsure = [...ROOM, '  form "s" -> POST /x then go T(a)', '    field on: Bool "On"', '    card when on', '      field a: Number "A" required', 'screen T(p: Number)', '  text p', ''].join('\n');
  assert.equal(only(unsure).code, 'maybe-none');
  // Outside the form, fields are not in scope.
  assert.equal(only(screen('text a', 'form "s" -> POST /x', '  field a: Text "A"')).code, 'unknown-name');
});

test('a screen with no views type-checks', () => {
  typecheck(new Map([['blank', clean('screen A\nscreen B\n  title "B"\nscreen C\n  state q: Text = ""\n')]]));
});

test('10: a `,` or `;` after a path is not sent as part of it', () => {
  for (const mark of [',', ';']) {
    for (const line of [`data p: O = GET /person${mark}`, `button "x" -> POST /after${mark}`, `button "x" -> POST /a/{o.id}${mark} # why`]) {
      const program = screen(line);
      const diagnostic = only(program);
      assert.match(diagnostic.message, new RegExp('`' + mark + '`'), line);
      clean(apply(TYPES + program, [diagnostic]).slice(TYPES.length));
    }
  }
  clean(screen('button "x" -> POST /a,b'));
});

test('10: a `//` comment is one error with its fix, and a wrong `form` line does not undeclare its fields', () => {
  const program = screen('text "a" // why', 'form "s" -> POST /x // why', '  field a: Text "A" = "b" // why', '  text a');
  const { diagnostics } = run(program);
  assert.deepEqual(diagnostics.map((d) => d.message.includes('`#`')), [true, true, true], shown(diagnostics).join('\n'));
  clean(apply(TYPES + program, diagnostics).slice(TYPES.length));
  only(screen('form "s" -> POST /x extra', '  field a: Text "A"', '  text a', '  card', '    field b: Number "B"', '    text b * 2'));
});


test('2: a sort key or a `not` over `and` that needs an empty field hides the view too', () => {
  for (const view of ['list x in os sort x.qty * hours', 'text "x" when not (hours > 3 and extra)']) {
    const code = clean(inForm('field hours: Number "Hours"', view, ...(view.startsWith('list') ? ['  text x.name'] : []))).get('F.tsx')!;
    assert.match(code, /\{has\(toNumber\(f\.hours\)\) && /, view);
  }
});
