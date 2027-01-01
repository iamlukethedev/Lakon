import assert from 'node:assert/strict';
import { test } from 'node:test';
import { found, serving, scratch } from './behaviour-support.ts';
import { typecheckServers } from './server-support.ts';

const source = `type Ticket
  id: Id
  serial: Number
  estimate: Number?
table tickets: Ticket
api POST /new
  allow anyone
  add ticket: Ticket = {serial: 4, estimate: none}
  return ticket.id
api POST /next/{id}
  allow anyone
  load selected: Ticket = id
  let next = max(t in tickets: t.serial) + 1
  add extra: Ticket = {serial: next, estimate: none}
  return extra.serial
`;

test('a successful load proves the table contains a row for an unfiltered maximum', async () => {
  await serving('ticket', source, async call => {
    const id = (await call('POST', '/new', {})).body;
    assert.equal((await call('POST', '/next/' + id, {})).body, 5);
    assert.equal((await call('POST', '/next/' + id, {})).body, 6);
  });
  typecheckServers(scratch, ['ticket']);
});

test('a table may still yield no values after removal, skipped load, filtering or optional projection', () => {
  for (const variant of [
    source.replace('  let next', '  remove selected\n  let next'),
    source.replace(' = id', ' = id when false'),
    source.replace('tickets: t.serial', 'tickets where t.serial > 50: t.serial'),
    source.replace('t.serial)', 't.estimate)'),
    source.replace('  load selected: Ticket = id\n', ''),
  ]) assert.match(found(variant).join(), /maybe-none/);
});

test('a checked first match proves the whole table has a row until a possible removal', async () => {
  const lookup = source.replace('load selected: Ticket = id', `let selected = first(t in tickets where t.id == id)
  require selected != none else 404`);
  await serving('match', lookup, async call => {
    const id = (await call('POST', '/new', {})).body;
    assert.equal((await call('POST', '/next/' + id, {})).body, 5);
  });
  for (const variant of [
    lookup.replace('let selected = first(t in tickets', 'let saved = t in tickets\n  load other: Ticket = id\n  remove other\n  let selected = first(t in saved'),
    lookup.replace('  require selected != none else 404\n', ''),
    lookup.replace('  require selected', '  load other: Ticket = id\n  remove other\n  require selected'),
    lookup.replace('  let next', '  remove selected\n  let next'),
    lookup.replace('tickets: t.serial', 'tickets where t.serial > 100: t.serial'),
  ]) assert.match(found(variant).join(), /maybe-none/);
});
