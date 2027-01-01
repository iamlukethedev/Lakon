// 0.6.3: labels of choice values, `typed` dates and `rows ... required`.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { compile } from '../src/compile.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const HEAD = `app "A"
  home S

type Visit
  id: Id
  kind: check-up "check-up" | vaccination "Jab" | surgery
  seenOn: Date
  at: DateTime

table visits: Visit

api GET /visits
  allow anyone
  return visits

api POST /visits
  allow anyone
  input kind: check-up | vaccination | surgery
  input seenOn: Date?
  add v: Visit = {kind: kind, seenOn: seenOn ?? today, at: now}
  return {said: "{v.kind}"}

api POST /marks
  allow anyone
  input ids: [Id]

screen S
  data all = GET /visits
`;
const build = (screen: string) => compile([{ file: 'a.lakon', text: HEAD + screen }]);
const said = (screen: string) => build(screen).diagnostics.map((d) => d.message);
const made = (screen: string) => {
  const built = build(screen);
  assert.deepEqual(built.diagnostics.map((d) => d.message), []);
  typecheck(new Map([['v22', built.files]]));
  return built;
};
const form = (lines: string) => `  form "Add" -> POST /visits\n    field kind: check-up | vaccination | surgery "Kind" = check-up\n${lines}`;
const rows = (rule: string) => `  form "Save" -> POST /marks {ids: (m in marks where m.seen: m.id)}\n    rows marks from v in all: "{v.kind}" ${rule}\n      field id: Id = v.id\n      field seen: Bool "Seen"\n    button "Also" -> POST /marks {ids: (m in marks: m.id)}\n`;

test('a label after a choice value is given to the app and the server, and changes nothing where none is written', () => {
  const built = made('  list v in all\n    text "{v.kind}, stored as {v.kind as word}"\n    empty "-"\n');
  assert.match(built.files.get('choice-labels.ts')!, /'check-up': 'check-up',\n {2}'vaccination': 'Jab',\n\};/);
  assert.match(built.files.get('S.tsx')!, /import '\.\/choice-labels';/);
  assert.match(built.server.get('choice-labels.ts')!, /from '\.\/pure\.ts'/);
  assert.match(built.server.get('apis.ts')!, /import '\.\/choice-labels\.ts';/);
  const temp = mkdtempSync(join(tmpdir(), 'lakon-v22-'));
  try {
    writeServer(join(temp, 's'), sharedRuntime(temp), built.server);
    typecheckServers(temp, ['s']);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  const plain = compile([{ file: 'a.lakon', text: (HEAD + '  title "S"\n').replace(' "check-up"', '').replace(' "Jab"', '') }]);
  assert.equal(plain.files.has('choice-labels.ts') || plain.server.has('choice-labels.ts'), false);
});

test('a label is refused on a field line, when empty, and when a word already shows another way', () => {
  assert.match(said('  form "Go" -> POST /marks {ids: []}\n    field k: a "A" | b "Kind" = b\n')[0]!, /^Write this line as `field k: a "A" \| b "B" "Kind" = b`:/);
  assert.match(said('  form "Go" -> POST /marks {ids: []}\n    field k: a "A" | b = b\n')[0]!, /^Write this line as `field k: a "A" \| b "B" "Label" = b`:/);
  assert.match(said('  state k: check-up "Visit" | surgery = surgery\n  select k "K"\n')[0]!, /already shows as "check-up".*Write `check-up "check-up"`/);
  assert.match(said('  state k: a "" | b = b\n  select k "K"\n')[0]!, /plain words in quotes/);
});

test('`typed` makes a plain box on a field and on a `date`, and is refused on anything but a day', () => {
  const screen = made(`  state from: Date? = none\n  date from "From" typed\n${form('    field seenOn: Date? "Day" typed min today\n')}`).files.get('S.tsx')!;
  assert.match(screen, /<TypedDate label="From" /);
  assert.match(screen, /<TextField label="Day" \{\.\.\.DAY_BOX\} /);
  assert.match(screen, /isDay\(\), onDay\(rules\.notInPast\(\)\)/);
  assert.match(screen, /seenOn: typedDay\(f\.seenOn\)/);
  assert.match(said(form('    field n: Text "N" typed\n')).join(), /goes on a `Date`.*`n` is Text: take `typed` out/);
  assert.match(said(form('    field at: DateTime "At" typed\n')).join(), /a `DateTime` keeps its picker: take `typed` out/);
});

test('`required` after `rows` holds back the form and a button that sends them', () => {
  const screen = made(rows('required')).files.get('S.tsx')!;
  assert.match(screen, /required=\{\['marks'\]\}/);
  assert.match(screen, /form\.send\(\['marks'\], \['marks'\]/);
  assert.doesNotMatch(made(rows('')).files.get('S.tsx')!, /required=/);
  assert.match(said('  form "Go" -> POST /marks {ids: (m in marks: m.id)}\n    rows marks "M" required\n      field id: Id "I"\n').join(), /`required` after `rows` goes with `from`.*`min 1`/);
  assert.deepEqual(said('  form "Go" -> POST /marks {ids: (m in marks: m.id)}\n    rows marks required from v in all: "x"\n      field id: Id = v.id\n'), ['`required` goes at the end: `rows marks from x in list: "{x.name}" required`.']);
});

test('emails and websites show the label too', () => {
  const mail = compile([{ file: 'a.lakon', text: `app "A"
  home S
  users people: Person

type Person
  id: Id
  email: Email
  role: owner | staff

type Visit
  id: Id
  kind: check-up "check-up" | surgery

table people: Person
table visits: Visit

api POST /visits
  allow signedIn
  add v: Visit = {kind: check-up}
  run tell(v)

flow tell(v: Visit)
  send email to "a@b.co" "Booked" "Your {v.kind} is booked"

screen S
  title "S"
` }]);
  assert.deepEqual(mail.diagnostics.map((d) => d.message), []);
  assert.match(mail.server.get('flows.ts')!, /import '\.\/choice-labels\.ts';[\s\S]*words\(/);

  const site = compile([{ file: 's.lakon', text: `site "Pets"

type Pet
  id: Id
  visit: check-up "check-up" | surgery

table pets: Pet

api GET /pets
  allow anyone
  return pets

page Home at "/"
  title "Home"
  data pets = GET /pets
  list p in pets
    text "{p.visit}"
` }]);
  assert.deepEqual(site.diagnostics.map((d) => d.message), []);
  assert.match(site.server.get('choice-labels.ts')!, /runtime\/site\/index\.ts[\s\S]*siteLabels\(shown\);/);
  const temp = mkdtempSync(join(tmpdir(), 'lakon-v22-'));
  try {
    const shared = sharedRuntime(temp);
    writeServer(join(temp, 'm'), shared, mail.server);
    writeServer(join(temp, 's'), shared, site.server);
    typecheckServers(temp, ['m', 's']);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
