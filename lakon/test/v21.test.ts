// 0.6.3: two faults of forms, and what a reader of the rulebook wrote that was refused.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { compile } from '../src/compile.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const HEAD = `app "A"
  home S
  users people: Person

type Person
  id: Id
  email: Email
  role: owner | staff

type Mark
  pupilId: Id
  score: Number?

type Pupil
  id: Id
  name: Text
  marks: [Mark]?
  kind: check-up | visit

type Room
  pupils: [Pupil]?

type Step
  action: Text
  note: Text

type Log
  id: Id
  history: [Step]

table people: Person
table pupils: Pupil
table logs: Log

api GET /pupils
  allow signedIn
  input id: Id?
  input n: Number?
  return pupils

api GET /pupils/{id}
  allow signedIn
  load p: Pupil = id
  return p

api GET /room
  allow signedIn
  return {pupils: pupils if user.role == owner else none} as Room

api POST /marks
  allow signedIn
  input marks: [Mark]

api POST /notes
  allow signedIn
  input name: Text
  input note: Text?

api POST /logs/{id}
  allow signedIn
  load log: Log = id
  set log.history = flat(h in [log.history, [{action: "sent", note: "x"}]]: h)
  add l: Log = {history: [{action: "a", note: "b"}]}
  return {count: count(l in logs where l.id != id)}

api POST /kinds
  allow signedIn
  input kind: check-up | visit
  return {count: count(p in pupils where p.kind == kind or p.kind == check-up)}

screen S
`;
const build = (screen: string) => compile([{ file: 'a.lakon', text: HEAD + screen }]);
const said = (screen: string) => build(screen).diagnostics.map((d) => d.message);
const made = (screen: string) => {
  const built = build(screen);
  assert.deepEqual(built.diagnostics.map((d) => d.message), []);
  typecheck(new Map([['v21', built.files]]));
  return built.files.get('S.tsx')!;
};

test('the server of the head, with an item named as an added row is, type-checks', () => {
  const built = build('  title "S"\n');
  assert.deepEqual(built.diagnostics.map((d) => d.message), []);
  const temp = mkdtempSync(join(tmpdir(), 'lakon-v21-'));
  try {
    writeServer(join(temp, 's'), sharedRuntime(temp), built.server);
    typecheckServers(temp, ['s']);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('forms side by side on a screen with parameters have keys of their own', () => {
  const built = compile([{ file: 'a.lakon', text: `${HEAD}  title "S"
screen T(id: Id)
  form "One" -> POST /notes {name: "a", note: note}
    field note: Text? "A"
  form "Two" -> POST /notes {name: "b", note: note}
    field note: Text? "B"
` }]);
  const keys = [...built.files.get('T.tsx')!.matchAll(/key=\{[^\n]*/g)].map((found) => found[0]);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
});

// Each of these passed the checker and wrote code that did not type-check.
test('what only one branch of a condition reads is known to TypeScript where it is read', () => {
  made(`  data all = GET /pupils
  data one = GET /pupils/{user.id} when user.role == staff and any(p in all where p.id == user.id)
  state chosen: Id? = none
  pick chosen "P" from p in all: p.name
  data picked = GET /pupils?id={chosen}
  text "none" when user.role == staff and count(picked) == 0
  text "{one.name}" when one != none
`);
});

test('rows, and what they start from, may come of a list that may be `none`', () => {
  const code = made(`  data room = GET /room
  data all = GET /pupils
  let top = first(p in all)
  form "Save" -> POST /marks
    rows marks from p in room.pupils: "{p.name}"
      field pupilId: Id = p.id
      field score: Number? "Score" = first(m in top.marks where m.pupilId == p.id: m.score)
`);
  assert.match(code, /\?\? \[\]/);
});

test('a path may use a `let` made from data loaded above it', () => {
  made(`  data all = GET /pupils
  let top = first(p in all)
  let n = count(all)
  data one = GET /pupils/{top.id} when top != none
  data more = GET /pupils?n={n}
  text "{one.name}" when one != none
  text "{count(more)} of {n}"
`);
});

test('but not of data loaded below it, which is said', () => {
  const messages = said(`  let top = first(p in all)
  data one = GET /pupils/{top.id} when top != none
  data all = GET /pupils
  text "{one.name}" when one != none
`);
  assert.ok(messages.some((message) => message.includes('Move `data all` above `data one`.')), messages.join('\n'));
});

test('a choice word may hold a `-`, unspaced, and `a - b` is still a subtraction', () => {
  made(`  data all = GET /pupils
  state kind: check-up | visit = check-up
  select kind "Kind"
  list p in all where p.kind == kind
    text "{p.name}" when p.kind == check-up
    text "{count(all)-1}"
`);
});

test('the text of a `search` is sent trimmed, and as nothing where the input may be', () => {
  const code = made(`  state name: Text = ""
  state note: Text = ""
  search name "Name"
  search note "Note"
  button "Send" -> POST /notes {name: name, note: note}
`);
  assert.match(code, /name: \S*name\S*\.trim\(\),/);
  assert.match(code, /note: \S*note\S*\.trim\(\) \|\| null/);
});

test('a `list` with no name for its items is one mistake, with the line to write', () => {
  const messages = said(`  data room = GET /room
  list room.pupils
    text "{p.name}"
    text "x" when p.name == ""
`);
  assert.deepEqual(messages, ['A list is written `x in list`, with a name for each item: `list p in room.pupils`.']);
});

test('a build says which generated file it replaced that had been edited, and nothing otherwise', () => {
  const temp = mkdtempSync(join(tmpdir(), 'lakon-v21-'));
  try {
    writeFileSync(join(temp, 'a.lakon'), `${HEAD}  title "S"\n`);
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
    const run = () => spawnSync(process.execPath, [cli, 'build', 'a.lakon', '--out', 'out', '--server-out', 'server'], { cwd: temp, encoding: 'utf8' });
    assert.equal(run().stderr, '');
    assert.equal(run().stderr, '');
    const file = join(temp, 'server/runtime/errors.ts');
    const made = readFileSync(file, 'utf8');
    writeFileSync(file, `${made}// mine\n`);
    assert.equal(run().stderr, 'Replaced server/runtime/errors.ts, which had been edited: every build writes generated files again.\n');
    assert.equal(readFileSync(file, 'utf8'), made);
    // Line ends a checkout changed are not an edit.
    writeFileSync(file, made.replaceAll('\n', '\r\n'));
    assert.equal(run().stderr, '');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('a wrong name in a row source or start is still told, and a hyphenated word is never read as a subtraction', () => {
  const rows = (from: string, extra = '') => `  data all = GET /pupils\n  form "Go" -> POST /marks {marks: marks}\n    rows marks from p in ${from}: "x"\n      field pupilId: Id = p.id\n${extra}`;
  assert.match(said(rows('all.pupilz')).join(), /no fields/);
  assert.match(said(rows('all', '      field score: Number "N" = first(m in nobody.marks: m.score)\n')).join(), /nothing called `nobody`/);
  assert.deepEqual(said('  let check = 3\n  let up = 1\n  text "{check-up}"\n'), ['`check-up` is one word here, the value of a choice. To take one from the other, write `check - up`.']);
});
