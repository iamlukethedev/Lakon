// Whatever the checker accepts must type-check as generated: random expressions in every place one goes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { compile } from '../src/compile.ts';
import { scratch } from './behaviour-support.ts';
import { sharedRuntime, writeServer } from './server-support.ts';
import { root, typecheck, UNSAFE } from './support.ts';

let seed = 7;
const random = (n: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const one = <T>(...of: T[]) => of[random(of.length)]!;

type Kind = 'num' | 'money' | 'text' | 'date' | 'bool' | 'choice';

/** Set where the screen has `data` that only some load, and `data` read from other `data`. */
let gated = false;

/** An expression of `kind` that reads the items `items`; `?` kinds are those that may be `none`. */
function value(kind: Kind, items: string[], depth: number): string {
  const x = one(...items);
  const next = (k: Kind = kind) => value(k, items, depth - 1);
  const read: Record<Kind, string[]> = {
    num: [`${x}.n`, `${x}.o`, '1', '0', '2.5', `count(i in rows where i.n > 1)`, `first(rows).n`, `avg(i in rows: i.n)`],
    money: [`${x}.m`, `${x}.om`, `sum(i in rows: i.m)`, `max(i in rows: i.m)`],
    text: [`${x}.s`, `${x}.os`, '"a"', '""', `"p {${x}.o}"`, `first(rows).s`],
    date: [`${x}.d`, `${x}.od`, 'today', `first(rows).od`, `min(i in rows: i.d)`],
    bool: [`${x}.b`, `${x}.ob`, 'true', 'false', '1 == 1', '1 == 2', '"a" == "b"', 'none == none'],
    choice: [`${x}.c`, `${x}.oc`, 'open', 'shut'],
  };
  if (gated) {
    read.num.push('count(hidden)', 'sum(h in hidden: h.n)', 'first(hidden).n', 'count(late)', 'dep.n', 'first(hidden).o');
    read.money.push('sum(h in hidden: h.m)', 'avg(h in hidden: h.m)');
    read.bool.push('any(h in hidden where h.n > 1)', 'count(hidden) == 0', 'hidden != none');
  }
  if (depth <= 0) return one(...read[kind]);
  const common = [
    () => one(...read[kind]),
    () => `(${next()})`,
    () => `${next()} ?? ${next()}`,
    () => `(${next()} ?? ${next()}) ?? ${next()}`,
    () => `${next()} ?? (${next()} ?? ${next()})`,
    () => `${next()} ?? none`,
    () => `${next()} if ${x}.${one('n', 's', 'b', 'o')} != none else ${next()}`,
    () => `${next()} if ${x}.${one('n', 's', 'b', 'o')} == none else ${next()}`,
    () => `${next()} if ${next('bool')} else ${next()}`,
    () => `${next()} if ${next('bool')} else none`,
    () => `(${next()} if ${next('bool')} else none) ?? ${next()}`,
    () => `(none if ${next('bool')} else ${next()}) ?? none`,
  ];
  const of: Record<Kind, (() => string)[]> = {
    num: [
      () => `${next()} ${one('+', '-', '*', '/')} ${next()}`,
      () => `(${next()} + ${next()}) * ${next()}`,
      () => `-${next()}`,
      () => `-(${next()} ?? 1)`,
      () => `${one('round', 'floor', 'ceil')}(${next()})`,
      () => `round(${next()}, 1)`,
      () => `days(${x}.d, today)`,
      () => `min(${next()}, ${next()})`,
      () => `first(i in rows where i.b).n if count(i in rows where i.b) > 0 else ${next()}`,
      () => `${next()} if count(rows) == 0 else max(i in rows: i.n) + avg(i in rows: i.n)`,
      () => `count([i in rows where i.n > ${next()}])`,
    ],
    money: [() => `${next()} ${one('+', '-')} ${next()}`, () => `${next()} * ${next('num')}`, () => `${next()} / ${next('num')}`, () => `-${next()}`, () => `${one('round', 'floor', 'ceil')}(${next()})`],
    text: [() => `${one('upper', 'lower')}(${next()})`, () => `replace(${next()}, "a", ${next()})`, () => `first(rows).s if any(i in rows) else ${next()}`, () => `"v {${next(one('num', 'money', 'date', 'bool', 'choice'))}}"`, () => `${next('money')} as money`, () => `${next('date')} as date`, () => `"k " + ${next()}`],
    date: [() => `${next()} ${one('+', '-')} ${one('1d', '2w', '1mo')}`, () => `${next()} + (${next('num')} * 1d)`],
    bool: [
      () => `${next('num')} ${one('==', '!=', '<', '>=')} ${next('num')}`,
      () => `${next('text')} ${one('==', '!=', 'contains')} ${next('text')}`,
      () => `${next('choice')} ${one('==', '!=')} ${next('choice')}`,
      () => `${next('choice')} in [open, shut]`,
      () => `${next('date')} ${one('==', '<')} ${next('date')}`,
      () => `${next()} ${one('and', 'or')} ${next()}`,
      () => `not (${next()})`,
      () => `${x}.o != none and ${x}.o > ${next('num')}`,
      () => `${x}.o == none or ${x}.o > 1`,
      () => `${x}.n == none or ${x}.n > 1`,
      () => `${x}.n != none and ${x}.n > ${next('num')}`,
      () => `${x}.s == none or ${x}.s contains "a"`,
      () => `user.role == admin`,
      () => `alphanumeric(${next('text')})`,
      () => `${next('text')} in [i in rows: i.s]`,
      () => `user.role ${one('==', '!=')} ${one('admin', 'member')}`,
      () => `${next()} == ${next()}`,
    ],
    choice: [],
  };
  return one(...common, ...of[kind], ...of[kind])();
}

const HEAD = `app "A"
  home Main
  users people: Person

type Person
  id: Id
  email: Email
  role: admin | member

table people: Person

type Item
  id: Id
  n: Number
  o: Number?
  m: Money
  om: Money?
  s: Text
  os: Text?
  b: Bool
  ob: Bool?
  d: Date
  od: Date?
  c: open | shut
  oc: open | shut?

table rows: Item
`;

const KINDS: Kind[] = ['num', 'money', 'text', 'date', 'bool', 'choice'];
const FIELD: Record<Kind, [string, string]> = { num: ['o', 'Number?'], money: ['om', 'Money?'], text: ['os', 'Text?'], date: ['od', 'Date?'], bool: ['ob', 'Bool?'], choice: ['oc', 'open | shut?'] };

/** Each place takes a line or two that hold one expression, built from a kind. */
const places: { name: string; lines: (kind: Kind, n: number) => string[]; program: (lines: string[][]) => string }[] = [
  {
    name: 'api',
    lines: (kind, n) => {
      const e = value(kind, ['x', 'mine'], 3);
      return one(
        [`  let v${n} = ${e}`, `  add made${n}: Item = {n: 1, m: 1, s: "s", b: true, d: today, c: open, ${FIELD[kind][0]}: v${n}}`],
        [`  set x.${FIELD[kind][0]} = ${e}`],
        [`  require ${value('bool', ['x', 'mine'], 3)} else "no {${e}}"`],
        [`  let w${n} = {value: ${e}} if ${value('bool', ['x'], 2)} else none`],
      );
    },
    program: (lines) =>
      `${HEAD}\n${lines.map((body, i) => `api POST /p${i}/{id}\n  allow admin\n  load x: Item = id\n  let mine = first(rows)\n  require mine != none else "none"\n${body.join('\n')}\n  return x\n`).join('\n')}\nscreen Main\n  text "x"\n`,
  },
  {
    name: 'return',
    lines: (kind, n) => [`k${n}: ${value(kind, ['x'], 3)}`],
    program: (lines) =>
      `${HEAD}\n${lines.map((body, i) => `api GET /p${i}/{id}\n  allow admin\n  load x: Item = id\n  return {${body.join(', ')}, list: i in rows: {v: i.n, w: {z: i.o} if i.b else none}}\n`).join('\n')}\nscreen Main\n  text "x"\n`,
  },
  {
    name: 'screen',
    lines: (kind, n) => {
      gated = true;
      const e = value(kind, ['x', 'mine'], 3);
      return one(
        [`    stat "n" ${value('num', ['x'], 2)}`],
        [`    bars h in hidden: h.s, ${value('num', ['h'], 1)}`],
        [`    list h in hidden`, `      text h.n`],
        [`    text "{${e}}"`],
        [`    text ${e}`],
        [`    text "t" when ${value('bool', ['x', 'mine'], 3)}`],
        [`    text "t" bold if ${value('bool', ['x'], 3)} else muted`],
        [`    button "B${n}" -> POST /p/{x.id} {v: ${e}} then toast "{${e}}" danger when ${value('bool', ['x'], 2)}`],
        [`    button "B${n}" disabled if ${value('bool', ['x', 'mine'], 3)} -> POST /p/{x.id} {v: ${e}} as got${n} then toast "{got${n}} {${e}}"`],
      );
    },
    program: (lines) =>
      `${HEAD}\napi POST /p/{id}\n  allow admin\n  input v: Text?\n  return id\n\n${lines.map((body, i) => `screen ${i ? `S${i}` : 'Main'}\n  data rows: [Item] = GET /rows\n  data hidden: [Item] = GET /secret when user.role == admin\n  data dep: Item? = GET /one/{first(rows).id} when first(rows) != none\n  let mine = first(rows)\n  let late = h in hidden where h.n > 1\n  list x in rows\n${body.join('\n')}\n`).join('\n')}\napi GET /secret\n  allow admin\n  return rows\n\napi GET /one/{id}\n  allow signedIn\n  load y: Item = id\n  return y\n\napi GET /rows\n  allow signedIn\n  return rows\n`,
  },
  {
    name: 'form',
    lines: (kind, n) => ((gated = false), [`    field f${n}: ${FIELD[kind][1]} "F" = ${value(kind, ['mine'], 3)}`]),
    program: (lines) =>
      `${HEAD}\napi POST /p\n  allow admin\n  return 1\n\n${lines.map((body, i) => `screen ${i ? `S${i}` : 'Main'}\n  data rows: [Item] = GET /rows\n  let mine = first(rows)\n  form "Save" -> POST /p {}\n${body.join('\n')}\n`).join('\n')}\napi GET /rows\n  allow signedIn\n  return rows\n`,
  },
];

test('every accepted expression generates code that type-checks', { timeout: 600_000 }, () => {
  const clients = new Map<string, Map<string, string>>();
  const servers: string[] = [];
  const folder = join(scratch, 'types');
  const shared = sharedRuntime(folder);
  for (const place of places) {
    const kept: string[][] = [];
    for (let n = 0; n < 2500 && kept.length < 200; n++) {
      const lines = place.lines(one(...KINDS), n);
      if (!compile([{ file: 'a.lakon', text: place.program([lines]) }]).diagnostics.length) kept.push(lines);
    }
    assert.ok(kept.length >= 60, `${place.name}: only ${kept.length} accepted`);
    const result = compile([{ file: 'a.lakon', text: place.program(kept) }]);
    assert.deepEqual(result.diagnostics, []);
    for (const content of [...result.files.values(), ...result.server.values()]) assert.doesNotMatch(content, UNSAFE);
    clients.set(`types_${place.name}`, result.files);
    writeServer(join(folder, place.name), shared, result.server);
    servers.push(`${place.name}/**/*.ts`);
  }
  const config = { extends: join(root, 'tsconfig.json'), compilerOptions: { typeRoots: [join(root, '../app/node_modules/@types')] }, include: servers };
  writeFileSync(join(folder, 'tsconfig.json'), JSON.stringify(config));
  const server = spawnSync(process.execPath, [join(root, '../app/node_modules/typescript/bin/tsc'), '-p', join(folder, 'tsconfig.json')], { encoding: 'utf8' });
  const failed = [...server.stdout.matchAll(/(\w+)\/(\w+\.ts)\((\d+),(\d+)\): error (.*)/g)].slice(0, 8).map((m) => `${m[1]}/${m[2]}:${m[3]} ${m[5]}\n    ${readFileSync(join(folder, m[1]!, m[2]!), 'utf8').split('\n')[Number(m[3]) - 1]!.trim()}`);
  assert.equal(server.status, 0, failed.join('\n'));
  typecheck(clients);
});

test('a field filled from what may be `none`, as a small model wrote it', () => {
  const program = `${HEAD}
api POST /rate
  allow admin
  input stars: Number
  return stars

api GET /mine
  allow signedIn
  return first(rows)

screen Main
  data mine: Item? = GET /mine
  form "Rate" -> POST /rate
    field stars: Number "Stars" = (mine.o ?? 1) required
`;
  const result = compile([{ file: 'a.lakon', text: program }]);
  assert.deepEqual(result.diagnostics, []);
  typecheck(new Map([['types_p3', result.files]]));
});
