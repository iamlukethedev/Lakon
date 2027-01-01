import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { clean, scratch, serving } from './behaviour-support.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const example = (name: string) => readFileSync(new URL(`../examples/everyday/${name}.lakon`, import.meta.url), 'utf8');
const alice = 'member/a';
const bob = 'member/b';

test('diary accepts adjoining sessions, hides owners and serializes competing bookings', async () => {
  await serving('studio', example('studio'), async (call, pass) => {
    const slot = { day: '2026-05-02', start: 540, finish: 600 };
    const book = (user: string, change = {}) => call('POST', '/book', { ...slot, ...change }, user);
    assert.equal((await call('GET', '/diary')).status, 401);
    assert.equal((await book(alice, { finish: 540 })).status, 409);
    assert.equal((await book(alice, { start: 470 })).status, 400);
    // Set the server to 11:30 local time regardless of the test machine's zone.
    await pass(new Date(2026, 4, 1, 11, 30).getTime() - Date.parse('2026-05-01T01:00:00Z'));
    assert.equal((await book(alice, { day: '2026-05-01' })).status, 409);
    const results = await Promise.all([book(alice), book(bob)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    const [owner, other] = results[0]!.status === 200 ? [alice, bob] : [bob, alice];
    const id = results.find(r => r.status === 200)!.body.id;
    assert.deepEqual((await call('GET', '/diary', undefined, other)).body, [{ ...slot, id, mine: false }]);
    assert.equal((await book(other, { start: 570, finish: 630 })).status, 409);
    assert.equal((await book(other, { start: 600, finish: 660 })).status, 200);
    assert.equal((await call('DELETE', '/diary/' + id, undefined, other)).status, 403);
    assert.equal((await call('DELETE', '/diary/' + id, undefined, owner)).status, 200);
    assert.equal((await book(other)).status, 200);
    await pass(2 * 86400000);
    assert.deepEqual((await call('GET', '/diary', undefined, other)).body, []);
    assert.equal((await book(other)).status, 409);
  });
});

test('ledger keeps cents exact and isolates expenses by owner', async () => {
  await serving('expenses', example('expenses'), async call => {
    const add = (amount: number) => call('POST', '/expenses', { label: 'Parking', day: '2026-04-30', amount }, alice);
    const ledger = async (user: string) => (await call('GET', '/ledger', undefined, user)).body;
    assert.equal((await add(0.001)).status, 400);
    const id = (await add(0.1)).body.id;
    assert.equal((await add(0.2)).status, 200);
    assert.deepEqual(await ledger(bob), { total: 0, entries: [] });
    assert.equal((await call('DELETE', '/expenses/' + id, undefined, bob)).status, 404);
    assert.equal((await ledger(alice)).total, 0.3);
    assert.equal((await call('DELETE', '/expenses/' + id, undefined, alice)).status, 200);
    assert.equal((await ledger(alice)).total, 0.2);
  });
});

test('pantry checks keeper permissions and lets only one person take the last unit', async () => {
  await serving('pantry', example('pantry'), async call => {
    const add = (name: string, role: string) => call('POST', '/supplies', { name }, role);
    assert.equal((await add('Rice', alice)).status, 403);
    const item = (await add('Rice', 'keeper')).body;
    assert.equal((await add(' rice ', 'keeper')).status, 409);
    const change = (action: string, role: string) => call('POST', '/supplies/' + item.id + '/' + action, {}, role);
    assert.equal((await change('restock', alice)).status, 403);
    assert.equal((await change('restock', 'keeper')).body.units, 1);
    const results = await Promise.all([change('take', alice), change('take', bob)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    assert.deepEqual((await call('GET', '/supplies', undefined, bob)).body, [item]);
  });
});

test('everyday app screens and servers typecheck', () => {
  const names = ['studio', 'expenses', 'pantry'];
  const root = join(scratch, 'generated');
  const shared = sharedRuntime(root);
  typecheck(new Map(names.map(name => {
    const { files, server } = clean(example(name));
    writeServer(join(root, name), shared, server);
    return [name, files];
  })));
  typecheckServers(root, names);
});
