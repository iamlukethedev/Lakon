// Whatever the checker accepts in a table, api or flow must type-check and start. The servers are built
// from valid programs that are hard to name, random edits of valid ones, and random statements.
// Everything is seeded, so a failure repeats.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { compile, type Source } from '../src/compile.ts';
import { lakon, sharedRuntime, SPEC_PROGRAM, SPEC_TYPES, withUsers, writeServer } from './server-support.ts';
import { reportsWell, UNSAFE } from './support.ts';

let state = Number(process.env.FUZZ_SEED ?? 1);
const random = () => {
  state = (state * 48271) % 2147483647;
  return state / 2147483647;
};
const below = (n: number) => Math.floor(random() * n);
const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;

const source = (text: string, file = 'a.lakon'): Source => ({ file, text });
const helpdesk = () => readdirSync(join(lakon, 'examples/helpdesk')).map((file) => read(`examples/helpdesk/${file}`));
const read = (path: string): Source => source(readFileSync(join(lakon, path), 'utf8'), path);

/** Names that generated code also wants, and the edges of the grammar. */
const HARD = [
  `type delete
  id: Id
  new: Text
  class: Number?
  items: [Text?]

type Empty
  id: Id

type Nest
  n: Number
  inner: [Deep]?

type Deep
  id: Id
  when: DateTime?

type Box
  id: Id
  nest: Nest?
  tag: a | b?

table tables: delete
table flows: Empty
table data: Box

api GET /ctx/{ctx}
  allow signedIn
  input env: Text?
  input routes: [Number]
  load vars: delete = ctx
  let step = env
  return {new: vars.new, data: step, routes: routes, user: user.role}

api POST /t
  allow anyone
  input t: Text = "x" max 5
  input table: Number? = 007
  input flow: Date? min today max today
  input route: DateTime = now
  input serve: a | b = a
  input eq: [a | b] = [a]
  input sum: [Nest]
  add has: delete = {new: t, class: table, items: [t]}
  add day: Box = {tag: serve}
  return has.id

api PUT /t
  allow anyone
  input lo: Number?
  input hi: Number min lo max lo + 10
  return

api DELETE /t
  allow anyone
  return

flow process(env: Text?, route: delete, ctx: Number, user: a | b)
  let step = env
  let vars = d in tables where d.class != none and d.class > ctx sort d.new
  let row = route.new
  for tables_ in vars
    set tables_.new = "{step} {row} {user}"
  set route.class = ctx when env != none
  run process(env, route, ctx + 1, user) when ctx < 0
  add t: Empty = {}
  run other(t)

flow other(env: Empty)
  wait 1s

flow chain(env: delete)
  add first: Empty = {} when env.class != none
  add second: Box = {tag: a, nest: none} when env.new != ""
  let late = now + 2d when env.class != none
  run other(first) when late != none
  set second.tag = b
  for vars in tables where vars.new == env.new
    run other(first)
    add third: Empty = {}
    run other(third)

flow forget
  wait 2h

flow loop every 90s
  for Math in flows
    for Date in data where Date.nest != none and Date.nest.inner != none
      for JSON in Date.nest.inner
        add entry: Empty = {} when JSON.when == none
      remove Date
`,
];

const NAMES = `${['Row', 'Flow', 'Config', 'Route', 'NewRow', 'Schema']
  .map((name) => `type ${name}\n  id: Id\n  constructor: Text\n  toString: Text?\n  valueOf: Number?\n  extra: Text?\ntable ${name.toLowerCase()}s: ${name}\n`)
  .join('')}
api POST /rows
  allow anyone
  input constructor: Text
  input toString: Text?
  add item: Row = {constructor: constructor, toString: toString}
  set item.extra = "x"
  set item.toString = item.constructor
  run Flow(item)
  return {constructor: item.constructor, toString: item.toString, valueOf: item.valueOf}

flow Flow(row: Row)
  set row.extra = row.constructor
  add other: Config = {constructor: row.constructor}
  set other.extra = row.toString
`;

const SWAPS: [RegExp, string[]][] = [
  [/==|!=|<=|>=| < | > /, ['==', '!=', ' < ', ' > ', '<=', ' contains ', ' in ']],
  [/ and | or /, [' and ', ' or ', ' and not ']],
  [/\b(Text|Number|Money|Date|DateTime|Bool|Email|Id)\b\??/, ['Text', 'Text?', 'Number', 'Number?', 'Money?', 'Date', 'Date?', 'Bool', 'DateTime?', 'Id?', 'a | b', 'a | b?', '[Text]', '[Id]?']],
  [/ when .*$/, ['', ' when user.id != none', ' when true']],
  [/ sort [\w.]+( desc)?|$/, [' sort 1 > 0 desc, 2', ' when true']],
  [/ = [^ ]+$/, ['', ' = none', ' = today', ' = user.id', ' = now']],
  [/^ *(allow).*$/, ['  allow anyone', '  allow signedIn', '  allow admin']],
  [/^api (GET|POST|PUT|PATCH|DELETE)/, ['api GET', 'api POST', 'api DELETE']],
];

function mutate(lines: string[]): void {
  const i = below(lines.length);
  const line = lines[i]!;
  const depth = /^ */.exec(line)![0].length;
  const words = [...lines.join('\n').matchAll(/(?<![\w."])[a-z]\w*(\.[a-z]\w*)*/g)].map((m) => m[0]);
  const reads = [...line.matchAll(/(?<![\w."])[a-z]\w*(\.[a-z]\w*)+|(?<=(= |when |== |!= |return |\())[a-z]\w*/g)];
  switch (below(8)) {
    case 0:
    case 1: {
      const [pattern, others] = pick(SWAPS);
      lines[i] = line.replace(pattern, pick(others));
      break;
    }
    case 2:
    case 3: {
      if (!reads.length) break;
      const from = pick(reads);
      lines[i] = line.slice(0, from.index) + pick(words) + line.slice(from.index + from[0].length);
      break;
    }
    case 4:
      lines.splice(i + 1, 0, ' '.repeat(depth) + pick(lines).trim());
      break;
    case 5:
      lines.splice(i, 1);
      break;
    case 6:
      if (depth) lines.splice(i + 1, 0, ' '.repeat(depth) + pick([`let x = ${pick(words)}`, `return ${pick(words)}`, `return {a: ${pick(words)}, b: ${pick(words)}}`, `require ${pick(words)} != none else "{${pick(words)}}"`, `wait 1m`, `run tidy when ${pick(words)} == ${pick(words)}`]));
      break;
    default:
      if (/^ +(add|set|remove|run|require|send|POST|ask|wait|for)\b/.test(line)) lines[i] = `${line} when ${pick(words)} ${pick(['==', '!=', '<', 'in'])} ${pick(words)}`;
  }
}

// Random statements over one set of types.

const TYPES = `type O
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
  owner: Id?

table os: O
`;
type Kind = 'number' | 'text' | 'date' | 'time' | 'bool' | 'choice';
const READS: Record<Kind, string[]> = {
  number: ['o.qty', 'o.total', 'o.score', 'n', '2', 'count(os)', 'sum(i in os: i.qty)', 'm', 'avg(i in os: i.total)', 'max(i in os: i.qty)', 'days(o.due, today)', 'hours(o.at, now)', 'round(o.total / n)'],
  text: ['o.name', 'o.note', 'q', '"a"', 'o.id', 'o.owner', 'none'],
  date: ['o.due', 'o.dueOn', 'today', 'd', 'min(i in os: i.due)', 'today - 7d', 'o.dueOn + 1d', 'd + 30d'],
  time: ['o.at', 'o.done', 'now', 'now + 2h', 'o.at - 30m', 'o.done + 1d'],
  bool: ['o.paid', 'o.flag', 'b', 'true'],
  choice: ['o.status', 'open', 'shipped', 'c'],
};
const KINDS = Object.keys(READS) as Kind[];
const FIELDS: [string, Kind][] = [['name', 'text'], ['note', 'text'], ['total', 'number'], ['qty', 'number'], ['score', 'number'], ['due', 'date'], ['dueOn', 'date'], ['at', 'time'], ['done', 'time'], ['paid', 'bool'], ['flag', 'bool'], ['status', 'choice'], ['owner', 'text']];

function expression(kind: Kind, depth: number): string {
  if (depth <= 0 || random() < 0.4) return pick(READS[kind]);
  const next = (k: Kind) => expression(k, depth - 1);
  if (random() < 0.12) return `(${next(kind)} if ${next('bool')} else ${next(kind)})`;
  switch (kind) {
    case 'number':
      return `${next('number')} ${pick(['+', '-', '*', '/'])} ${next('number')}`;
    case 'bool': {
      const of = pick<Kind>(KINDS);
      return pick([
        () => `${next(of)} == ${next(of)}`,
        () => `${next(of)} != ${next(of)}`,
        () => `${next(of)} in [${next(of)}, ${next(of)}]`,
        () => `${next(of === 'bool' || of === 'choice' ? 'number' : of)} ${pick(['<', '>='])} ${next(of === 'bool' || of === 'choice' ? 'number' : of)}`,
        () => `${next('text')} contains ${next('text')}`,
        () => `(${next('bool')} and ${next('bool')})`,
        () => `not (${next('bool')})`,
        () => `${next(of)} ${pick(['!=', '=='])} none`,
      ])();
    }
    case 'text':
      return pick([
        () => `"{${next(pick<Kind>(KINDS))}}"`,
        () => `${next('number')} as ${pick(['money', 'percent'])}`,
        () => `${next('date')} as ${pick(['date', 'ago'])}`,
        () => `${next('time')} as ${pick(['time', 'datetime'])}`,
      ])();
    default:
      return pick(READS[kind]);
  }
}

const condition = () => expression('bool', 3);
const when = () => (random() < 0.3 ? ` when ${condition()}` : '');
const assignment = () => {
  const [field, kind] = pick(FIELDS);
  return [field, expression(kind, 2)] as const;
};
const added = () => `add x${below(100)}: O = {name: ${expression('text', 1)}, total: ${expression('number', 2)}, qty: ${expression('number', 1)}, due: ${expression('date', 1)}, at: ${expression('time', 1)}, paid: ${expression('bool', 2)}, status: ${expression('choice', 1)}, note: ${expression('text', 1)}}${when()}`;
const INPUTS = ['n: Number', 'm: Number = 1', 'q: Text?', 'd: Date = today', 'b: Bool = false', 'c: open | shipped = open'];

function statements(flow: boolean): string[] {
  const shared = [
    () => {
      const [field, value] = assignment();
      return `set o.${field} = ${value}${when()}`;
    },
    added,
    () => `run f(o, ${expression('number', 2)}, ${expression('text', 2)})${when()}`,
    () => `let v${below(100)} = ${expression(pick<Kind>(KINDS), 3)}`,
    () => `let l${below(100)} = i in os where ${condition()} sort i.${pick(FIELDS)[0]}`,
  ];
  const own = flow
    ? [
        () => `wait ${1 + below(5)}${pick(['s', 'm', 'h', 'd'])}${when()}`,
        () => `send email to "a@b.co" "{${expression('text', 1)}}" "${'{'}${expression(pick<Kind>(KINDS), 2)}}"${when()}`,
        () => `POST "https://a.example/x" {a: ${expression(pick<Kind>(KINDS), 2)}, b: ${expression(pick<Kind>(KINDS), 2)}} retry 2${when()}`,
        () => `ask admin "{${expression(pick<Kind>(KINDS), 2)}}?"${when()}`,
        () => `for i in os where ${condition()}\n    set i.${pick(['qty', 'total'])} = i.qty + ${expression('number', 1)}`,
        () => `remove i in os where ${condition()}`,
        () => `let ${pick(['a', 'b', 'c'])} = x in os where x.qty > ${expression('number', 1)} sort x.qty: {a: x.qty, b: x.total}`,
        () => `let ${pick(['a', 'b', 'c'])} = unique(x in os: x.${pick(['qty', 'total', 'note'])})`,
        () => `let ${pick(['a', 'b', 'c'])} = [{a: 1, b: ${expression('number', 1)}}, {a: round(${expression('number', 1)}, 2), b: 2}]`,
      ]
    : [() => `require ${condition()} else "no {${expression(pick<Kind>(KINDS), 2)}}"${when()}`];
  const result = Array.from({ length: 1 + below(4) }, () => pick([...shared, ...own])());
  if (!flow) result.push(random() < 0.5 ? `return {a: ${expression(pick<Kind>(KINDS), 3)}, o: o}` : `return ${expression(pick<Kind>(KINDS), 3)}${when()}`);
  return result;
}

function generated(): string {
  const api = ['api POST /a/{id}', '  allow anyone', ...INPUTS.map((input) => `  input ${input}`), '  load o: O = id', ...statements(false).map((line) => `  ${line}`)];
  const flow = ['flow f(o: O, n: Number, q: Text?)', '  let m = n', '  let d = today', '  let b = true', '  let c = o.status', ...statements(true).map((line) => `  ${line}`)];
  return [TYPES, ...api, '', ...flow, ''].join('\n');
}

test('every accepted server type-checks and starts', { timeout: 60_000 }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'lakon-fuzz-'));
  const shared = sharedRuntime(scratch);
  const projects: string[] = [];
  const texts = new Map<string, string>();
  const seen = new Set<string>();
  const accept = (name: string, sources: Source[]) => {
    const key = sources.map((s) => s.text).join('\0');
    if (seen.has(key)) return false;
    seen.add(key);
    let result;
    try {
      result = compile(withUsers(sources));
    } catch (error) {
      assert.fail(`the compiler threw on:\n${key}\n${(error as Error).stack}`);
    }
    reportsWell(withUsers(sources), result.diagnostics);
    if (result.diagnostics.length || !result.server.size) return false;
    for (const content of result.server.values()) assert.doesNotMatch(content, UNSAFE);
    writeServer(join(scratch, name), shared, result.server);
    projects.push(name);
    texts.set(name, key);
    return true;
  };

  try {
    const examples = ['examples/types.lakon', ...readdirSync(join(lakon, 'examples/server')).map((f) => `examples/server/${f}`)].map(read);
    const seeds: Source[][] = [[source(SPEC_TYPES, 't.lakon'), source(SPEC_PROGRAM)], examples, [read('test/fixtures/server.lakon')], helpdesk(), [read('test/fixtures/v03.lakon')], [read('test/fixtures/v04.lakon')], [read('test/fixtures/v05.lakon')], [read('test/fixtures/v06.lakon')],  [read('test/fixtures/v08.lakon')], [read('test/fixtures/v10.lakon')], [read('test/fixtures/v11.lakon')], [read('test/fixtures/v12.lakon')], ...['p3', 'p5', 'p8', 'p11'].map((name) => [read(`test/fixtures/briefs/${name}.lakon`)]), ...HARD.map((text) => [source(text)])];
    // Every trial project that compiles, and names that generated code must keep apart.
    const trials = ['projects', 'projects-first-draft'].flatMap((set) =>
      readdirSync(join(lakon, 'trials/review-v02', set)).map((name) =>
        readdirSync(join(lakon, 'trials/review-v02', set, name)).filter((f) => f.endsWith('.lakon')).map((f) => read(`trials/review-v02/${set}/${name}/${f}`)),
      ),
    );
    trials.filter((sources) => !compile(sources).diagnostics.length).forEach((sources, i) => assert.ok(accept(`t${i}`, sources) || seen.has(sources.map((s) => s.text).join('\0'))));
    accept('names', [source(NAMES)]);
    assert.ok(projects.includes('names'), JSON.stringify(compile([source(NAMES)]).diagnostics));
    seeds.forEach((sources, i) => {
      assert.deepEqual(compile(withUsers(sources)).diagnostics, []);
      assert.ok(accept(`v${i}`, sources));
    });

    let mutants = 0;
    for (let i = 0; i < 6000 && mutants < 100; i++) {
      const sources = pick(seeds);
      const target = below(sources.length);
      const lines = sources[target]!.text.split('\n');
      for (let n = 1 + below(3); n > 0; n--) mutate(lines);
      if (accept(`m${i}`, sources.map((s, at) => (at === target ? { ...s, text: lines.join('\n') } : s)))) mutants++;
    }
    let random_ = 0;
    for (let i = 0; i < 6000 && random_ < 100; i++) if (accept(`g${i}`, [source(generated())])) random_++;
    assert.ok(mutants >= 60 && random_ >= 60, `only ${mutants} mutants and ${random_} generated programs were accepted, of ${seen.size}`);

    writeFileSync(
      join(scratch, 'tsconfig.json'),
      JSON.stringify({
        extends: join(lakon, 'tsconfig.json'),
        compilerOptions: { typeRoots: [join(lakon, '../app/node_modules/@types')] },
        include: ['**/*.ts'],
      }),
    );
    // Every project here has a runtime of its own, hundreds in all: more than Node's usual heap holds at once.
    const checked = spawnSync(process.execPath, ['--max-old-space-size=8192', join(lakon, '../app/node_modules/typescript/bin/tsc'), '-p', scratch], { encoding: 'utf8' });
    const broken = /^(?:\.\.\/)*(?:.*\/)?([vmgt]\d+|names)\//m.exec(checked.stdout)?.[1];
    assert.equal(checked.status, 0, `${checked.stdout.slice(0, 3000)}\n${texts.get(broken ?? '') ?? ''}`);

    for (const name of projects) {
      const folder = join(scratch, name);
      try {
        const { config } = await import(join(folder, 'main.ts'));
        const { createApp } = await import(join(folder, 'runtime/index.ts'));
        await createApp({ ...config, db: ':memory:', auth: { dev: true }, pollMs: 0 }).close();
      } catch (error) {
        assert.fail(`the server did not start: ${(error as Error).message}\n${texts.get(name)}`);
      }
    }
    console.log(`# fuzz: ${seeds.length} valid, ${mutants} mutant and ${random_} generated servers type-checked and started, of ${seen.size} programs`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
