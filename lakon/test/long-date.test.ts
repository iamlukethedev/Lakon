import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clean, one, scratch, serving } from './behaviour-support.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

test('longDate spells out months without changing month or dropping the local day', async () => {
  const show = `api POST /display
  allow anyone
  input stamp: Date?
  return {label: "{stamp as longDate}", short: "{stamp as month}"}
`;
  await serving('long-date', show, async call => {
    for (const [stamp, label, short] of [['2028-02-29', '29 February 2028', 'Feb'], ['2027-09-01', '1 September 2027', 'Sep'], [null, '', '']]) {
      assert.deepEqual(await call('POST', '/display', { stamp }), { status: 200, body: { label, short } });
    }
  });
  const app = clean('screen Main\n  state longDate: Date = today\n  text "{longDate as longDate} {now as longDate}"\n');
  typecheck(new Map([['long_date', app.files]]));
  const site = clean(`site "Days"\n\n${show}\npage Home at "/"\n  text "{today as longDate}"\n`);
  writeServer(scratch + '/longDatePage', sharedRuntime(scratch + '/longDates'), site.server);
  typecheckServers(scratch, ['long-date', 'longDatePage']);
  one('screen Main\n  text "{1 as longDate}" #!\n', 'type-mismatch', /as longDate/);
});
