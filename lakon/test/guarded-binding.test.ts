import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scratch, found, serving } from './behaviour-support.ts';
import { typecheckServers } from './server-support.ts';

const app = `type Bin
  id: Id
  n: Number?
table bins: Bin
api POST /reset
  allow anyone
  input apply: Bool
  let bin = first(bins)
  let reset = bin != none and apply
  set bin.n = 0 when reset
  return bin.n
api POST /add
  allow anyone
  add b: Bin = {n: 8}
  return true
`;

test('a named API condition proves a local binding exists, never that a mutable field stays set', async () => {
  await serving('guarded', app, async call => {
    assert.equal((await call('POST', '/reset', {apply: true})).body, null);
    await call('POST', '/add', {});
    assert.equal((await call('POST', '/reset', {apply: false})).body, 8);
    assert.equal((await call('POST', '/reset', {apply: true})).body, 0);
  });
  typecheckServers(scratch, ['guarded']);
  assert.match(found(app.replace('and apply', 'or apply')).join('\n'), /bin.*none/);
  assert.match(found(app.replace('and apply', 'and bin.n != none').replace('set bin.n = 0 when reset', 'set bin.n = none when reset\n  require bin.n > 0 else "Empty" when reset')).join('\n'), /bin.n.*none/);
});

test('a loop can repeat a write without reading the counter', async () => {
  const source = `type Log
  id: Id
  line: Text
table logs: Log
api POST /repeat
  allow anyone
  for pass in range(1, 3)
    add row: Log = {line: "Again"}
  return count(logs)
`;
  await serving('repeat', source, async call => {
    assert.equal((await call('POST', '/repeat', {})).body, 3);
  });
  typecheckServers(scratch, ['repeat']);
});

test('a named test of immutable inputs and copied values survives edits to the original row', async () => {
  const source = `type Meter
  id: Id
  value: Number?
table meters: Meter
api POST /sample
  allow anyone
  input reading: Number?
  add m: Meter = {value: reading}
  let saved = {value: m.value}
  let ready = saved.value != none and reading != none
  set m.value = none
  let checks = [{a: saved.value, b: reading}]
  for pair in checks
    let complete = pair.a != none and pair.b != none
    require min(pair.a, pair.b) >= 0 else "Negative" when complete
  require saved.value >= reading else "Changed" when ready
  return max(saved.value, reading) if ready else 0
`;
  await serving('immutable', source, async call => {
    assert.equal((await call('POST', '/sample', {})).body, 0);
    assert.equal((await call('POST', '/sample', {reading: 7})).body, 7);
    assert.equal((await call('POST', '/sample', {reading: -1})).status, 409);
  });
  typecheckServers(scratch, ['immutable']);
  assert.match(found(source.replace('and pair.b', 'or pair.b')).join('\n'), /maybe-none/);
  const nested = source.replace('{value: m.value}', '{row: m}').replaceAll('saved.value', 'saved.row.value');
  assert.match(found(nested).join('\n'), /maybe-none/);
});

test('a conditional insert is present inside a loop under the same immutable decisions', async () => {
  const text = `type Batch
  id: Id
  open: Bool
type Parcel
  id: Id
  batch: Id
  position: Number
table batches: Batch
table parcels: Parcel
api POST /pack
  allow anyone
  input ready: Bool
  input quantity: Number
  let enough = quantity >= 2
  add batch: Batch = {open: true} when ready and enough
  for pos in range(1, quantity)
    add parcel: Parcel = {batch: batch.id, position: pos} when enough and ready
  return {batches: count(batches), parcels: count(parcels)}
`;
  await serving('repeated-decisions', text, async call => {
    for (const [ready, quantity, batches, parcels] of [[false, 3, 0, 0], [true, 1, 0, 0], [true, 3, 1, 3]]) {
      assert.deepEqual((await call('POST', '/pack', {ready, quantity})).body, {batches, parcels});
    }
  });
  typecheckServers(scratch, ['repeated-decisions']);
  for (const changed of [
    text.replace('when enough and ready', 'when enough'),
    text.replace('when enough and ready', 'when ready or enough'),
    text.replace('when ready and enough', 'when ready or enough'),
    text.replaceAll('ready and enough', 'ready and count(batches) > 0').replace('enough and ready', 'ready and count(batches) > 0'),
  ]) assert.match(found(changed).join(), /maybe-none/);
});

test('a named decision keeps a field present only if the API never writes that field', async () => {
  const text = `type Parcel
  id: Id
  weight: Number?
  charge: Number
table parcels: Parcel
api POST /quote
  allow anyone
  input weight: Number?
  add created: Parcel = {weight: weight, charge: 0}
  let parcel = first(p in parcels where p.id == created.id)
  let known = parcel.weight != none and parcel.weight > 0
  set created.charge = parcel.weight * 2 when known
  return created.charge
`;
  await serving('known-weight', text, async call => {
    assert.equal((await call('POST', '/quote', {})).body, 0);
    assert.equal((await call('POST', '/quote', {weight: 3})).body, 6);
  });
  typecheckServers(scratch, ['known-weight']);
  for (const write of [
    'set created.weight = none',
    'for other in parcels\n    set other.weight = none',
  ]) assert.match(found(text.replace('  set created.charge', '  ' + write + '\n  set created.charge')).join(), /maybe-none/);
});

test('an API can remove or edit the same row on mutually exclusive input decisions', async () => {
  const source = app + `type Change
  n: Number?
api POST /change
  allow anyone
  input changes: [Change]
  for change in changes
    let row = first(bins)
    remove row when row != none and change.n == none
    set row.n = change.n when row != none and change.n != none
  return count(bins)
api POST /choose
  allow anyone
  input action: discard | clear | keep
  let row = first(bins)
  remove row when action == discard and row != none
  set row.n = 0 when action == clear and row != none
  return count(bins)
`;
  await serving('alternatives', source, async call => {
    const count = async (path: string, body: object) => (await call('POST', path, body)).body;
    await call('POST', '/add', {});
    assert.equal(await count('/change', {changes: [{n: 7}]}), 1);
    assert.equal(await count('/reset', {apply: false}), 7);
    assert.equal(await count('/choose', {action: 'keep'}), 1);
    assert.equal(await count('/reset', {apply: false}), 7);
    assert.equal(await count('/choose', {action: 'clear'}), 1);
    assert.equal(await count('/reset', {apply: false}), 0);
    assert.equal(await count('/choose', {action: 'discard'}), 0);
    await call('POST', '/add', {});
    assert.equal(await count('/change', {changes: [{n: 0}, {n: null}]}), 0);
  });
  typecheckServers(scratch, ['alternatives']);
  for (const unsafe of [
    source.replace('action == clear', 'action == discard'),
    source.replace('action == clear', 'action != clear'),
    source.replace('action == discard', '(action == discard or action == clear)'),
    source.replace('remove row when action', 'remove row when row != none\n  remove row when action'),
    source.replace('change.n != none', 'change.n == none'),
    source.replaceAll('change.n', 'row.n').replace('    set row.n', '    for other in bins\n      set other.n = 1\n    set row.n'),
  ]) assert.match(found(unsafe).join('\n'), /removed above/);
});

test('fixed text decisions can separate removal and edit, including a literal named none', async () => {
  const source = app + `api POST /choose
  allow anyone
  input operation: Text?
  let row = first(bins)
  remove row when row != none and operation == "discard"
  set row.n = 0 when row != none and operation == "none"
  return count(bins)
`;
  await serving('text-decisions', source, async call => {
    await call('POST', '/add', {});
    const choose = (operation?: string) => call('POST', '/choose', {operation});
    assert.equal((await choose()).body, 1);
    assert.equal((await choose('none')).body, 1);
    assert.equal((await call('POST', '/reset', {apply:false})).body, 0);
    assert.equal((await choose('discard')).body, 0);
  });
  for (const unsafe of [
    source.replace('"discard"', '"none"'),
    source.replace('== "discard"', '!= "discard"'),
    source.replace('== "discard"', '== "{operation}"'),
    source.replace('== "discard"', '!= none'),
  ]) assert.match(found(unsafe).join('\n'), /removed above/);
});
