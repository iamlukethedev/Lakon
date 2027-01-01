import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clean, serving } from './behaviour-support.ts';

const program = `type Batch
  id: Id
  sizes: [Number] min 1 max 3

table batches: Batch

api GET /batches
  allow anyone
  return batches

api POST /choose
  allow anyone
  input action: create | inspect
  input sizes: [Number] = []
  add marker: Batch = {sizes: [9]}
  add batch: Batch = {sizes: sizes} when action == create
  return true
`;

test('a default empty list can skip the guarded add, but cannot be stored by it', async () => {
  await serving('conditional_list', program, async call => {
    const refused = await call('POST', '/choose', { action: 'create' });
    assert.equal(refused.status, 400);
    assert.deepEqual(refused.body.fields, { sizes: 'Use at least 1 items' });
    assert.equal((await call('POST', '/choose', { action: 'inspect', sizes: [1, 2, 3, 4] })).status, 400);
    assert.deepEqual((await call('GET', '/batches')).body, []);
    assert.equal((await call('POST', '/choose', { action: 'inspect' })).status, 200);
    assert.equal((await call('POST', '/choose', { action: 'create', sizes: [4] })).status, 200);
    assert.equal((await call('GET', '/batches')).body.length, 3);
  });
});

test('a stored minimum still applies to an alias, only when the add runs', async () => {
  const source = program.replace('  add batch: Batch = {sizes: sizes} when action == create',
    `  let earlier = first(b in batches where action == inspect)
  let chosen = earlier.sizes if earlier != none else sizes
  add batch: Batch = {sizes: chosen} when earlier == none`);
  await serving('selected_list', source, async call => {
    assert.equal((await call('POST', '/choose', { action: 'create' })).status, 400);
    assert.equal((await call('POST', '/choose', { action: 'inspect' })).status, 200);
  });
});

test('an explicit minimum or a second unconditional use still rejects empty lists', async () => {
  for (const [name, source] of [
    ['explicit', program.replace('sizes: [Number] = []', 'sizes: [Number] min 1 = []')],
    ['unconditional', program.replace('sizes: [9]', 'sizes: sizes')],
  ] as const) {
    await serving(name, source, async call => {
      assert.equal((await call('POST', '/choose', { action: 'inspect' })).status, 400);
      assert.deepEqual((await call('GET', '/batches')).body, []);
    });
  }
});

test('the same rule works for guarded assignments and names reserved by JavaScript', async () => {
  const source = program.replace('min 1', 'min 2').replace('[9]', '[9, 8]')
    .replace('input sizes:', 'input class:')
    .replace('add batch: Batch = {sizes: sizes}', 'set marker.sizes = class');
  await serving('list_assignment', source, async call => {
    assert.equal((await call('POST', '/choose', { action: 'inspect' })).status, 200);
    const reply = await call('POST', '/choose', { action: 'create', class: [1] });
    assert.equal(reply.status, 400);
    assert.deepEqual(reply.body.fields, { class: 'Use at least 2 items' });
    assert.equal((await call('POST', '/choose', { action: 'create', class: [1, 2] })).status, 200);
    assert.deepEqual((await call('GET', '/batches')).body.map((row: { sizes: number[] }) => row.sizes), [[9, 8], [1, 2]]);
  });
});

test('validation and writing share one evaluation of the guard', () => {
  const source = program.replace('when action == create', 'when action == create or count(batches) > 1');
  const code = clean(source).server.get('apis.ts')!;
  assert.equal(code.match(/ctx\.inputs\.action/g)?.length, 1, code);
});
