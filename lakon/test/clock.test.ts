// Which screens are drawn again as time goes by: those whose source reads `now` or `today`.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checks, clean } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const APP = `app "A"
  home Main
  users people: Person

type Person
  id: Id
  email: Email
  role: admin | member

table people: Person

type Item
  id: Id
  name: Text
  due: Date
  seen: DateTime

table items: Item

api GET /items
  allow signedIn
  return i in items

view Age(due: Date)
  let soon = today + 7d
  text "Due soon" when due < soon

api GET /items/on
  allow signedIn
  input day: Date
  return i in items where i.due == day

api POST /notes
  allow signedIn
  input on: Date
  return {ok: true}

screen Main
  data list = GET /items
  list i in list
    text i.name
`;
const built = (screen: string) => {
  const result = clean(`${APP}\nscreen Other\n  data list = GET /items\n${screen}`);
  checks.set(`clock_${checks.size}`, result.files);
  return result.files;
};

test('a screen that reads neither has no clock', () => {
  const files = built('  list i in list\n    text i.name\n');
  assert.doesNotMatch(files.get('Other.tsx')! + files.get('Main.tsx')!, /useClock|useAskedAt/);
});

test('one that reads `today` turns with the day, and one that reads `now` with the minute', () => {
  for (const [screen, clock] of [
    ['  list i in list where i.due >= today\n    text i.name\n', /useClock\('days'\);/],
    ['  list i in list\n    text "Old" when i.seen < now - 1h\n', /useClock\(\);/],
    ['  let limit = now - 1h\n  list i in list\n    text "Old" when i.seen < limit\n', /useClock\(\);/],
    ['  list i in list\n    use Age(due: i.due)\n', /useClock\('days'\);/],
  ] as const) assert.match(built(screen).get('Other.tsx')!, clock);
});

test('a default from the clock is read as of when the form opened, also through a `let`', () => {
  const made = built('  let soon = today + 7d\n  form "Note" -> POST /notes\n    field on: Date = soon\n').get('Other.tsx')!;
  assert.match(made, /initial=\{\(\$opened\) => \(\{\n\s+on: toDate\(\(shiftDays\(\$opened\.today, 7\)\)\),/);
});

test('rows start from the clock as of when the form opened, and a row added later from the clock then', () => {
  const made = built('  form "Note" -> POST /all {all: parts}\n    rows parts "Part"\n      field on: Date "On" = today\n\napi POST /all\n  allow anyone\n  input all: [Part]\n  return {ok: true}\n\ntype Part\n  on: Date\n').get('Other.tsx')!;
  assert.match(made, /initial=\{\(\$opened\) => \(\{\n\s+parts: .*\$opened\.today/);
  assert.match(made, /blank=\{(?:(?!\$opened)[\s\S])*today\(\)/);
});

test('a `min` or `max` from the clock turns with it, and a path is asked with the clock held', () => {
  const low = built('  form "Note" -> POST /notes\n    field on: Date "On" min today\n').get('Other.tsx')!;
  assert.match(low, /useClock\('days'\);/);
  assert.match(low, /minimumDate=\{toDate\(today\(\)\)\}/);
  const path = built('  data due = GET /items/on?day={today}\n  state q: Text = ""\n  list i in due\n    text i.name\n').get('Other.tsx')!;
  assert.match(path, /\$asked\.today\}`, ''\)/);
});

test('what these programs generate type-checks', () => {
  typecheck(checks);
});
