// What app screens were missing: `hero`, `quiet` and `small`, what leads a row, `go` and tabs, days by name.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { monthName, weekdayName } from '../../app/src/lakon/pure.ts';
import { compile } from '../src/compile.ts';
import { app, reportsWell, typecheck } from './support.ts';

const build = (text: string) => {
  const sources = [{ file: 'a.lakon', text }];
  const built = compile(sources, []);
  reportsWell(sources, built.diagnostics);
  return built;
};
const clean = (text: string) => {
  const built = build(text);
  assert.deepEqual(built.diagnostics.map((d) => d.message), []);
  return built;
};
const messages = (text: string) => build(text).diagnostics.map((d) => d.message).join('\n');

const HEAD = `app "A"
  tabs Home "Today" icon home, Spots

type Spot
  id: Id
  name: Text
  picture: Text?
  level: easy | hard
  day: Date
`;

const PROGRAM = `${HEAD}
screen Home
  title "Welcome"
  data spots: [Spot] = GET /spots
  hero "Tidepool" "{count(spots)} spots"
    image "/files/cove.jpg" "A cove"
    badge "Open" success
    stat "Spots" count(spots)
    button "Log a swim" -> go Log
    button "Browse" quiet -> go Spots
  list s in spots
    image s.picture "Drawing of {s.name}" small round
    text s.name bold
    text "{s.day as weekday}, {s.day as month}" muted
  list s in spots
    badge s.level
    text s.name
    button "Delete" danger -> toast "x"
  list s in spots
    icon pin
    text s.name
  list s in spots
    image s.picture "Big" wide
    text s.name
  row
    button "Add" small -> go Log
    button "Skip" quiet if count(spots) > 0 else muted -> go Log
  button "Remove all" danger -> toast "x"

screen Spots
  button "Log" -> go Log
  button "Log there" -> go Log("x")

screen Log(spot: Id?, note: Text?)
  text note
`;

test('a screen has a `hero`, whose first picture fills it, and quiet and small buttons', () => {
  const built = clean(PROGRAM.replace('quiet if count(spots) > 0 else muted', 'quiet'));
  const home = built.files.get('Home.tsx')!;
  assert.match(home, /<Hero\s+title="Tidepool"\s+line=\{[^]*?picture=\{'\/files\/cove\.jpg'\}\s+label="A cove"/);
  assert.doesNotMatch(home, /<Picture[^]*?cove\.jpg/);
  assert.match(home, /label="Browse"[^/]*bare/);
  assert.match(home, /label="Add"[^/]*small/);
  // The only button of its block is its main one: filled. Beside another it is outlined, before or after it.
  assert.doesNotMatch(home.replace(/=>/g, ''), /label="Remove all"[^/]*quiet/);
  const beside = clean('app "A"\n  home S\n\nscreen S\n  button "Delete" danger -> toast "a"\n  button "Save" -> toast "b"\n').files.get('S.tsx')!.replace(/=>/g, '');
  assert.match(beside, /label="Delete"\s+quiet\s+danger/);
  assert.doesNotMatch(beside, /label="Save"\s+quiet/);
  typecheck(new Map([['v17', built.files]]));
});

test('a small picture, an icon or a badge at the head of an item leads its row', () => {
  const home = clean(PROGRAM.replace('quiet if count(spots) > 0 else muted', 'quiet')).files.get('Home.tsx')!;
  assert.equal([...home.matchAll(/leading=\{/g)].length, 3);
});

test('`go` may leave out optional parameters at the end, and a tab may have a name of its own', () => {
  const built = clean(PROGRAM.replace('quiet if count(spots) > 0 else muted', 'quiet'));
  assert.match(built.files.get('Spots.tsx')!, /navigate\('Log', \{ spot: null, note: null \}\)/);
  assert.match(built.files.get('Spots.tsx')!, /navigate\('Log', \{ spot: 'x', note: null \}\)/);
  assert.match(built.files.get('_app.tsx')!, /labels=\{\{ Home: 'Today' \}\}/);
  assert.match(messages(`${HEAD}\nscreen Home\n  button "a" -> go Log\n\nscreen Spots\n  text "b"\n\nscreen Log(spot: Id?, n: Number)\n  text n\n`), /takes 2 arguments/);
  assert.match(messages(HEAD.replace('"Today"', '"{x}"') + '\nscreen Home\n  text "a"\n\nscreen Spots\n  text "b"\n'), /name of a tab/);
});

test('a `hero` holds only a few things, an app draws no SVG, and a page has no quiet buttons', () => {
  const screen = (body: string) => `app "A"\n  home S\n\nscreen S\n${body}`;
  assert.match(messages(screen('  hero "x"\n    text "no"\n')), /holds `badge`, `image`, `stat` and `button`, not `text`/);
  assert.match(messages(screen('  image "/files/a.svg" "A"\n')), /cannot draw an SVG/);
  assert.match(messages(screen('  hero "x"\n    image "/files/a.SVG" "A"\n')), /cannot draw an SVG/);
  assert.match(messages('site "S"\n\npage P at "/"\n  button "a" quiet -> go P\n'), /`quiet` does not apply/);
});

test('the server is given the project’s `files/`', () => {
  const built = clean(`${HEAD}\ntable spots: Spot\n\napi GET /spots\n  allow anyone\n  return spots\n\nscreen Home\n  text "a"\n\nscreen Spots\n  text "b"\n`);
  assert.deepEqual(built.folders.map(({ from, to }) => [from, to]), [['files', 'files']]);
});

test('a list followed only by what some roles see still ends the screen for the others', () => {
  const built = clean(`app "A"
  home S
  users people: Person

type Person
  id: Id
  email: Email
  role: admin | member

table people: Person

screen S
  data names: [Text] = GET /names
  list n in names
    text n
  button "Add" when user.role == admin -> toast "x"

screen Plain
  data names: [Text] = GET /names
  list n in names
    text n
  button "Add" -> toast "x"
`);
  assert.match(built.files.get('S.tsx')!, /listAtEnd=\{!\(eq\(user\.role, 'admin'\)\)\}/);
  assert.doesNotMatch(built.files.get('Plain.tsx')!, /listAtEnd/);
});

test('days and months by name', () => {
  assert.deepEqual([weekdayName('2027-02-14'), monthName('2027-02-14'), weekdayName(null), monthName(undefined)], ['Sun', 'Feb', '', '']);
});

test('the rulebook of an app stays short', () => {
  const read = (name: string) => readFileSync(join(app, '../lakon', name), 'utf8');
  // About 3.9 characters to a token in these files.
  assert.ok((read('SPEC.md') + read('APP.md')).length < 21_000);
});

test('a hero or stat can pair a named label with a parenthesised value', () => {
  const pair = `app "Guide"
  home Home
screen Home
  data spots: [Spot] = GET /spots
  let heading = "Visits"
  hero heading (today as "DD MMM YYYY")
    stat heading (count(spots) + 1)
  list s in spots
    stat s.name (s.day as date)
type Spot
  id: Id
  day: Date
  name: Text
`;
  const files = clean(pair).files;
  assert.match(files.get('Home.tsx')!, /heading/);
  typecheck(new Map([['pairedLabels', files]]));
  assert.match(messages(pair.replace('hero heading (', 'hero heading(')), /no function/);
  assert.match(messages(pair.replace('hero heading (', 'text heading (')), /no function/);
  clean(pair.replace('hero heading (today as "DD MMM YYYY")', 'hero upper (heading) "Welcome"'));
});
