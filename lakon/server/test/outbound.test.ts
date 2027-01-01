import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { describe, it } from 'node:test';
import { flow, type Transport } from '../index.ts';
import { httpsTransport, isPrivateAddress, post, publicLookup } from '../outbound.ts';
import { start } from './helpers.ts';

const options = (transport: Transport, timeoutMs = 1000) => ({ transport, timeoutMs });

describe('outbound POST', () => {
  it('knows private addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '::1', '::',
      'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '64:ff9b::a00:1', 'not-an-ip']) assert.equal(isPrivateAddress(ip), true, ip);
    for (const ip of ['8.8.8.8', '172.32.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) assert.equal(isPrivateAddress(ip), false, ip);
  });

  it('refuses names that resolve to private addresses', async () => {
    const error = await new Promise((done) => publicLookup('localhost', {}, (e) => done(e)));
    assert.match(String(error), /private address/);
  });

  it('the real transport refuses a redirect target that resolves to a private address', async () => {
    const hop = { url: new URL('https://localhost:9/'), headers: {}, body: '{}', signal: AbortSignal.timeout(10_000), publicOnly: true };
    await assert.rejects(httpsTransport(hop), /private address/);
  });

  it('follows 307 to public https only', async () => {
    const seen: [string, boolean, string][] = [];
    const to = (location: string): Transport => async (hop) => {
      seen.push([hop.url.href, hop.publicOnly, hop.headers['idempotency-key']!]);
      return seen.length === 1 ? { status: 307, location } : { status: 201 };
    };
    await post('https://a.example/x', '{}', 'k', options(to('https://b.example/y')));
    assert.deepEqual(seen, [['https://a.example/x', false, 'k'], ['https://b.example/y', true, 'k']]);
    for (const location of ['https://127.0.0.1/', 'https://[::1]/', 'https://169.254.169.254/', 'https://2130706433/', 'http://b.example/']) {
      seen.length = 0;
      await assert.rejects(post('https://a.example/x', '{}', 'k', options(to(location))), /private|https/, location);
      assert.equal(seen.length, 1);
    }
    await assert.rejects(post('https://a.example/', '{}', 'k', options(async () => ({ status: 302, location: 'https://b.example' }))), /302/);
    await assert.rejects(post('https://a.example/', '{}', 'k', options(async () => ({ status: 307, location: '/again' }))), /too many/);
    await assert.rejects(post('http://a.example/', '{}', 'k', options(async () => ({ status: 200 }))), /https/);
  });

  it('times out on a silent server, with the real transport and with any other', async () => {
    const sockets: import('node:net').Socket[] = [];
    const silent = createServer((socket) => sockets.push(socket));
    await new Promise<void>((done) => silent.listen(0, '127.0.0.1', done));
    const url = `https://127.0.0.1:${(silent.address() as import('node:net').AddressInfo).port}/`;
    await assert.rejects(post(url, '{}', 'k', options(httpsTransport, 100)), /timed out|abort/i);
    await assert.rejects(post(url, '{}', 'k', options(() => new Promise(() => {}), 50)), /timed out/);
    sockets.forEach((socket) => socket.destroy());
    await new Promise((done) => silent.close(done));
  });

  it('a POST step sends JSON with a stable key and retries', async () => {
    assert.throws(() => flow('x', {}, (step) => [step.post('http://a.example', () => ({}))]), /https/);
    const sent: [string, string][] = [];
    const call = flow('call', {}, (step) => [step.post('https://hooks.example/a', () => ({ n: 1 }), { retry: 1 })]);
    const h = await start({
      flows: [call],
      transport: async (hop) => {
        sent.push([hop.headers['idempotency-key']!, hop.body]);
        return { status: sent.length === 1 ? 500 : 200 };
      },
    });
    h.app.data((d) => d.run(call, {}));
    await h.app.tick();
    h.clock.now += 1000;
    await h.app.tick();
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0], sent[1]);
    assert.equal(sent[0]![1], '{"n":1}');
    assert.equal(h.app.runs()[0]!.status, 'done');
    await h.close();
  });
});
