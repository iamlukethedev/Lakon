import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clean, serving } from './behaviour-support.ts';

const program = `type Bin
  id: Id
  name: Text
  quantity: Number whole min 0 max 12

type Edit
  binId: Id
  amount: Number

table bins: Bin

api GET /bins
  allow anyone
  return bins

api POST /stock
  allow anyone
  input edits: [Edit]
  for edit in edits
    load bin: Bin = edit.binId
    set bin.quantity = edit.amount
  return true

api POST /estimate
  allow anyone
  input edits: [Edit]
  return sum(edit in edits: edit.amount)

screen Main
  data items = GET /bins
  form "Save" -> POST /stock {edits: changes}
    rows changes from b in items: b.name
      field binId: Id = b.id
      field amount: Number "Amount" else "Use a whole count from 0 to 12." = b.quantity
  form "Estimate" -> POST /estimate
    rows edits "Estimate"
      field binId: Id "Bin"
      field amount: Number "Amount"
`;

test('row fields use their own words for bounds inherited from storage, only on the request that stores them', () => {
  const screen = clean(program).files.get('Main.tsx')!;
  for (const rule of ['isWhole()', 'minNumber(0)', 'maxNumber(12)']) {
    const check = `sayInstead('Use a whole count from 0 to 12.', ${rule})`;
    // One check beside each cell and one when submitting the whole form.
    assert.equal(screen.split(check).length - 1, 2, check);
  }
  assert.match(screen, /amount: \[rules\.required\(\), isNumber\(\)\]/);
});

test('a stricter row rule and its message survive alongside a stricter input bound', () => {
  const source = program.replace('amount: Number\n', 'amount: Number max 10\n')
    .replace('= b.quantity', '= b.quantity min 2 else "At least two."');
  const screen = clean(source).files.get('Main.tsx')!;
  assert.match(screen, /sayInstead\('At least two\.', minNumber\(2\)\)/);
  assert.match(screen, /sayInstead\('Use a whole count from 0 to 12\.', maxNumber\(10\)\)/);
  assert.doesNotMatch(screen, /minNumber\(0\)|maxNumber\(12\)/);
});

test('the server independently enforces the stored bounds on list items', async () => {
  await serving('stock_edits', program, async call => {
    for (const amount of [-1, 0.5, 13]) {
      const body = { edits: [{ binId: 'a', amount }] };
      const reply = await call('POST', '/stock', body);
      assert.equal(reply.status, 400);
      assert.deepEqual(Object.keys(reply.body.fields), ['edits.0.amount']);
      assert.equal((await call('POST', '/estimate', body)).status, 200);
    }
  });
});
