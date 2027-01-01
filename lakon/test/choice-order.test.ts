import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clean, found, scratch, serving } from './behaviour-support.ts';
import { typecheckServers } from './server-support.ts';
import { typecheck } from './support.ts';

const source = `api POST /order
  allow anyone
  input stage: waiting | moving | done
  input target: waiting | moving | done
  return {earlier: stage < target, ready: stage >= target, final: stage >= done, started: waiting < stage, same: stage == target}

screen Main
  state stage: waiting | moving | done = waiting
  text "Early" when stage <= moving
  text "Late" when stage > moving
`;

test('ordered choices follow declaration order, including a bare choice on either side', async () => {
  await serving('choice-order', source, async call => {
    const stages = ['waiting', 'moving', 'done'];
    for (const [i, stage] of stages.entries()) {
      for (const [j, target] of stages.entries()) {
        assert.deepEqual(await call('POST', '/order', { stage, target }), {
          status: 200, body: { earlier: i < j, ready: i >= j, final: i === 2, started: i > 0, same: i === j },
        });
      }
    }
  });
  typecheckServers(scratch, ['choice-order']);
  typecheck(new Map([['choice_order', clean(source).files]]));
});

test('an ordering needs the same choices in the same order and both values present', () => {
  for (const order of ['moving | waiting | done', 'waiting | moving', 'waiting | moving | cancelled']) {
    assert.match(found(source.replace('input target: waiting | moving | done', 'input target: ' + order)).join(), /type-mismatch/);
  }
  assert.match(found(source.replace('input target: waiting | moving | done', 'input target: waiting | moving | done?')).join(), /maybe-none/);
});
