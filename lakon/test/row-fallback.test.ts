import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found, serving } from './behaviour-support.ts';

const program = `type Seat
  id: Id
  number: Number
  taken: Bool
table seats: Seat
api POST /start
  allow anyone
  add a: Seat = {number: 1, taken: false}
  add b: Seat = {number: 2, taken: false}
  return true
api POST /reserve
  allow anyone
  let front = first(s in seats where s.number == 1 and not s.taken)
  let rear = first(s in seats where s.number == 2 and not s.taken)
  let chosen = front ?? rear
  set chosen.taken = true when chosen != none
  return chosen.number ?? 0
`;

test('a fallback between real rows updates only the row that was chosen', async () => {
  clean(program);
  await serving('seatFallback', program, async call => {
    assert.equal((await call('POST', '/start', {})).status, 200);
    for (const number of [1, 2, 0]) assert.equal((await call('POST', '/reserve', {})).body, number);
  });
  assert.match(found(program.replace(' when chosen != none', '')).join(), /maybe-none/);
  assert.match(found(program.replaceAll('not s.taken)', 'not s.taken: {...s})')).join(), /bad-assign/);
});
