// The web app served by the API's own server: its files, its addresses, and sign-in by cookie.
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { gunzipSync } from 'node:zlib';

import { config, people } from '../example/signin.ts';
import { type Config } from '../index.ts';
import { start, tempDir } from './helpers.ts';

const { db: _db, ...settings } = config;
const DAY = 86_400_000;
const SCRIPT = '_expo/static/js/web/index-0123456789abcdef0123456789abcdef.js';
const PAGE = '<!doctype html><title>the page</title>';

function build() {
  const temp = tempDir();
  const web = join(temp.dir, 'web');
  mkdirSync(join(web, '_expo/static/js/web'), { recursive: true });
  writeFileSync(join(web, 'index.html'), PAGE);
  writeFileSync(join(web, SCRIPT), 'console.log(1);'.repeat(200));
  writeFileSync(join(web, 'favicon.ico'), 'icon');
  writeFileSync(join(temp.dir, 'secret.txt'), 'outside');
  symlinkSync(join(temp.dir, 'secret.txt'), join(web, 'link.txt'));
  return { web, remove: temp.remove };
}

/** Sent as written, which `fetch` would not do: it tidies paths and sets `Host` itself. */
function raw(url: string, path: string, headers: Record<string, string> = {}, method = 'GET') {
  const { hostname, port } = new URL(url);
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>((done, fail) => {
    request({ host: hostname, port, path, method, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => done({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks) }));
    })
      .on('error', fail)
      .end();
  });
}

const HTML = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };

async function serving(work: (app: Awaited<ReturnType<typeof web>>) => Promise<void>, extra: Partial<Config> = {}) {
  const made = build();
  const app = await web({ web: made.web, ...extra });
  try {
    await work(app);
  } finally {
    await app.h.close();
    made.remove();
  }
}

async function web(extra: Partial<Config>) {
  const mails: { body: string }[] = [];
  const h = await start({ ...settings, sendEmail: (mail) => void mails.push(mail), sendDelayMs: 0, ...extra });
  h.app.data((d) => d.add(people, { name: 'N', email: 'ann@example.com', role: 'admin' }));
  /** As the web app asks, from its own page. */
  const own = { 'x-lakon-client': 'web', 'sec-fetch-site': 'same-origin' };
  const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) => h.call(method, path, { role: null, body, headers });
  const signIn = async (headers: Record<string, string> = own) => {
    const { body } = await call('POST', '/_signin', headers, { email: 'ann@example.com' });
    await h.app.tick();
    const code = /\b\d{8}\b/.exec(mails.at(-1)!.body)![0];
    return call('POST', '/_signin/verify', headers, { challenge: body.challenge, code });
  };
  return { h, call, own, signIn };
}

const cookieOf = (reply: { headers: Headers }) => reply.headers.getSetCookie()[0]!.split(';')[0]!;

describe('serving the web app', () => {
  it('keeps the apis under /_api, and gives the page at every other address', () =>
    serving(async ({ h }) => {
      for (const path of ['/', '/tickets', '/ticket-detail/5', '/people?x=1', '/nothing/here']) {
        for (const headers of [HTML, { accept: '*/*' }, {}] as Record<string, string>[]) {
          const reply = await raw(h.url, path, headers);
          assert.equal(reply.status, 200, path);
          assert.equal(reply.body.toString(), PAGE, path);
          assert.equal(reply.headers['cache-control'], 'no-cache');
          assert.equal(reply.headers.vary, 'accept-encoding');
        }
      }
      assert.equal((await raw(h.url, '/_api/nothing', HTML)).status, 404);
      assert.equal((await raw(h.url, '/_api/_me', HTML)).status, 401);
      for (const path of ['/_me', '/_api', '/_nothing', '/_expo/missing.js']) assert.equal((await raw(h.url, path, HTML)).status, 404, path);
      assert.equal((await raw(h.url, '/tickets', HTML, 'POST')).status, 404);
      for (const path of ['/_health', '/_api/_health']) assert.equal((await raw(h.url, path)).body.toString(), '{"ok":true}');
      const head = await raw(h.url, '/tickets', HTML, 'HEAD');
      assert.equal(head.status, 200);
      assert.equal(head.body.length, 0);
    }));

  it('serves its files, the hashed ones for good, compressed when asked', () =>
    serving(async ({ h }) => {
      const script = await raw(h.url, `/${SCRIPT}`, { 'accept-encoding': 'gzip' });
      assert.equal(script.headers['content-type'], 'text/javascript; charset=utf-8');
      assert.equal(script.headers['cache-control'], 'public, max-age=31536000, immutable');
      assert.equal(script.headers['content-encoding'], 'gzip');
      assert.ok(gunzipSync(script.body).toString().startsWith('console.log(1);'));
      const plain = await raw(h.url, `/${SCRIPT}`);
      assert.equal(plain.headers['content-encoding'], undefined);
      assert.equal(Number(plain.headers['content-length']), plain.body.length);
      assert.equal((await raw(h.url, '/favicon.ico')).headers['cache-control'], 'no-cache');
    }));

  it('sends headers that keep the page to itself', () =>
    serving(async ({ h }) => {
      const { headers } = await raw(h.url, '/', HTML);
      const policy = String(headers['content-security-policy']);
      for (const rule of ["default-src 'self'", "script-src 'self';", "frame-ancestors 'none'", "object-src 'none'", "connect-src 'self'"]) assert.ok(policy.includes(rule), rule);
      assert.ok(!policy.includes('unsafe-eval'));
      assert.equal(headers['x-content-type-options'], 'nosniff');
      assert.equal(headers['x-frame-options'], 'DENY');
      assert.equal(headers['referrer-policy'], 'same-origin');
    }));

  it('gives no file from outside the build', () =>
    serving(async ({ h }) => {
      for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/_expo/../../secret.txt', '/_expo/%2e%2e%2f%2e%2e%2fsecret.txt', '/link.txt', '//etc/hosts']) {
        const reply = await raw(h.url, path);
        assert.ok(!reply.body.toString().includes('outside'), path);
        // An address with no file is an address of the app.
        assert.ok(reply.status === 404 || reply.body.toString() === PAGE, `${path} ${reply.status}`);
      }
    }));

  it('serves no page without a build', async () => {
    const app = await web({});
    assert.equal((await raw(app.h.url, '/', HTML)).status, 404);
    await app.h.close();
  });
});

describe('signing in on the web', () => {
  it('keeps the token in a cookie no script can read', () =>
    serving(async ({ call, own, signIn }) => {
      const reply = await signIn();
      assert.equal(reply.status, 200);
      assert.deepEqual(Object.keys(reply.body), ['user']);
      const set = reply.headers.getSetCookie();
      assert.equal(set.length, 1);
      assert.match(set[0]!, /^lakon\d+=s1\.[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
      const cookie = cookieOf(reply);
      assert.equal((await call('GET', '/_me', { ...own, cookie })).body.role, 'admin');
      // A page elsewhere can send the cookie at most, not the header that says to read it.
      assert.equal((await call('GET', '/_me', { cookie })).status, 401);
    }));

  it('refuses a write that did not come from its own page', () =>
    serving(async ({ h, call, own, signIn }) => {
      const cookie = cookieOf(await signIn());
      const web = { 'x-lakon-client': 'web', cookie };
      for (const from of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'https://elsewhere.example' }, { origin: 'null' }, {}] as Record<string, string>[]) {
        assert.equal((await call('POST', '/_signout', { ...web, ...from })).status, 403, JSON.stringify(from));
        assert.equal((await call('POST', '/_signin', { 'x-lakon-client': 'web', ...from }, { email: 'a@b.co' })).status, 403);
      }
      assert.equal((await call('GET', '/_me', { ...own, cookie })).status, 200);
      // A browser that sends no `Sec-Fetch-Site` says where it is by `Origin`.
      assert.equal((await call('POST', '/_signout', { ...web, origin: h.url })).status, 204);
    }));

  it('lets no other origin send the header, whatever `cors` allows', () =>
    serving(
      async ({ h }) => {
        const asked = await raw(h.url, '/_api/_me', { origin: 'https://friend.example', 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-lakon-client' }, 'OPTIONS');
        assert.ok(!String(asked.headers['access-control-allow-headers']).includes('x-lakon-client'));
        assert.equal(asked.headers['access-control-allow-credentials'], undefined);
      },
      { cors: ['https://friend.example'] },
    ));

  it('signs out by revoking the token and clearing the cookie', () =>
    serving(async ({ call, own, signIn }) => {
      const cookie = cookieOf(await signIn());
      const out = await call('POST', '/_signout', { ...own, cookie });
      assert.equal(out.status, 204);
      assert.match(out.headers.getSetCookie()[0]!, /^lakon\d+=; .*Max-Age=0$/);
      assert.equal((await call('GET', '/_me', { ...own, cookie })).status, 401);
      // Cleared also when the token was no longer good.
      assert.match((await call('POST', '/_signout', { ...own, cookie })).headers.getSetCookie()[0]!, /Max-Age=0$/);
    }));

  it('renews the cookie as it ages, and never sends the token where a script sees it', () =>
    serving(async ({ h, call, own, signIn }) => {
      const cookie = cookieOf(await signIn());
      h.clock.now += 20 * DAY;
      const reply = await call('GET', '/_me', { ...own, cookie });
      assert.equal(reply.headers.get('x-lakon-token'), null);
      const fresh = cookieOf(reply);
      assert.notEqual(fresh, cookie);
      assert.equal((await call('GET', '/_me', { ...own, cookie: fresh })).status, 200);
    }));

  it('marks the cookie Secure and tied to its host anywhere but this machine', () =>
    serving(async ({ h }) => {
      for (const host of ['app.example.com', '192.168.1.5:3000']) {
        const { port } = new URL(h.url);
        const post = (path: string, body: unknown) =>
          new Promise<{ cookies: string[]; body: any }>((done) => {
            const sent = request({ host: '127.0.0.1', port, path: `/_api${path}`, method: 'POST', headers: { host, 'content-type': 'application/json', 'x-lakon-client': 'web', 'sec-fetch-site': 'same-origin' } }, (response) => {
              let text = '';
              response.on('data', (chunk) => (text += chunk));
              response.on('end', () => done({ cookies: response.headers['set-cookie'] ?? [], body: text ? JSON.parse(text) : undefined }));
            });
            sent.end(JSON.stringify(body));
          });
        const out = await post('/_signout', {});
        assert.match(out.cookies[0]!, /^__Host-lakon=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0; Secure$/);
      }
    }));

  it('gives a phone its token as before', () =>
    serving(async ({ call, signIn }) => {
      const reply = await signIn({});
      assert.equal(typeof reply.body.token, 'string');
      assert.deepEqual(reply.headers.getSetCookie(), []);
      assert.equal((await call('GET', '/_me', { authorization: `Bearer ${reply.body.token}` })).status, 200);
      assert.equal((await call('GET', '/_me', { 'x-lakon-client': 'web', cookie: `lakon=${reply.body.token}` })).status, 401);
    }));
});
