import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { config } from '../example/orders.ts';
import { issueToken, verifyToken } from '../index.ts';
import { SECRET, start } from './helpers.ts';

describe('tokens', () => {
  const now = 1_000_000_000_000;
  const token = issueToken({ id: 'u', role: 'staff' }, { secret: SECRET, expiresIn: 60, now });
  const [version, payload, signature] = token.split('.') as [string, string, string];

  it('round trips until it expires', () => {
    assert.deepEqual(verifyToken(token, SECRET, now + 59_000), { id: 'u', role: 'staff' });
    assert.equal(verifyToken(token, SECRET, now + 60_000), null);
  });

  it('refuses tampering', () => {
    const forged = Buffer.from(JSON.stringify({ sub: 'u', role: 'admin', exp: 9e9 })).toString('base64url');
    const none = Buffer.from('{}').toString('base64url');
    const otherKey = createHmac('sha256', 'x'.repeat(40)).update(`v1.${forged}`).digest('base64url');
    for (const bad of [
      `${version}.${forged}.${signature}`, `v1.${forged}.${otherKey}`, `v1.${payload}.`, `v1.${payload}`, `v2.${payload}.${signature}`,
      `v1.${payload}.${signature}x`, `v1.${payload}.${'é'.repeat(43)}`, `${token}.extra`, `v1.${none}.${signature}`, '', '..',
    ]) assert.equal(verifyToken(bad, SECRET, now), null, bad);
    assert.equal(verifyToken(token, 'y'.repeat(32), now), null);
  });

  it('over HTTP: wrong, expired and malformed tokens are 401', async () => {
    const h = await start(config);
    const headers = { 'x-user': 'u', 'x-role': 'staff' };
    assert.equal((await h.call('GET', '/orders', { role: null, headers })).status, 401);
    const get = async (authorization: string) => (await h.call('GET', '/orders', { role: null, headers: { authorization } })).status;
    const good = issueToken({ id: 'u', role: 'staff' }, { secret: SECRET, expiresIn: 60, now: h.clock.now });
    assert.equal(await get(`Bearer ${good}`), 200);
    assert.equal(await get(`Basic ${good}`), 401);
    assert.equal(await get(`Bearer ${good}a`), 401);
    assert.equal(await get(`Bearer ${'a.'.repeat(3000)}`), 401);
    h.clock.now += 61_000;
    assert.equal(await get(`Bearer ${good}`), 401);
    await h.close();
  });
});
