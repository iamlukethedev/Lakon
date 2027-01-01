import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clean, found, scratch, serving } from './behaviour-support.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';

const app = `type Entry
  id: Id
  amount: Number
table entries: Entry
api POST /save
  allow anyone
  input create: Bool
  add entry: Entry = {amount: 2} when create
  for entry in entries
    set entry.amount = entry.amount + 1
  return sum(e in entries: e.amount)
`;

test('a loop item does not read an earlier addition of the same name', async () => {
  const kept = app.replace('return sum(e in entries: e.amount)', 'return entry');
  const shared = sharedRuntime(scratch);
  writeServer(scratch + '/inside', shared, clean(app).server);
  writeServer(scratch + '/outside', shared, clean(kept).server);
  typecheckServers(scratch, ['inside', 'outside']);
  await serving('loops', app, async call => {
    assert.equal((await call('POST', '/save', { create: true })).body, 3);
    assert.equal((await call('POST', '/save', { create: false })).body, 4);
  });
});

const pending = `type Entry
  id: Id
  amount: Number
  pending: Number?
table entries: Entry
api POST /apply
  allow anyone
  add a: Entry = {amount: 3, pending: 7}
  add b: Entry = {amount: 1, pending: none}
  add c: Entry = {amount: 4, pending: 9}
  for entry in entries where entry.pending != none
    set entry.amount = entry.pending
    set entry.pending = none
  return sum(e in entries: e.amount)
`;

test('each distinct filtered table row can use its value before clearing it', async () => {
  writeServer(scratch + '/pending', sharedRuntime(scratch), clean(pending).server);
  typecheckServers(scratch, ['pending']);
  await serving('apply', pending, async call => {
    assert.equal((await call('POST', '/apply')).body, 17);
  });
});

test('a cleared field is unsafe later in the same turn or through an alias', () => {
  const use = '    set entry.amount = entry.pending';
  for (const change of ['    set entry.pending = none', '    set c.pending = none']) {
    assert.match(found(pending.replace(use, change + '\n' + use)).join(), /maybe-none/);
  }
});

test('a load from a different table cannot clear the filtered row’s field', async () => {
  const transfer = `type Bucket
  id: Id
  pending: Id?
table buckets: Bucket
type Entry
  id: Id
  bucket: Id
  pending: Id?
table entries: Entry
api POST /apply
  allow anyone
  add target: Bucket = {pending: none}
  add a: Entry = {bucket: target.id, pending: target.id}
  add b: Entry = {bucket: target.id, pending: none}
  for entry in entries where entry.pending != none sort entry.id
    load bucket: Bucket = entry.bucket
    load source: Bucket = entry.pending
    set bucket.pending = source.id
  return first(buckets).pending == target.id
`;
  writeServer(scratch + '/transfer', sharedRuntime(scratch), clean(transfer).server);
  typecheckServers(scratch, ['transfer']);
  await serving('applyTransfer', transfer, async call => {
    assert.equal((await call('POST', '/apply')).body, true);
  });
  const alias = transfer.replace('bucket: Bucket = entry.bucket', 'bucket: Entry = entry.bucket');
  assert.match(found(alias.replace('set bucket.pending = source.id', 'set bucket.pending = none')).join(), /maybe-none/);
});

const wrapped = pending.slice(0, pending.indexOf('  for entry')) + `  let kept = e in entries where e.pending != none: {row: e, old: e.amount}
  for k in kept
    set b.amount = k.row.pending
  return b.amount
`;

test('a projected row keeps the presence check on its own field', async () => {
  writeServer(scratch + '/wrapped', sharedRuntime(scratch), clean(wrapped).server);
  typecheckServers(scratch, ['wrapped']);
  await serving('kept', wrapped, async call => {
    assert.equal((await call('POST', '/apply')).body, 9);
  });
});

test('an identical shape, another row or a later write cannot borrow a presence check', () => {
  for (const source of [
    wrapped.replace('where e.pending != none', ''),
    wrapped.replace('row: e', 'row: b'),
    wrapped.replace('  for k', '  set a.pending = none\n  for k'),
    wrapped.replace('  for k', '  let all = e in entries: {row: e, old: e.amount}\n  for k').replace('k in kept', 'k in all'),
  ]) assert.match(found(source).join(), /maybe-none/);
});

const checked = `type Slot
  id: Id
  minutes: Number?
table slots: Slot
type Copy
  id: Id
  minutes: Number
table copies: Copy
api POST /publish
  allow anyone
  input duration: Number?
  add original: Slot = {minutes: duration}
  require not any(s in slots where s.minutes == none) else "Missing time."
  remove previous in copies
  for slot in slots
    add copy: Copy = {minutes: slot.minutes}
  return sum(c in copies: c.minutes)
`;

test('a whole-table check makes the checked field usable for each row', async () => {
  writeServer(scratch + '/verified', sharedRuntime(scratch), clean(checked).server);
  typecheckServers(scratch, ['verified']);
  await serving('verifiedRows', checked, async call => {
    assert.equal((await call('POST', '/publish', { duration: 0 })).body, 0);
    assert.equal((await call('POST', '/publish', { duration: null })).status, 409);
    assert.equal((await call('POST', '/publish', { duration: 12 })).body, 12);
  });
});

test('a partial or outdated whole-table check cannot justify a required field', () => {
  const before = (step: string) => checked.replace('  for slot', step + '\n  for slot');
  for (const bad of [
    checked.replace(' == none)', ' == none and false)'),
    checked.replace(' == none)', ' == none limit 0)'),
    checked.replace('not any', 'any'),
    checked.replace('"Missing time."', '"Missing time." when false'),
    checked.replace('s.minutes == none', 's.minutes != none'),
    before('  set original.minutes = none'),
    before('  add later: Slot = {minutes: none} when duration == none'),
    before('  for old in slots\n    set old.minutes = none'),
    before('  for old in slots\n    add later: Slot = {minutes: none}'),
    checked.replace('    add copy', '    set original.minutes = none\n    add copy'),
    checked.replace('    add copy', '    set slot.minutes = none\n    add copy'),
    checked.replace('table slots: Slot', 'table slots: Slot\ntype Other\n  id: Id\n  minutes: Number?\ntable others: Other').replace('for slot in slots', 'for slot in others'),
  ]) assert.match(found(bad).join(), /maybe-none/, bad);
});
