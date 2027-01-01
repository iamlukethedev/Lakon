import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clean, found, scratch, serving } from './behaviour-support.ts';
import { typecheckServers } from './server-support.ts';
import { typecheck } from './support.ts';

const source = `api POST /dates
  allow anyone
  input day: Date?
  input term: Number
  return {end: day + (1y if term == 1 else 2y if term == 2 else 3y), before: day - ((2d if term == 1 else 4d) if term < 3 else 8d)}

screen Dates
  state term: Number = 1
  text today + (1y if term == 1 else 2y if term == 2 else 3y)
`;

test('calendar shifts take nested choices of one unit on either branch', async () => {
  await serving('date-branches', source, async call => {
    for (const [i, before] of ['2024-02-27', '2024-02-25', '2024-02-21'].entries()) {
      assert.deepEqual((await call('POST', '/dates', { day: '2024-02-29', term: i + 1 })).body, { end: `202${5 + i}-02-28`, before });
    }
    assert.deepEqual((await call('POST', '/dates', { term: 2 })).body, { end: null, before: null });
  });
  typecheckServers(scratch, ['date-branches']);
  typecheck(new Map([['date_branches', clean(source).files]]));
});

test('a nested date shift never silently changes the unit or treats numbers as dates', () => {
  for (const invalid of ['3mo', '3', 'none']) {
    assert.ok(found(source.replace('else 3y', 'else ' + invalid)).length);
  }
});

test('an empty branch keeps the item type and the first date can still be missing', async () => {
  const example = `api POST /choose
  allow anyone
  input day: Date
  input skip: Bool
  let options = [] if skip else dates(day, day)
  let slot = first(options)
  return slot + 1d when slot != none
  return day
screen Dates
  text "Dates"
`;
  const names: string[] = [];
  for (const [index, program] of [example, example.replace('[] if skip else dates(day, day)', 'dates(day, day) if not skip else []')].entries()) {
    const name = 'date-choice-' + index;
    names.push(name);
    await serving(name, program, async call => {
      for (const skip of [true, false]) {
        assert.equal((await call('POST', '/choose', { day: '2024-02-28', skip })).body, skip ? '2024-02-28' : '2024-02-29');
      }
    });
    assert.ok(found(program.replace('slot + 1d', 'slot + 1')).length);
  }
  typecheckServers(scratch, names);
});
