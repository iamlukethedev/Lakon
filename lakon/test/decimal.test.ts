import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clean, one, scratch, serving } from './behaviour-support.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const api = `api POST /show
  allow anyone
  input decimal3: Number?
  return {shown: "{decimal3 as decimal 3}"}
`;

test('three decimal places keep trailing zeros, round ties and omit group separators on the server', async () => {
  await serving('decimals', api, async (call) => {
    for (const [decimal3, shown] of [[1234.5, '1234.500'], [1.2345, '1.235'], [-0.0005, '-0.001'], [-0.0004, '0.000'], [null, '']]) {
      assert.deepEqual(await call('POST', '/show', { decimal3 }), { status: 200, body: { shown } });
    }
  });
});

test('app and page expressions can use three decimal places alongside names matching the formatter', () => {
  const app = clean('screen Score\n  state decimal3: Number = 12\n  text "{decimal3 as decimal 3}"\n');
  assert.match(app.files.get('Score.tsx')!, /decimal3\(/);
  typecheck(new Map([['decimal3', app.files]]));
  const site = clean(`site "Scores"\n\n${api}\npage Home at "/"\n  text "{1234.5 as decimal 3}"\n`);
  writeServer(scratch + '/scores', sharedRuntime(scratch + '/formats'), site.server);
  typecheckServers(scratch, ['scores']);
});

test('unsupported decimal spellings show the supported precision', () => {
  for (const places of ['0', '1', '2.5', '4']) {
    one(`screen Main\n  text "{1 as decimal ${places}}" #!\n`, 'syntax', /as decimal 3/);
  }
  one('screen Main\n  text "{1 as decimal3}" #!\n', 'syntax', /written `as decimal 3`/);
  one('screen Main\n  text "{today as decimal 3}" #!\n', 'type-mismatch', /as decimal 3/);
});

test('grouping is explicit and keeps the digits in a quantity on apps, sites and servers', async () => {
  const show = `api POST /display
  allow anyone
  input grouped: Number?
  return {label: "{grouped as grouped}", plain: "{grouped}"}
`;
  await serving('grouped', show, async call => {
    for (const [grouped, label] of [[1500, '1,500'], [-1234567.89, '-1,234,567.89'], [0, '0'], [0.0000012, '0.0000012'], [null, '']]) {
      assert.deepEqual(await call('POST', '/display', { grouped }), {
        status: 200, body: { label, plain: String(grouped ?? '') },
      });
    }
  });
  const app = clean('screen Stock\n  state groupedNumber: Number = 1234\n  text "{groupedNumber as grouped}"\n');
  typecheck(new Map([['grouped', app.files]]));
  const site = clean(`site "Stock"\n\n${show}\npage Home at "/"\n  text "{1500 as grouped}"\n`);
  writeServer(scratch + '/groupedPage', sharedRuntime(scratch + '/grouping'), site.server);
  typecheckServers(scratch, ['grouped', 'groupedPage']);
  one('screen Main\n  text "{today as grouped}" #!\n', 'type-mismatch', /as grouped/);
});
