import assert from 'node:assert/strict';
import { test } from 'node:test';
import { found, serving, scratch } from './behaviour-support.ts';
import { typecheckServers } from './server-support.ts';

const program = `type Slot
  start: Number
  finish: Number

api GET /plan
  allow anyone
  collect chosen: [Slot]
  collect waiting: [Number]
  let before = chosen
  for n in [4, 2, 1, 3] sort n
    let busy = any(s in chosen where n < s.finish)
    append chosen = {start: n, finish: n + 2} when not busy
    append waiting = n when busy
  return {chosen: chosen, waiting: waiting, before: before}
`;

test('an ordered request builds its own list without changing prior snapshots', async () => {
  await serving('collect', program, async call => {
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await call('GET', '/plan'), {
        status: 200,
        body: { chosen: [{ start: 1, finish: 3 }, { start: 3, finish: 5 }], waiting: [2, 4], before: [] },
      });
    }
  });
  typecheckServers(scratch, ['collect']);
});

test('only a local collection can grow and every entry must match its declared type', () => {
  for (const [old, replacement, reason] of [
    ['append waiting', 'append before', 'bad-assign'],
    ['append waiting', 'append missing', 'bad-assign'],
    ['waiting = n when', 'waiting = "late" when', 'bad-assign'],
    ['finish: n + 2', 'finish: none', 'bad-assign'],
    ['finish: n + 2', 'finish: n, extra: n', 'bad-assign'],
    ['collect waiting: [Number]', 'collect waiting: Number', 'bad-assign'],
    ['collect waiting: [Number]', 'collect waiting: [Number] when true', 'not-allowed'],
  ] as const) assert.ok(found(program.replace(old, replacement)).some(message => message.includes(reason)), replacement);
  assert.match(found('flow runDaily every 1d\n  collect values: [Number]\n  append values = 1\n').join('\n'), /not-allowed/);
  assert.match(found('api GET /photos\n  allow anyone\n  collect images: [Photo]\n  return images\n').join('\n'), /bad-photo/);
});

test('the rulebook schedule reads stored slots in order and starts over on every request', async () => {
  const source = `type Slot
  id: Id
  start: Number
  end: Number
table slots: Slot
api POST /seed
  allow anyone
  add last: Slot = {start: 3, end: 6}
  add overlap: Slot = {start: 2, end: 4}
  add early: Slot = {start: 1, end: 3}
api GET /plan
  allow anyone
  collect chosen: [Slot]
  for s in slots sort s.start
    append chosen = s when not any(p in chosen where p.end > s.start)
  return s in chosen: s.start
`;
  await serving('stored', source, async call => {
    assert.deepEqual((await call('GET', '/plan')).body, []);
    await call('POST', '/seed', {});
    for (let i = 0; i < 2; i++) assert.deepEqual((await call('GET', '/plan')).body, [1, 3]);
  });
  typecheckServers(scratch, ['stored']);
});

test('an appended row keeps the values it held before later writes in the same request', async () => {
  const source = `type Parcel
  id: Id
  note: Text
table parcels: Parcel
api POST /update
  allow anyone
  collect structuredClone: [Parcel]
  add parcel: Parcel = {note: "first"}
  append structuredClone = parcel
  let before = structuredClone
  set parcel.note = "second"
  append structuredClone = parcel
  return {old: p in before: p.note, both: p in structuredClone: p.note}
`;
  await serving('copies', source, async call => {
    assert.deepEqual((await call('POST', '/update', {})).body, { old: ['first'], both: ['first', 'second'] });
  });
  typecheckServers(scratch, ['copies']);
});
