import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found, serving } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const start = `app "Readings"
  home Main
screen Main
  text "Ready"
`;

test('filtering a list on an absent parent works in a saved expression and on a screen', async () => {
  const source = start + `type Batch
  id: Id
  readings: [Number]
table batches: Batch
api GET /batches
  allow anyone
  return batches
api POST /readings
  allow anyone
  input batchesIn: [Batch]
  let batch = first(batchesIn)
  let positive = n in batch.readings where n > 0
  return positive
`;
  await serving('filter', source, async call => {
    assert.deepEqual((await call('POST','/readings',{batchesIn:[]})).body, []);
    assert.deepEqual((await call('POST','/readings',{batchesIn:[{id:'a',readings:[0,3]}]})).body, [3]);
  });
  const page = clean(source.replace('  text "Ready"', `  data all = GET /batches
  let batch = first(all)
  let positive = n in batch.readings where n > 0
  text count(positive)`));
  typecheck(new Map([['batchList', page.files]]));
});

test('setting a field in a loop keeps the check on an input with the same name', async () => {
  const source = start + `type Reading
  id: Id
  amount: Number?
table readings: Reading
api POST /update
  allow anyone
  input amount: Number?
  require amount != none else "Give an amount."
  add entry: Reading = {amount: 0}
  for r in readings
    set r.amount = amount
    require amount >= 0 else "Negative."
    set r.amount = floor(amount)
  require amount >= 0 else "Negative."
  return {rounded: floor(amount), saved: entry.amount}
`;
  await serving('checked', source, async call => {
    assert.equal((await call('POST','/update',{})).status,409);
    assert.deepEqual((await call('POST','/update',{amount:2.4})).body,{rounded:2,saved:2});
  });
  const unsafe = source.replace('  for r', '  require entry.amount != none else 404\n  for r')
    .replace('set r.amount = floor(amount)', 'set r.amount = none')
    .replace('saved: entry.amount', 'saved: entry.amount > 0');
  assert.match(found(unsafe).join('\n'), /maybe-none.*entry.amount/);
});

test('a hidden whole number can declare its rule before the initial value', () => {
  const app = start + `  form "Save" -> POST /save
    field revision: Number = 1 whole
    field title: Text "Title" required
api POST /save
  allow anyone
  input revision: Number whole
  input title: Text
  return title
`;
  assert.deepEqual(clean(app.replace('= 1 whole', 'whole = 1')).files, clean(app).files);
  assert.match(found(app.replace('= 1 whole', 'whole')).join('\n'), /label/);
});
