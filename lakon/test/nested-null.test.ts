import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { clean, scratch, serving } from './behaviour-support.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';

const program = `type Line
  number: Number
  note: Text?

type Sheet
  id: Id
  lines: [Line]

table sheets: Sheet

flow prepare(note: Text?)
  let lines = n in range(1, 2): {number: n, note: note if n == 1 else none}
  let copied = l in lines: {number: l.number, note: l.note}
  add saved: Sheet = {lines: copied}

api POST /prepare
  allow anyone
  input note: Text?
  run prepare(note)

api GET /sheets
  allow anyone
  return sheets

# An optional choice in a list is still allowed to be absent.
flow choices(value: yes | no?)
  let copied = value
  let items = [copied, none]
  let lines = item in items: {number: 1, note: item as word}
  add saved: Sheet = {lines: lines}
`;

test('a flow can store a computed list of records with missing fields', async () => {
  const name = 'nested';
  writeServer(join(scratch, name), sharedRuntime(join(scratch, 'types')), clean(program).server);
  typecheckServers(scratch, [name]);
  await serving('values', program, async (call, tick) => {
    await call('POST', '/prepare', { note: 'Ready' });
    await tick(1);
    const { body } = await call('GET', '/sheets');
    assert.deepEqual(body[0].lines, [{ number: 1, note: 'Ready' }, { number: 2, note: null }]);
  });
});
