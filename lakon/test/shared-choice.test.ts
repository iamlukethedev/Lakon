import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `app "Days"
  tabs Plan, Runs, Archive
screen Plan
  shared day: early | late = early
  select day "Day"
  button "Later" -> set day = late then go Runs
screen Runs
  shared day: early | late = early
  data trips: Number = GET /trips/{day}
  text trips
screen Archive
  state day: early | late = late
  select day "Day"
`;

test('only explicit shared choices use the same session value across tabs', () => {
  const { files } = clean(source);
  for (const screen of ['Plan', 'Runs']) assert.match(files.get(screen + '.tsx')!, /useSharedChoice<.*>\(['"]day['"],/);
  assert.doesNotMatch(files.get('Archive.tsx')!, /useSharedChoice/);
  typecheck(new Map([['sharedChoice', files]]));
});

test('shared choices need the same options and literal default on every screen', () => {
  for (const replacement of ['early | late = late', 'late | early = early', 'early | other = early', 'Text = "early"', 'early | late? = none']) {
    assert.match(found(source.replace('early | late = early', replacement)).join(), /bad-state-type.*shared/);
  }
});

test('a reusable view cannot silently discard a shared declaration', () => {
  assert.match(found(source + `view Heading(label: Text)
  shared day: early | late = early
  text label
`).join(), /syntax.*screen/);
});

test('a page or a screen-specific starting value cannot define a session choice', () => {
  assert.match(found(`site "Days"
  menu Home
page Home at "/"
  shared day: early | late = early
  text day
`).join(), /bad-state-type.*Only app screens/);
  assert.match(found(source + `screen Detail(initial: early | late)
  shared day: early | late = initial
  text day
`).join(), /bad-state-type.*fixed starting option/);
});
