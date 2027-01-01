import assert from 'node:assert/strict';
import { test } from 'node:test';
import { found, serving } from './behaviour-support.ts';

const source = `type Seat
  id: Id
  slot: early | late | waiting
table seats: Seat
api POST /plan
  allow anyone
  input time: early | late?
  input open: Bool
  let choice = time if time != none else late if open else waiting
  add seat: Seat = {slot: time ?? waiting}
  return {choice: choice, saved: seat.slot}
`;

test('a schedule may fall back to another choice declared alongside the original ones', async () => {
  await serving('schedule-choice', source, async call => {
    assert.deepEqual((await call('POST', '/plan', { open: false })).body, { choice: 'waiting', saved: 'waiting' });
    assert.deepEqual((await call('POST', '/plan', { open: true })).body, { choice: 'late', saved: 'waiting' });
    assert.deepEqual((await call('POST', '/plan', { time: 'early', open: false })).body, { choice: 'early', saved: 'early' });
  });
  assert.match(found(source.replace('else waiting', 'else missing')).join(), /bad-choice|unknown-name/);
  assert.match(found(source.replace('early | late | waiting', 'early | late\n  other: waiting | unknown')).join(), /bad-choice|bad-assign/);
});
