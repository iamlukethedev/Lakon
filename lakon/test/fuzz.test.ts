// Whatever the checker accepts must type-check. Two sources of programs, both seeded so that a
// failure repeats: the valid corpus with random edits, and screens built from random expressions.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { compile, type Source } from '../src/compile.ts';
import { root, typecheck, UNSAFE, reportsWell } from './support.ts';

let state = Number(process.env.FUZZ_SEED ?? 1);
const random = () => {
  state = (state * 48271) % 2147483647;
  return state / 2147483647;
};
const below = (n: number) => Math.floor(random() * n);
const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;

const read = (...paths: string[]): Source[] => paths.map((path) => ({ file: path.split('/').pop()!, text: readFileSync(path, 'utf8') }));
const folder = (path: string) => readdirSync(path).filter((f) => f.endsWith('.lakon')).map((f) => join(path, f));

function corpus(): Source[][] {
  const review = join(root, 'test/fixtures/review');
  const trials = join(root, 'trials/answers/lakon');
  const stubs = { file: 'stubs.lakon', text: ['HabitDetail(id: Id)', 'NewHabit', 'ProductDetail(id: Id)', 'LeaveHistory'].map((t) => `screen ${t}\n  text "x"\n`).join('') };
  return [
    read(...folder(join(root, 'examples'))),
    read(...folder(join(root, 'examples/helpdesk'))),
    [...read(join(root, 'trials/types.lakon'), ...folder(trials)), stubs],
    read(join(root, 'test/fixtures/kitchen.lakon')),
    read(join(root, 'test/fixtures/v03.lakon')),
    read(join(root, 'test/fixtures/v04.lakon')),
    read(join(root, 'test/fixtures/v05.lakon')),
    read(join(root, 'test/fixtures/v06.lakon')),
    read(join(root, 'test/fixtures/v08.lakon')),
    read(join(root, 'test/fixtures/v10.lakon')),
    read(join(root, 'test/fixtures/v11.lakon')),
    read(join(root, 'test/fixtures/v12.lakon')),
    ...['p3', 'p5', 'p8', 'p11'].map((name) => read(join(root, `test/fixtures/briefs/${name}.lakon`))),
    ...readdirSync(join(root, 'trials/review-v02/projects')).map((name) => read(...folder(join(root, 'trials/review-v02/projects', name)))),
    read(join(root, 'test/fixtures/behaviour/behaviour.lakon')),
    ...readdirSync(review).map((name) => read(...folder(join(review, name)))),
  ];
}

const SWAPS: [RegExp, string[]][] = [
  [/==|!=|<=|>=| < | > /, ['==', '!=', ' < ', ' > ', '<=', ' contains ', ' in ']],
  [/ and | or /, [' and ', ' or ', ' and not ', ' if true else ']],
  [/ as (money|percent|date|time|datetime|ago)/, ['', ' as money', ' as date', ' as time', ' as ago', ' as percent']],
  [/\b(Text|Number|Money|Date|DateTime|Bool|Email|Id)\b\??/, ['Text', 'Text?', 'Number', 'Number?', 'Money?', 'Date', 'Date?', 'Bool', 'Bool?', 'DateTime?', 'Id?', 'a | b', 'a | b?']],
  [/ today | now |\.due\b/, [' today - 7d ', ' now + 2h ', '.due + 3d']],
  [/user\.role == \w+|$/, ['', ' when user.role == agent', ' when user.role != customer']],
  [/\b(sum|avg|min|max)\(/, ['sum(', 'avg(', 'min(', 'max(']],
  [/\bcount\(/, ['first(', 'count(', 'any(', 'max(']],
  [/\b(remove|set) (\w+)\b/, ['remove x in items where', 'set top', 'remove all', 'for x in']],
  [/ (where|sort|in) /, [' not in ', ' is ', ' is not ', ' by ', ' ?? ', ' == ']],
  [/\[[^\]]*\]|$/, ['[]', '[{a: 1}]', '[open, none]', '[{a: top}]', '?.name ?? 1']],
  [/\b(days|hours)\(/, ['days(', 'hours(']],
  [/ -> [^>]+$/, [' when true -> refresh', ' -> back when true']],
  [/\?(\w+)=\{(\w+)\}|$/, ['', '?q={q}', '?q={o.note}', ' then refresh']],
  [/ desc\b|$/, [' desc', ', today', ' sort 1 > 0 desc, 2']],
  [/ required\b| when [^>]+?(?=$| ->)| = [^ ]+/, ['', ' required', ' when true', ' = none']],
];

/** One random change to a program. */
function mutate(lines: string[]): void {
  const i = below(lines.length);
  const line = lines[i]!;
  const depth = /^ */.exec(line)![0].length;
  const words = [...lines.join('\n').matchAll(/(?<![\w."])[a-z]\w*(\.[a-z]\w*)*/g)].map((m) => m[0]);
  const reads = [...line.matchAll(/(?<![\w."])[a-z]\w*(\.[a-z]\w*)+|(?<=\b(?:when|text|badge) )[a-z]\w*/g)];
  switch (below(8)) {
    case 0:
    case 1: {
      const [pattern, others] = pick(SWAPS);
      lines[i] = line.replace(pattern, pick(others));
      break;
    }
    case 2: {
      if (!reads.length) break;
      const from = pick(reads);
      lines[i] = line.slice(0, from.index) + pick(words) + line.slice(from.index + from[0].length);
      break;
    }
    case 3:
      // Another line of the program, moved here as a sibling.
      lines.splice(i + 1, 0, ' '.repeat(depth) + pick(lines).trim());
      break;
    case 4:
      lines.splice(i, 1);
      break;
    case 5: {
      const name = pick(words);
      const view = pick([`text ${name}`, `text ${name} when ${name} == ${pick(words)}`, `text "{${name}}" when ${name} != none`, `text ${name} * ${pick(words)}`, `badge ${name} when ${pick(words)} contains ${name}`, `stat "s" ${name} as money`, `text ${name} if ${pick(words)} == none else "-"`, `button "b" -> POST /p/{${name}} {v: ${pick(words)}}`, `title ${name}`]);
      lines.splice(i + 1, 0, ' '.repeat(depth) + view);
      break;
    }
    case 6:
      // Wrap the line in a container.
      lines.splice(i, 1, ' '.repeat(depth) + pick(['card', 'row', 'column', 'grid 2', `column when ${pick(words)} == none`, 'section "s"']), '  ' + line);
      break;
    default:
      if (/->/.test(line)) lines[i] = `${line} then ${pick(['refresh', 'back', `toast "{${pick(words)}}"`, `set ${pick(words)} = ${pick(words)}`])}`;
      else if (/ when /.test(line)) lines[i] = `${line} and ${pick(words)} != ${pick(words)}`;
  }
}

// Random screens. The expressions are typed well enough that most are accepted.

type Kind = 'number' | 'text' | 'date' | 'time' | 'bool';
const READS: Record<Kind, string[]> = {
  number: ['o.qty', 'o.total', 'o.score', 'n', '2', 'count(os)', 'sum(i in os: i.qty)', 'fn', 'fm', 'fo', 'avg(i in os: i.total)', 'min(i in os: i.qty)', 'days(o.due, today)', 'hours(o.at, now)', 'round(o.total / n)'],
  text: ['o.name', 'o.note', 'q', '"a"', 'o.id', 'ft', 'fu', 'none'],
  date: ['o.due', 'o.dueOn', 'today', 'fd', 'fe', 'max(i in os: i.due)', 'today - 7d', 'o.due + 1d', 'o.dueOn + 2d'],
  time: ['o.at', 'o.done', 'now', 'now + 2h', 'o.at - 30m', 'o.done + 1d', 'today - 1d'],
  bool: ['o.paid', 'o.flag', 'flag', 'true', 'fb', 'fc'],
};
const fields = [
  'field fn: Number "n"',
  'field fm: Money "m" = 1',
  'field fo: Number? "o"',
  'field ft: Text "t"',
  'field fu: Text? "u"',
  'field fd: Date "d"',
  'field fe: Date? "e" = today',
  'field fb: Bool "b"',
  'field fc: Bool? "c"',
  'field fk: open | shipped "k"',
];

function expression(kind: Kind, depth: number, form: boolean): string {
  const usable = () => READS[kind].filter((read) => form || !/^f[a-z]$/.test(read));
  if (depth <= 0 || random() < 0.35) return pick(usable());
  const next = (k: Kind) => expression(k, depth - 1, form);
  if (random() < 0.12) return `(${next(kind)} if ${next('bool')} else ${next(kind)})`;
  switch (kind) {
    case 'number':
      return `${next('number')} ${pick(['+', '-', '*', '/'])} ${next('number')}`;
    case 'bool': {
      const of = pick<Kind>(['number', 'text', 'date', 'time', 'bool']);
      return pick([
        () => `${next(of)} == ${next(of)}`,
        () => `${next(of)} != ${next(of)}`,
        () => `${next(of)} in [${next(of)}, ${next(of)}]`,
        () => `${next(of === 'bool' ? 'number' : of)} ${pick(['<', '<=', '>', '>='])} ${next(of === 'bool' ? 'number' : of)}`,
        () => `${next('text')} contains ${next('text')}`,
        () => `(${next('bool')} and ${next('bool')})`,
        () => `(${next('bool')} or ${next('bool')})`,
        () => `not (${next('bool')})`,
        () => `${next(of)} ${pick(['!=', '=='])} none`,
        () => (form ? `fk == ${pick(['open', 'shipped'])}` : `o.status == open`),
      ])();
    }
    case 'date':
    case 'time':
      return pick(usable());
    case 'text':
      return pick([
        () => `"{${next(pick<Kind>(['number', 'text', 'date', 'time', 'bool']))}}"`,
        () => `${next('number')} as ${pick(['money', 'percent'])}`,
        () => `${next('date')} as ${pick(['date', 'ago'])}`,
        () => `${next('time')} as ${pick(['time', 'datetime'])}`,
      ])();
  }
}

const HEAD = `type O
  id: Id
  name: Text
  note: Text?
  total: Money
  qty: Number
  score: Number?
  due: Date
  dueOn: Date?
  at: DateTime
  done: DateTime?
  paid: Bool
  flag: Bool?
  status: open | shipped

`;

function generated(index: number): string {
  const form = random() < 0.7;
  const anything = () => expression(pick<Kind>(['number', 'text', 'date', 'time', 'bool']), 3, form);
  const condition = () => expression('bool', 3, form);
  const view = () =>
    pick([
      () => `text ${anything()}`,
      () => `text ${anything()} when ${condition()}`,
      () => `text ${anything()} danger if ${condition()} else muted`,
      () => `stat "s" ${anything()}`,
      () => `badge ${anything()} when ${condition()}`,
      () => `button "b" when ${condition()} -> POST /p/{o.id} {v: ${anything()}} then toast "{${anything()}}"`,
      () => `button "{${anything()}}" -> set n = ${expression('number', 2, form)} then set q = ${expression('text', 2, false)} then refresh`,
    ])();
  const keys = () => Array.from({ length: 1 + below(3) }, () => `${pick(['i.name', 'i.note', 'i.qty * 2', 'i.score', 'i.paid', 'i.flag', 'i.qty > 1', 'i.due', 'i.done', 'i.status', 'i.note == none'])}${pick(['', ' desc'])}`).join(', ');
  const views = Array.from({ length: 3 }, view);
  views.push(`list i in os where ${condition()} sort ${keys()}`, `  text i.name`, `text count(i in os where i.qty > n sort ${keys()})`);
  const inside = form
    ? [`  form "s" -> POST /x`, ...fields.map((f) => `    ${f}`), ...views.map((v) => `    ${v}`), '    card when fb', '      field extra: Number "x" max 5', `      text ${anything()}`]
    : views.map((v) => `  ${v}`);
  return [`screen S${index}`, '  data o: O = GET /o', '  data os: [O] = GET /os', '  state n: Number = 0', '  state q: Text = ""', '  state flag: Bool = false', '  search q "f"', ...inside, ''].join('\n');
}

test('everything the checker accepts type-checks', { timeout: 60_000 }, () => {
  const projects = new Map<string, Map<string, string>>();
  const seen = new Set<string>();
  const accept = (name: string, sources: Source[]) => {
    const key = sources.map((s) => s.text).join('\0');
    if (seen.has(key)) return false;
    seen.add(key);
    let result;
    try {
      result = compile(sources);
    } catch (error) {
      assert.fail(`the compiler threw on:\n${key}\n${(error as Error).stack}`);
    }
    reportsWell(sources, result.diagnostics);
    if (result.diagnostics.length) return false;
    for (const content of result.files.values()) assert.doesNotMatch(content, UNSAFE);
    projects.set(name, result.files);
    return true;
  };

  let mutants = 0;
  const seeds = corpus();
  for (let i = 0; i < 5000 && mutants < 120; i++) {
    const sources = pick(seeds);
    const target = below(sources.length);
    const lines = sources[target]!.text.split('\n');
    for (let n = 1 + below(3); n > 0; n--) mutate(lines);
    const changed = sources.map((s, at) => (at === target ? { ...s, text: lines.join('\n') } : s));
    if (accept(`m${i}`, changed)) mutants++;
  }
  let screens = 0;
  for (let i = 0; i < 4000 && screens < 120; i++) {
    if (accept(`g${i}`, [{ file: 's.lakon', text: HEAD + generated(i) }])) screens++;
  }
  assert.ok(mutants >= 80 && screens >= 80, `only ${mutants} mutants and ${screens} screens were accepted`);
  typecheck(projects);
  console.log(`# fuzz: ${mutants} mutants and ${screens} generated screens type-checked, of ${seen.size} programs`);
});
