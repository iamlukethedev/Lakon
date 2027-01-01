import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `app "Dates"
  home Main
api GET /calendar
  allow anyone
  input day: Date
  return day
screen Main
  state chosen: Date = today
  data result = GET /calendar?day={chosen as iso}
  date chosen "Day"
  text result
`;

test('ISO days can fill date queries without admitting arbitrary strings or empty required dates', () => {
  const files = clean(source).files;
  const optional = source.replace('input day: Date','input day: Date?').replace('  state chosen: Date = today','  let chosen = first(d in dates(today, today) where d < today)').replace('  date chosen "Day"\n','');
  const missing = clean(optional).files;
  assert.match(missing.get('Main.tsx')!, /lift\(.*first.*,[ ]isoDate\)/);
  typecheck(new Map([['isoDay',files],['absentDay',missing]]));
  for (const invalid of [
    optional.replace('input day: Date?', 'input day: Date'),
    source.replace('as iso','as date'),
    source.replace('input day: Date','input day: DateTime'),
    source.replace('chosen as iso','"arbitrary"'),
  ]) assert.match(found(invalid).join('\n'), /api-mismatch/);
});

test('a missing ISO date in a site query leaves the following text value for path escaping', () => {
  const site = `site "Dates"
api GET /calendar
  allow anyone
  input day: Date?
  input who: Text
  return who
page Main at "/"
  let chosen = first(d in dates(today, today) where d < today)
  data result = GET /calendar?day={chosen as iso}&who={"a&b"}
  text result
`;
  const result = clean(site);
  assert.match([...result.files.values(), ...result.server.values()].join('\n'), /day=\$\{lift\(.*isoDate\)\}&who=\$\{['"]a&b['"]\}/);
});
