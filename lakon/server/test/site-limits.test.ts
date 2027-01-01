// What anyone may write without signing in is limited, by address and in total.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { route, t, type Config } from '../index.ts';
import { start, type Harness } from './helpers.ts';

const routes = [
  route('POST', '/like', { allow: 'anyone' }, () => true),
  route('DELETE', '/like', { allow: 'anyone' }, () => true),
  route('GET', '/like', { allow: 'anyone' }, () => true),
  route('POST', '/note', { allow: 'anyone', input: { text: t.text() } }, () => true),
  route('POST', '/mine', { allow: 'signedIn' }, () => true),
];

async function limited(work: (h: Harness, like: (headers?: Record<string, string>) => Promise<number>) => Promise<void>, config: Partial<Config> = {}) {
  const h = await start({ routes, ...config });
  const like = async (headers: Record<string, string> = {}) => (await h.call('POST', '/like', { role: null, headers })).status;
  try {
    await work(h, like);
  } finally {
    await h.close();
  }
}

const times = async (n: number, work: () => Promise<number>) => {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(await work());
  return out;
};

describe('open writes', () => {
  it('allows 60 at once from one address, then says when to come back', () =>
    limited(async (h, like) => {
      assert.deepEqual(new Set(await times(60, like)), new Set([200]));
      const refused = await h.call('POST', '/like', { role: null });
      assert.equal(refused.status, 429);
      assert.equal(refused.headers.get('retry-after'), '1');
      assert.match(refused.body.error, /Too many/);
      assert.equal((await h.call('DELETE', '/like', { role: null })).status, 429);
      // Reads, sign-ins' own calls and signed-in people are not held back.
      assert.equal((await h.call('GET', '/like', { role: null })).status, 200);
      assert.equal((await h.call('POST', '/like')).status, 200);
      assert.equal((await h.call('POST', '/mine')).status, 200);
      h.clock.now += 1000;
      assert.deepEqual(await times(2, like), [200, 429]);
      h.clock.now += 3_600_000;
      assert.deepEqual(new Set(await times(60, like)), new Set([200]));
    }));

  it('stops at 600 in an hour from one address', () =>
    limited(async (h, like) => {
      let passed = 0;
      for (let minute = 0; minute < 12; minute++) {
        passed += (await times(60, like)).filter((s) => s === 200).length;
        h.clock.now += 60_000;
      }
      // 600 to begin with, and what came back over the 12 minutes.
      assert.ok(passed >= 600 && passed <= 720, String(passed));
      assert.equal((await times(30, like)).at(-1), 429);
    }));

  it('counts callers apart only by an address it may believe', () =>
    limited(async (_h, like) => {
      await times(60, like);
      assert.equal(await like({ 'x-forwarded-for': '203.0.113.9' }), 429);
    }).then(() =>
      limited(
        async (_h, like) => {
          const from = (ip: string) => () => like({ 'x-forwarded-for': `10.0.0.1, ${ip}` });
          await times(60, from('203.0.113.9'));
          assert.equal(await from('203.0.113.9')(), 429);
          assert.equal(await from('203.0.113.10')(), 200);
          // One /56 is one caller.
          await times(60, from('2001:db8:1:100::1'));
          assert.equal(await from('2001:db8:1:1ff::2')(), 429);
        },
        { trustProxy: true },
      ),
    ));

  it('has a limit for everyone together', () =>
    limited(
      async (_h, like) => {
        let n = 0;
        const next = () => like({ 'x-forwarded-for': `203.0.113.${n++}` });
        assert.deepEqual(await times(6, next), [200, 200, 200, 200, 200, 429]);
      },
      { trustProxy: true, openWrites: { total: [5, 10] } },
    ));

  it('takes a smaller body from a caller not signed in', () =>
    limited(async (h) => {
      const text = 'x'.repeat(20_000);
      assert.equal((await h.call('POST', '/note', { role: null, body: { text } })).status, 413);
      assert.equal((await h.call('POST', '/note', { body: { text } })).status, 200);
      assert.equal((await h.call('POST', '/note', { role: null, body: { text: 'ok' } })).status, 200);
    }));

  it('can be set, or left off', () =>
    limited(
      async (_h, like) => {
        assert.deepEqual(new Set(await times(90, like)), new Set([200]));
      },
      { openWrites: false },
    ));
});
