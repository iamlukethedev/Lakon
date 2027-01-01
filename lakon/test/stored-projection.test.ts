import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scratch, serving } from './behaviour-support.ts';
import { typecheckServers } from './server-support.ts';

const source = `type Reading
  amount: Number?
  label: Text?

type Sample
  ...Reading
  id: Id
  extra: Text

type Group
  readings: [Reading]

type Snapshot
  id: Id
  groups: [Group]
  readings: [Reading]

table samples: Sample
table snapshots: Snapshot

api POST /snapshot
  allow anyone
  add a: Sample = {extra: "private"}
  add b: Sample = {amount: 0, label: "zero", extra: "private"}
  let grouped = g in [1]: {readings: s in samples: s as Reading}
  let all = samples as Reading
  add saved: Snapshot = {groups: grouped, readings: all}
  return {groups: saved.groups, readings: saved.readings}

type Warm
  id: Id
  color: red | orange
type Cool
  id: Id
  color: blue | green
type Swatch
  color: red | orange | blue | green?
table warm: Warm
table cool: Cool
api GET /swatches
  allow anyone
  let a = warm as Swatch
  let b = cool as Swatch
  return flat([a, b])
`;

test('stored projections keep nulls in nested lists and omit unselected fields', async () => {
  await serving('project', source, async call => {
    const readings = [{ amount: null, label: null }, { amount: 0, label: 'zero' }];
    assert.deepEqual(await call('POST', '/snapshot', {}), {
      status: 200,
      body: { groups: [{ readings }], readings },
    });
  });
  typecheckServers(scratch, ['project']);
});

test('a named group keeps optional values when storing and replacing nested readings', async () => {
  const program = source + `
api POST /group
  allow anyone
  add sample: Sample = {amount: 0, extra: "hidden"}
  let group = {readings: s in samples: {amount: s.amount, label: s.label} as Reading} as Group
  add saved: Snapshot = {groups: [group], readings: []}
  set saved.readings = group.readings
  return {groups: saved.groups, readings: saved.readings}
`;
  await serving('nested', program, async call => {
    const readings = [{ amount: 0, label: null }];
    assert.deepEqual(await call('POST', '/group', {}), {
      status: 200,
      body: { groups: [{ readings }], readings },
    });
  });
  typecheckServers(scratch, ['nested']);
});
