// The third security review: piled marks, the sizes of pages, limits, addresses and files.
import assert from 'node:assert/strict';
import { connect, type Socket } from 'node:net';
import { describe, it } from 'node:test';

import { config as example } from '../example/signin.ts';
import { createApp, route, t } from '../index.ts';
import { textLength, isUrl } from '../chars.ts';
import { HttpError } from '../errors.ts';
import { assertFits, foldEmail, parseInputs, type Shape } from '../schema.ts';
import { page, site, view as v, type Views } from '../site/index.ts';
import { draw } from '../site/document.ts';
import { safeUrl } from '../site/html.ts';
import { slugOf } from '../site/markdown.ts';
import { fileAt, openWriteLimit, PRIVATE_FILE } from '../web.ts';
import * as app from '../../../app/src/lakon/pure.ts';
import { start, tempDir } from './helpers.ts';

const signin = { ...example, db: ':memory:' }; // The example's own is a file in the folder the tests run from.

const problem = (shape: Shape, x: unknown) => parseInputs(shape, { x }, new Date().toISOString(), false).problems.get('x') ?? null;
const piled = (n: number) => 'a' + '\u0301'.repeat(n);
/** Long runs of marks that have to be put in order: what takes quadratic time to normalise. */
const heavy = (n: number) => 'a' + '\u0301'.repeat(n / 2) + '\u0323'.repeat(n / 2);
const out = (views: Views, spec = {}, values = {}) => draw(views, { path: '/p', title: 'T', spec, values }).html;

describe('marks piled on one letter', () => {
  it('are not valid text, past 32 in a row', () => {
    for (const [name, field] of [['text', t.text()], ['email', t.email()], ['url', t.url()], ['id', t.id()]] as const) {
      assert.equal(problem({ x: field }, `${piled(33)}@a.bc`), 'Not valid text', name);
    }
    assert.equal(parseInputs({ x: t.list(t.text()) }, { x: ['fine', piled(33)] }, new Date().toISOString(), false).problems.get('x.1'), 'Not valid text');
  });

  it('leaves real writing alone', () => {
    const writing = ['ภาษาไทยที่มีสระและวรรณยุกต์ ปั๊ม น้ำ', 'Tiếng Việt: Nguyễn Thị Ngọc Ánh'.normalize('NFD'), 'हिन्दी में लिखा हुआ पाठ, क्षत्रिय', 'בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים', piled(32), piled(32).repeat(20)];
    for (const one of writing) assert.equal(problem({ x: t.text() }, one), null, one);
  });

  it('are counted without being normalised, and as too long for any limit, in the app and on the server', () => {
    for (const count of [textLength, app.textLength]) {
      assert.equal(count(piled(32)), 1);
      assert.equal(count(piled(33)), Infinity);
    }
    const email = `${heavy(40)}@A.bc`;
    assert.equal(foldEmail(email), email);
  });

  it('are not put in order in a file address, a heading or `alphanumeric`', () => {
    const one = heavy(40);
    const files = new Map([[`/files/${one}`.normalize(), {} as never]]);
    assert.equal(fileAt(files, `/files/${encodeURIComponent(one)}`), undefined);
    assert.equal(slugOf(one), 'section');
    assert.equal(app.alphanumeric(piled(32)), false);
    const began = performance.now();
    assert.equal(app.alphanumeric(heavy(500_000)), false);
    assert.ok(performance.now() - began < 1000);
  });

  it('are refused at once, however many', async () => {
    const h = await start({ ...signin, routes: [...(signin.routes ?? []), route('POST', '/note', { allow: 'anyone', input: { text: t.text() } }, () => true)], openWrites: { bodyLimit: 1_000_000 }, sendEmail: () => {} });
    try {
      const began = performance.now();
      const reply = await h.call('POST', '/note', { role: null, body: { text: heavy(300_000) } });
      assert.deepEqual([reply.status, reply.body.fields], [400, { text: 'Not valid text' }]);
      assert.ok(performance.now() - began < 5000);
    } finally {
      await h.close();
    }
  });
});

describe('sign-in requests', () => {
  const open = () => start({ ...signin, sendEmail: () => {} });
  it('hold 16 kB, not the megabyte others may', async () => {
    const h = await open();
    try {
      for (const path of ['/_signin', '/_signin/verify']) {
        assert.equal((await h.call('POST', path, { role: null, body: { email: 'x'.repeat(20_000) } })).status, 413, path);
      }
    } finally {
      await h.close();
    }
  });

  it('that cannot be read or are wrong are limited too', async () => {
    const h = await open();
    try {
      const post = async (body: unknown, path = '/_signin') => (await h.call('POST', path, { role: null, body })).status;
      for (let i = 0; i < 10; i++) {
        assert.equal(await post({ email: 'no' }), 400);
        assert.equal(await post('{', '/_signin/verify'), 400);
        assert.equal(await post({ email: 'x'.repeat(20_000) }), 413);
      }
      const refused = await h.call('POST', '/_signin', { role: null, body: { email: 'ann@example.com' } });
      assert.equal(refused.status, 429);
      assert.ok(Number(refused.headers.get('retry-after')) > 0);
      h.clock.now += 3_600_000;
      assert.equal(await post({ email: 'ann@example.com' }), 200);
    } finally {
      await h.close();
    }
  });
});

describe('what a page draws', () => {
  const long = Array.from({ length: 500 }, (_, i) => i + '"'.repeat(16_000));

  it('counts bars among its characters', () => {
    const html = out([v.bars(Array.from({ length: 5000 }, (_, i) => ({ label: i + 'x'.repeat(16_000), value: 1 })))]);
    assert.ok(html.length < 5_100_000, String(html.length));
    assert.ok(html.includes('<li>'));
  });

  it('counts choices among them, chips and menu, and keeps room for the list', () => {
    const list = v.list(['the list stays'], {}, (x) => v.text(x));
    for (const some of [long, long.slice(0, 6)]) {
      const html = out([v.select('t', 'T', some), list], { t: { default: null } }, { t: null });
      assert.ok(html.length < 5_100_000, String(html.length));
      assert.ok(html.includes('the list stays'));
    }
    assert.ok(out([v.select('t', 'T', ['a', 'b']), list], { t: { default: null } }, { t: null }).includes('t=b'));
  });

  it('holds only so much for readers that do not take it', async () => {
    const temp = tempDir();
    const made = site({ name: 'S', waitingBytes: 6_000_000, pages: [page({ path: '/', title: 'x', keep: false, render: () => v.list([1], {}, () => v.text('x'.repeat(4_000_000))) })] });
    const server = createApp({ db: temp.db, auth: { dev: true }, site: made, log: () => {} });
    const held: Socket[] = [];
    try {
      const { url, port } = await server.listen(0);
      const slow = connect(port, '127.0.0.1');
      held.push(slow);
      slow.on('error', () => {});
      slow.pause();
      slow.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n');
      await new Promise((done) => setTimeout(done, 300));
      const refused = await fetch(url, { headers: { 'accept-encoding': 'identity' } });
      assert.equal(refused.status, 503);
      assert.ok(refused.headers.get('retry-after'));
      slow.destroy();
      await new Promise((done) => setTimeout(done, 300));
      const taken = await fetch(url, { headers: { 'accept-encoding': 'identity' } });
      assert.equal(taken.status, 200);
      await taken.arrayBuffer();
    } finally {
      for (const one of held) one.destroy();
      await server.close();
      temp.remove();
    }
  });

  it('takes the arrow off a title without going back over its spaces', () => {
    const title = `a${' '.repeat(200_000)}b`;
    const began = performance.now();
    const html = out([v.row([v.link(`Next: ${title} →`, { go: '/b' })], { spread: true })]);
    assert.ok(performance.now() - began < 1000);
    assert.ok(html.includes(`</span>${title}</a>`));
  });
});

describe('writes by everyone', () => {
  it('have room for 1,800 a minute and 30,000 an hour', () => {
    let now = 0;
    const take = openWriteLimit({}, () => now);
    const burst = () => {
      let passed = 0;
      for (let a = 0; a < 20; a++) for (const api of ['a', 'b', 'c']) for (let i = 0; i < 60; i++) if (take(`x${a}-${now}`, api) === 0) passed++;
      return passed;
    };
    assert.equal(burst(), 1800);
    let all = 1800;
    for (let minute = 1; minute < 20; minute++) ((now = minute * 60_000), (all += burst()));
    assert.ok(all >= 30_000 && all <= 30_000 + 30_000 / 3 + 1800, String(all));
  });
});

describe('a refusal that must not say what there is', () => {
  it('carries no fields with 403 or 404', async () => {
    for (const status of [403, 404]) assert.equal(new HttpError(status, 'No', { code: 'No' }).fields, undefined);
    assert.deepEqual(new HttpError(409, 'No', { code: 'No' }).fields, { code: 'No' });
    const h = await start({ routes: [route('POST', '/x', { allow: 'anyone' }, (ctx) => ctx.fail('No such room', 404, 'code'))] });
    try {
      assert.deepEqual((await h.call('POST', '/x', { role: null })).body, { error: 'No such room' });
    } finally {
      await h.close();
    }
  });
});

describe('addresses', () => {
  const good = ['https://example.com', 'HTTPS://Example.com:8443/a%20b?c#d', 'https://a.example:65535/x', 'https://münchen.example/ü'];
  const bad = ['https://exa\u0001mple.com', 'https://example.com/\u007f', 'https://example.com/a\u0085b', 'https://a.example:65536', 'https://a.example:x', 'https://a.example:123456/', 'https://%65xample.com', 'https://example%2ecom.x', 'https://user:pass@x.example', 'https://.x.example'];

  it('a `Url` has no control characters, a real port and a host written as it is', () => {
    for (const isOne of [isUrl, app.isUrl]) {
      for (const one of good) assert.ok(isOne(one), one);
      for (const one of bad) assert.ok(!isOne(one), JSON.stringify(one));
    }
    // What only the server can tell.
    assert.ok(problem({ x: t.url() }, 'https://a.b.999999999999/x'));
  });

  it('a `Url` stored before is still read: only what is sent is held to the new checks', () => {
    for (const one of ['https://a.example:99999/', 'https://%65xample.com/', 'https://exa\u0001mple.com']) {
      assert.doesNotThrow(() => assertFits(t.url(), one, 'x'), JSON.stringify(one));
      assert.ok(problem({ x: t.url() }, one));
    }
  });

  it('a link with a name or password in its address is not drawn', () => {
    for (const one of ['https://user@x.example', 'https://user:pass@x.example/a', 'http://a@localhost/']) assert.equal(safeUrl(one), null, one);
    assert.equal(safeUrl('https://x.example/@a'), 'https://x.example/@a');
    assert.equal(safeUrl('mailto:a@x.example'), 'mailto:a@x.example');
  });

  it('a site whose url is not an origin does not start', () => {
    const temp = tempDir();
    try {
      for (const url of ['https://user:pass@x.com', 'https://a b', 'https://x.com\nDisallow: ', 'https://x.com"><script>', 'https://x.com:99999']) {
        assert.throws(() => createApp({ db: temp.db, auth: { dev: true }, site: site({ name: 'S', url, pages: [page({ path: '/', title: 'x', render: () => v.text('x') })] }) }), /site's url is its origin/, JSON.stringify(url));
      }
    } finally {
      temp.remove();
    }
  });

  it('keeps copies, keys and dumps out of the files that are served', () => {
    for (const one of ['notes.txt~', 'app.db~', 'key.p12', 'key.pfx', 'dump.sql', 'private.key', 'KEY.P12']) assert.ok(PRIVATE_FILE.test(one), one);
    for (const one of ['sql.png', 'a~b.png', 'keys.json']) assert.ok(!PRIVATE_FILE.test(one), one);
  });
});

it('a stricter new password minimum counts normalised characters and keeps the builtin checks', () => {
  const rule = { x: t.password({ minimum: 10 }) };
  assert.match(problem(rule, 'aB9!e\u0301x7?Z')!, /10 characters/);
  assert.equal(problem(rule, 'aB9!e\u0301x7?Z4'), null);
  assert.ok(problem({ x: t.password({ minimum: 2 }) }, 'tiny'));
});

it('the stronger registration minimum names the password in its error', () => {
  assert.equal(problem({ x: t.password({ minimum: 8 }) }, 'short'), 'Use 8 characters or more');
  assert.equal(problem({ x: t.password({ minimum: 12 }) }, 'aB9!e\u0301x7?Z'), 'Password must be at least 12 characters.');
});
