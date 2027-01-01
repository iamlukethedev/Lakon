// 0.8.0: an accepted program always type-checks, also where lists built from different values are joined.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { compile } from '../src/compile.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const folder = mkdtempSync(join(tmpdir(), 'lakon-v28-'));
after(() => rmSync(folder, { recursive: true, force: true }));
const shared = sharedRuntime(folder);

/** `none` in one list and a choice in the other, items of a table beside a cast with `none`, and words written out. */
const CASTS = `app "Mx"
  home Home
  users people: Person

type Person
  id: Id
  email: Email
  role: a | b

type Charge
  id: Id
  label: Text
  state: open | paid
  done: Bool
  note: Text?
  at: Date

type Entry
  id: Id
  label: Text
  state: open | paid?
  done: Bool
  note: Text?
  at: Date

table charges: Charge

api GET /flatAs
  allow signedIn
  let one = c in charges: {id: c.id, label: c.label, state: none, done: c.done, note: none, at: c.at} as Entry
  let two = c in charges: {id: c.id, label: c.label, state: c.state, done: false, note: "x", at: c.at} as Entry
  return e in flat(g in [{lines: one}, {lines: two}]: g.lines) sort e.at desc

api GET /listAs
  allow signedIn
  let one = c in charges: {id: c.id, label: c.label, state: none, done: c.done, note: none, at: c.at} as Entry
  let two = c in charges: {id: c.id, label: c.label, state: c.state, done: false, note: "x", at: c.at} as Entry
  return e in flat([two, one]) where e.state != none sort e.at, e.label desc

api GET /condAs
  allow signedIn
  input x: Bool
  let one = c in charges: {id: c.id, label: c.label, state: none, done: c.done, note: none, at: c.at} as Entry
  let two = c in charges: {id: c.id, label: c.label, state: c.state, done: false, note: "x", at: c.at} as Entry
  let both = one if x else two
  return {n: count(both), f: first(both), u: unique(both), a: any(y in both where y.done), s: sum(y in both: 1), t: y in both sort y.at limit 3, m: y in both: y.label}

api GET /literals2
  allow signedIn
  input x: Bool
  let one = c in charges: {done: false, t: "a"}
  let two = c in charges: {done: c.done, t: c.label}
  let both = one if x else two
  return {a: e in both sort e.done, f: first(both), u: unique(both), l: e in flat([one, two]) where e.done sort e.t, c: sum(e in flat([one, two]): 1)}

api GET /written
  allow signedIn
  input x: Bool
  let one = c in charges: {done: false, n: 1}
  return e in flat([one, [{done: x, n: 2}]]) sort e.n

api GET /spread
  allow signedIn
  let one = c in charges: {...c, extra: false}
  let two = c in charges: {...c, extra: c.done}
  return e in flat([one, two]) where e.extra sort e.at

api GET /casts2
  allow signedIn
  input x: Bool
  let one = c in charges: {...c, state: none} as Entry
  let two = charges as Entry
  return {a: flat([one, two]), b: flat([two, one]), c: e in (one if x else two) sort e.at, d: unique(flat([one, two]))}

screen Home
  data f = GET /flatAs
  list e in f sort e.at
    text e.label
`;

const WORDS = `app "Mx"
  home Home
  users people: Person

type Person
  id: Id
  email: Email
  role: a | b

type Charge
  id: Id
  label: Text
  state: open | paid
  done: Bool
  note: Text?
  at: Date

table charges: Charge

api GET /narrow
  allow signedIn
  let one = c in charges: {state: open, n: 1}
  let two = c in charges: {state: c.state, n: 2}
  return e in flat([one, two]) sort e.n

api GET /bools
  allow signedIn
  input x: Bool
  let one = c in charges: {done: false, state: open}
  let two = c in charges: {done: c.done, state: c.state}
  return {d: flat([one, two]), e: flat([two, one])}

api GET /scalars
  allow signedIn
  input x: Bool
  let one = c in charges: open
  let two = c in charges: c.state
  return {d: flat([one, two]), e: flat([two, one]), g: open in flat([two, one])}

api GET /spread
  allow signedIn
  let one = c in charges: {...c, extra: false}
  let two = c in charges: {...c, extra: c.done}
  return e in flat([one, two]) where e.extra sort e.at

api GET /fallback
  allow signedIn
  let one = c in charges: c.state ?? open
  let two = c in charges: c.state
  return {d: flat([one, two]), e: flat([two, one])}

api GET /nones
  allow signedIn
  let one = c in charges: c.note
  let two = c in charges: c.label
  return {a: flat([two, one]), b: flat([one, two])}

screen Home
  text "a"
`;

const OPTIONAL = `app "Mx"
  home Home
  users people: Person

type Person
  id: Id
  email: Email
  role: a | b

type Charge
  id: Id
  label: Text
  state: open | paid
  done: Bool
  note: Text?
  at: Date

table charges: Charge

api GET /opt
  allow signedIn
  let one = c in charges: {v: c.label}
  let two = c in charges: {v: c.note}
  return {a: flat([one, two]), b: flat([two, one])}

api GET /opt2
  allow signedIn
  let one = c in charges: c.label
  let two = c in charges: c.note
  return {a: flat([one, two]), b: flat([two, one])}

api GET /all
  allow signedIn
  return charges

screen Home
  data f = GET /all
  let one = x in f: open
  let two = x in f: x.state
  let three = x in f: {v: x.label, s: open}
  let four = x in f: {v: x.note, s: x.state}
  let five = x in f: {v: x.label}
  let six = x in f: {v: x.note}
  text "{count(flat([one, two]))} {count(flat([two, one]))}"
  list e in flat([three, four]) sort e.v
    text e.v
  list e in flat([four, three]) sort e.v
    text e.v
  list e in flat([six, five]) sort e.v
    text e.v
  list e in flat([five, six]) sort e.v
    text e.v
`;

const TARGETS = `app "Mx"
  home Home
  users people: Person

type Person
  id: Id
  email: Email
  name: Text?
  role: a | b
  pic: Photo?

type Face
  id: Id
  name: Text?
  pic: Photo?

type Charge
  id: Id
  label: Text
  at: Date

table charges: Charge

api GET /a
  allow signedIn
  return first(charges) as Charge

api GET /b
  allow signedIn
  return {one: first(charges) as Charge, all: charges as Charge, p: first(people) as Face, ps: people as Face, me: first(p in people where p.id == user.id) as Face}

api GET /c
  allow signedIn
  let x = charges as Charge
  return x

screen Home
  data f = GET /c
  text "{count(f)}"
`;

/** An item written out with `none`, cast `as` a type, then joined with one from the table. */
const ENTRIES = `app "Repro"
  home Home

type Entry
  id: Id
  status: open | shut?

type Thing
  id: Id
  status: open | shut

table things: Thing

api GET /x
  allow anyone
  let a = t in things: {id: t.id, status: none} as Entry
  let b = t in things: {id: t.id, status: t.status} as Entry
  return e in flat(g in [{lines: a}, {lines: b}]: g.lines)

screen Home
  title "Home"
  data rows = GET /x
  list r in rows
    text r.status
`;

test('servers and screens of programs that join unlike lists type-check', () => {
  const projects = new Map<string, Map<string, string>>();
  const names: string[] = [];
  for (const [name, text] of Object.entries({ CASTS, WORDS, OPTIONAL, TARGETS, ENTRIES })) {
    const result = compile([{ file: 'app.lakon', text }]);
    assert.deepEqual(result.diagnostics.map((d) => `${name} ${d.line} ${d.message}`), []);
    writeServer(join(folder, name), shared, result.server);
    names.push(name);
    projects.set(name, result.files);
  }
  typecheckServers(folder, names);
  typecheck(projects);
});
