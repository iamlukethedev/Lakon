import assert from 'node:assert/strict';
import { test } from 'node:test';
import { avg, sum } from '../../app/src/lakon/pure.ts';
import { clean, scratch, serving } from './behaviour-support.ts';
import { typecheckServers } from './server-support.ts';
import { typecheck } from './support.ts';

const source = `api POST /measure
  allow anyone
  input part: Number?
  input extra: Number
  return {fits: 0.1 + 0.2 + extra <= 0.3, total: part + 0.2, left: 0.3 - part, delta: 0.3 - extra}

screen Measure
  state part: Number? = none
  text part + 0.2
  text 0.3 - part
  text "Full" when 0.1 + 0.2 == 0.3
`;

test('adding and subtracting decimal measurements respects exact capacity and missing data', async () => {
  await serving('decimal-addition', source, async call => {
    assert.deepEqual((await call('POST', '/measure', { part: 0.1, extra: 0 })).body,
      { fits: true, total: 0.3, left: 0.2, delta: 0.3 });
    assert.deepEqual((await call('POST', '/measure', { extra: 0.00001 })).body,
      { fits: false, total: null, left: null, delta: 0.29999 });
  });
  typecheckServers(scratch, ['decimal-addition']);
  typecheck(new Map([['decimal_addition', clean(source).files]]));
});

test('sums and averages keep decimal measurements without rounding away small differences', () => {
  assert.equal(sum([0.04, 0.81, 0.93, 0.22], n => n), 2);
  assert.equal(avg([0.1, null, 0.2], n => n), 0.15);
  assert.equal(sum([0.3, -0.2], n => n), 0.1);
  assert.equal(sum([1, Number.EPSILON], n => n), 1 + Number.EPSILON);
  assert.equal(sum([1e-20, 1e-20], n => n), 2e-20);
});
