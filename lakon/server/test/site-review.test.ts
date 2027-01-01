// What a review broke: each case failed before its fix.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';

import { route, t, table } from '../index.ts';
import { markdown, headings, page, readingTime, site, view as v, type Views } from '../site/index.ts';
import { Memo } from '../site/markdown.ts';
import { CLIENT } from '../site/client.ts';
import { draw } from '../site/document.ts';
import { start, tempDir } from './helpers.ts';

function folder(files: Record<string, string>) {
  const temp = tempDir();
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(temp.dir, name)), { recursive: true });
    writeFileSync(join(temp.dir, name), text);
  }
  return temp;
}

type Reply = { status: number; headers: Record<string, any>; text: string };
/** By node:http, which sends what it is told: `origin`, `sec-fetch-site` and all. */
const ask = (url: string, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
  new Promise<Reply>((done, fail) => {
    const { hostname, port } = new URL(url);
    const one = request({ host: hostname, port, path, method: options.method ?? 'GET', headers: options.headers }, (response) => {
      let text = '';
      response.on('data', (chunk) => (text += chunk));
      response.on('end', () => done({ status: response.statusCode!, headers: response.headers, text }));
    });
    one.on('error', fail);
    one.end(options.body);
  });

/** Sends the head and a little of a long body, and says what came back and whether the server hung up. */
const half = (url: string, path: string, headers: string[]) =>
  new Promise<{ head: string; closed: boolean }>((done) => {
    const { hostname, port, host } = new URL(url);
    let head = '';
    const socket = connect(Number(port), hostname, () => socket.write([`POST ${path} HTTP/1.1`, `Host: ${host}`, 'Content-Length: 500000', ...headers, '', 'abc'].join('\r\n')));
    const give = (closed: boolean) => (clearTimeout(timer), socket.destroy(), done({ head, closed }));
    const timer = setTimeout(give, 1500, false);
    socket.on('data', (chunk) => (head += chunk));
    socket.on('end', () => give(true));
    socket.on('error', () => give(true));
  });

const out = (views: Views, spec = {}, values = {}) => draw(views, { path: '/', title: 'T', spec, values }).html;
const table30 = (rows: number) => `${'|a'.repeat(30)}|\n${'|:-:'.repeat(30)}|\n${'|\n'.repeat(rows)}`;

describe('markdown does not grow out of proportion', () => {
  const cases: [string, (n: number) => string][] = [
    ['short table rows', table30],
    ['many tables', (n) => '|a|\n|-|\n|\n\n'.repeat(n / 4)],
    ['headings', (n) => '#\n'.repeat(n)],
    ['quotes', (n) => '>>>>>>>>a\n\n'.repeat(n / 4)],
    ['lists', (n) => '- - - - - - - - a\n\n'.repeat(n / 8)],
    ['fences', (n) => '```\n```\n'.repeat(n / 4)],
    ['pictures', (n) => '![](/x)'.repeat(n / 4)],
    ['links', (n) => '[](/x) '.repeat(n / 4)],
    ['emphasis', (n) => '*a*'.repeat(n / 2)],
    ['quoting', (n) => '"'.repeat(n * 2)],
    ['breaks', (n) => 'a  \n'.repeat(n)],
  ];
  for (const [name, make] of cases) {
    it(name, () => {
      const source = make(5000);
      const html = String(markdown(source));
      assert.ok(html.length <= 30 * source.length + 2000, `${html.length} from ${source.length}`);
    });
  }

  it('stops at a size per document, keeping the rest as words', () => {
    for (const source of ['a\n\n'.repeat(500_000), table30(3) + '|a|\n'.repeat(400_000), '- a\n\n'.repeat(300_000)]) {
      const html = String(markdown(source));
      assert.ok(html.length <= 2_500_000 + 6 * source.length && html.length < 9_000_000, `${html.length} from ${source.length}`);
    }
    assert.ok((String(markdown(table30(60_000))).match(/<td/g)?.length ?? 0) <= 20_000);
    assert.ok(headings('# a\n'.repeat(5000)).length <= 200);
  });

  it('keeps no more drawn than its bytes allow, and each document once', () => {
    const memo = new Memo(100_000);
    const sizes = () => undefined;
    for (let i = 0; i < 300; i++) markdown(`${i}\n\n${'word '.repeat(400)}`, 2, sizes, memo);
    assert.ok(memo.held <= 100_000 && memo.held > 0, String(memo.held));
    markdown('## one', 2, sizes, memo);
    const held = memo.held;
    headings('## one', 2, sizes, memo);
    assert.equal(memo.held, held);
  });

  it('reads hostile text of a megabyte quickly', () => {
    const n = 1_000_000;
    const hostile: [string, string][] = [
      ['short lines', 'a\n'.repeat(n / 2)],
      ['a space and a line', 'a \n'.repeat(n / 3)],
      ['a quote gone on', `> a\n${'b'.repeat(200)}\n${'c\n'.repeat(n / 2)}`],
      ['breaks', 'a  \n'.repeat(n / 4)],
      ['brackets', `[${'](a'.repeat(n / 3)}`],
      ['more brackets', '['.repeat(n / 3) + '](('.repeat(n / 4)],
      ['stars', '*'.repeat(n)],
      ['star words', '**a '.repeat(n / 8) + ' b**'.repeat(n / 8)],
      ['ticks', '`a '.repeat(n / 3)],
      ['spaces', `${' '.repeat(n)}a`],
      ['trailing', `a${' '.repeat(n)}b`],
    ];
    for (const [name, source] of hostile) {
      const from = performance.now();
      markdown(source);
      const took = performance.now() - from;
      assert.ok(took < 2500, `${name}: ${Math.round(took)} ms`);
    }
  });

  it('counts words in long runs of other things at once', () => {
    const from = performance.now();
    for (const mark of ['!', '-', '<', 'a']) readingTime(mark.repeat(200_000));
    assert.ok(performance.now() - from < 500);
    assert.equal(readingTime(`${'-- '.repeat(500)}${'a-b '.repeat(201)}`), 2);
  });
});

const notes = table('notes', { name: t.text() });
const E = encodeURIComponent;

describe('one bad value', () => {
  const routes = [
    route('GET', '/notes', { allow: 'anyone' }, (ctx) => ctx.list(notes)),
    route('POST', '/notes', { allow: 'anyone', input: { name: t.text() } }, (ctx) => ctx.add(notes, ctx.inputs)),
    route('POST', '/like/{item}', { allow: 'anyone' }, () => true),
  ];
  const load = (ctx: any) => ({ notes: ctx.api('/notes') as { name: string }[] });
  const Home = page({
    path: '/',
    title: 'Home',
    state: { kind: { default: null } },
    load,
    render: ({ notes }) => [
      v.select('kind', 'Kind', notes.map((n) => n.name)),
      v.list(notes, { go: (n) => `/n/${E(n.name)}` }, (n) => [v.text(n.name), v.button('Like', { send: `/like/${E(n.name)}` }), v.link('Raw', { go: `/n/${n.name}` }), v.image(`/files/${n.name}`, n.name)]),
    ],
  });
  const paths = (ctx: any) => ctx.api('/notes').map((n: any) => ({ params: { name: n.name }, title: n.name, summary: n.name, date: '2026-01-01' }));
  const One = page({ path: '/n/{name}', title: 'n', load, render: () => v.text('n'), paths });
  const Broken = page({ path: '/b/{name}', title: 'b', render: () => v.text('b'), paths: () => [null as any] });

  it('is refused when sent, and takes nothing down when it is already stored', async () => {
    const h = await start({ tables: [notes], routes, site: site({ name: 'S', url: 'https://s.example', pages: [Home, One, Broken] }) });
    assert.equal((await h.call('POST', '/notes', { role: null, body: '{"name":"x\\ud800"}' })).status, 400);
    for (const name of ['good one', 'x\ud800', '..', '.', 'a b\\c']) h.app.data((d) => d.add(notes, { name }));
    for (const path of ['/', '/sitemap.xml', '/feed.xml', '/llms.txt', '/?kind=x']) {
      const reply = await ask(h.url, path);
      assert.equal(reply.status, 200, `${path}\n${h.logs.join('\n')}`);
      assert.ok(reply.text.includes('good'), path);
    }
    const html = (await ask(h.url, '/')).text;
    assert.match(html, /<button class="button" type="button" disabled>Like<\/button>/);
    assert.ok(html.includes(`/like/good%20one`));
    assert.ok(!/<loc>[^<]*\/\.\.?<\/loc>/.test((await ask(h.url, '/sitemap.xml')).text));
    const before = h.logs.length;
    h.app.data((d) => d.add(notes, { name: 'more' }));
    await ask(h.url, '/');
    await ask(h.url, '/sitemap.xml');
    assert.equal(h.logs.length, before, h.logs.slice(before).join('\n'));
    await h.close();
  });
});

describe('a stored value of any shape', () => {
  const odd = ['', 'x\ud800', '..', 'not a date', '9999-99-99', '<a>', 'a'.repeat(5000)];
  const Page = page({
    path: '/', title: (d: any) => d.n, load: (ctx) => ({ n: (ctx.api('/n') as { name: string }[]).at(-1)!.name }),
    render: ({ n }: any) => [v.text(n), v.text(v.time(n, 'date')), v.text(v.time(n, 'ago')), v.markdown(n), v.link(n, { go: n }), v.image(n, n)],
  });
  const E = page({ path: '/e/{id}', title: 'e', render: () => v.text('e'), paths: (ctx) => (ctx.api('/n') as { name: string }[]).map((x, i) => ({ params: { id: String(i) }, title: x.name, summary: x.name, date: x.name })) });
  it('fails no page', async () => {
    const h = await start({ tables: [notes], routes: [route('GET', '/n', { allow: 'anyone' }, (ctx) => ctx.list(notes))], site: site({ name: 'S', url: 'https://s.example', pages: [Page, E] }) });
    for (const name of odd) {
      h.app.data((d) => d.add(notes, { name }));
      for (const path of ['/', '/sitemap.xml', '/feed.xml', '/llms.txt']) assert.equal((await ask(h.url, path)).status, 200, `${path} ${JSON.stringify(name.slice(0, 20))}\n${h.logs.join('\n')}`);
    }
    await h.close();
  });
});

describe('a part that cannot be drawn', () => {
  const make = () => site({ name: 'S', pages: [page({ path: '/', title: 'x', render: () => [v.text('before'), v.list([1, 2, 3], {}, (n) => [v.text(`row${n}`), n === 2 ? () => { throw new Error('bad value'); } : null]), () => { throw new Error('bad view'); }, v.text('after')] })] });
  it('is left out, with a line in the log', async () => {
    const h = await start({ site: make() });
    const reply = await ask(h.url, '/');
    assert.equal(reply.status, 200);
    for (const part of ['before', 'row1', 'row3', 'after']) assert.ok(reply.text.includes(part), part);
    assert.ok(!reply.text.includes('bad view'));
    assert.match(h.logs.join('\n'), /bad view/);
    await h.close();
  });
  it('is said on the page in dev', async () => {
    const h = await start({ auth: { dev: true }, site: make() });
    assert.match((await ask(h.url, '/')).text, /role="alert">A part of \/ could not be drawn[^<]*bad view/);
    await h.close();
  });
});

describe('a page asked for again and again after a form was sent', () => {
  it('is drawn once, and still says what the form says', async () => {
    let drawn = 0;
    const S = page({ path: '/', title: 'x', load: () => void drawn++, render: () => [v.button('Go', { send: '/go', toast: 'Thanks <you>' }), v.button('No', { send: '/go', body: { a: 1 } })] });
    const h = await start({ routes: [route('POST', '/go', { allow: 'anyone' }, () => true)], site: site({ name: 'S', pages: [S] }) });
    const key = /name="_send" value="([\w-]+)"/.exec((await ask(h.url, '/')).text)![1]!;
    for (let i = 0; i < 10; i++) {
      const reply = await ask(h.url, `/?_sent=${i % 2 ? key : `x${i}`}`);
      assert.equal(reply.text.includes('role="status">Thanks &lt;you&gt;</span>'), i % 2 === 1, String(i));
      assert.equal(reply.headers['cache-control'], 'no-store');
    }
    assert.equal(drawn, 1);
    await h.close();
  });
});

describe('files that are nobody else’s', () => {
  it('are never served', async () => {
    const names = ['a.sqlite', 'a.sqlite3', 'a.sqlite3-wal', 'a.db-journal', 'a.bak', 'a.pem', 'a.key', 'id_rsa', 'ID_ED25519', 'a.secret'];
    const f = folder(Object.fromEntries([...names, 'idea.txt', 'monkey.svg'].map((name) => [name, 'x'])));
    const h = await start({ site: site({ name: 'S', pages: [page({ path: '/', title: 'x', render: () => v.text('x') })], public: f.dir }) });
    for (const name of names) assert.equal((await ask(h.url, `/files/${name}`)).status, 404, name);
    for (const name of ['idea.txt', 'monkey.svg']) assert.equal((await ask(h.url, `/files/${name}`)).status, 200, name);
    await h.close();
    f.remove();
  });
});

describe('a sum past what a number can hold', () => {
  it('is refused, not a fault', async () => {
    const sums = table('sums', { n: t.number() });
    const h = await start({ tables: [sums], routes: [route('POST', '/s', { allow: 'anyone', input: { n: t.number() } }, (ctx) => ctx.add(sums, { n: ctx.inputs.n * 10 }))] });
    assert.equal((await h.call('POST', '/s', { role: null, body: { n: 1e308 } })).status, 400);
    await h.close();
  });
});

describe('many choices from data', () => {
  it('are cut on their own, and cost the list nothing', () => {
    const many = Array.from({ length: 9000 }, (_, i) => `c${i}`);
    const html = out([v.select('kind', 'Kind', many), v.list([1, 2], {}, (n) => v.text(`row${n}`))], { kind: { default: null } }, { kind: null });
    assert.ok(html.includes('row2') && html.includes('c499<') && !html.includes('c500<'));
  });
});

describe('a change asked for from another site', () => {
  let made = 0;
  const routes = [route('POST', '/like', { allow: 'anyone' }, () => void made++), route('GET', '/likes', { allow: 'anyone' }, () => made)];
  it('is refused, while phones, the own page and listed origins pass', async () => {
    const h = await start({ routes, cors: ['https://friend.example'], openWrites: false });
    const host = new URL(h.url).host;
    const post = async (headers: Record<string, string>) => (await ask(h.url, '/_api/like', { method: 'POST', headers })).status;
    for (const headers of [
      { origin: 'https://evil.example' },
      { origin: 'null' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site', origin: `http://${host}` },
      { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
    ] as Record<string, string>[]) {
      assert.equal(await post(headers), 403, JSON.stringify(headers));
    }
    assert.equal(made, 0);
    for (const headers of [
      {},
      { origin: `http://${host}` },
      { origin: `https://${host}` },
      { origin: `http://${host}`, 'sec-fetch-site': 'same-origin' },
      // A proxy that rewrites `Host`: the browser's own word stands.
      { origin: 'https://public.example', 'sec-fetch-site': 'same-origin' },
      { 'sec-fetch-site': 'none' },
      { origin: 'https://friend.example', 'sec-fetch-site': 'cross-site' },
    ] as Record<string, string>[]) {
      assert.equal(await post(headers), 204, JSON.stringify(headers));
    }
    assert.equal((await ask(h.url, '/_api/likes', { headers: { origin: 'https://evil.example' } })).status, 200);
    const cut = await half(h.url, '/_api/like', ['Origin: https://evil.example', 'Content-Type: application/json']);
    assert.match(cut.head, /^HTTP\/1\.1 403/);
    assert.ok(cut.closed);
    await h.close();
  });

  it('is hung up on at once, for a form too', async () => {
    const h = await start({ routes, site: site({ name: 'S', pages: [page({ path: '/', title: 'x', render: () => v.button('Like', { send: '/like' }) })] }) });
    const cut = await half(h.url, '/', ['Sec-Fetch-Site: cross-site', 'Content-Type: application/x-www-form-urlencoded']);
    assert.match(cut.head, /^HTTP\/1\.1 403/);
    assert.ok(cut.closed);
    await h.close();
  });
});

describe('small faults', () => {
  const saved: string[] = [];
  const routes = [
    route('GET', '/closed', { allow: 'anyone' }, (ctx) => ctx.fail('Entries are closed')),
    route('POST', '/save', { allow: 'anyone' }, () => void saved.push('x')),
  ];
  const pages = [
    page({ path: '/', title: 'x', state: { q: { default: '' }, kind: { default: null } }, render: (_d, ctx) => [v.search('q', 'Find'), v.select('kind', 'Kind', ['a']), v.text(String(ctx.state.q)), v.button('Go', { send: '/save', go: '/näst/€' })] }),
    page({ path: '/closed', title: 'x', load: (ctx) => ctx.api('/closed'), render: () => v.text('open') }),
    page({ path: '/n/{name}', title: 'x', render: () => v.text('n'), paths: () => [{ params: { name: 'a' }, date: '2026-01-01', summary: '<img src=x onerror=alert(1)>' }] }),
  ];
  const files = () =>
    folder({
      'my photo.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"/>',
      'café.txt': 'x'.repeat(10),
      'cre\u0301me.txt': 'y',
      'page.html': '<script>alert(1)</script>',
      'clip.mp4': '0123456789',
      '.env': 'SECRET=1',
      '.git/config': 'x',
    });
  async function serving(work: (url: string, h: Awaited<ReturnType<typeof start>>) => Promise<void>) {
    const f = files();
    const web = folder({ 'index.html': 'app', 'my file.txt': 'w', 'assets/.pnpm/a.js': '1', '.env': 'SECRET=1' });
    const h = await start({ routes, cors: ['https://friend.example'], web: web.dir, site: site({ name: 'S', url: 'https://s.example', pages, public: f.dir }) });
    try {
      await work(h.url, h);
    } finally {
      await h.close();
      f.remove();
      web.remove();
    }
  }

  it('escapes feed descriptions twice, for readers that draw them as HTML', () =>
    serving(async (url) => {
      const feed = (await ask(url, '/feed.xml')).text;
      assert.ok(feed.includes('<description>&amp;lt;img src=x'), feed);
    }));

  it('cuts a long state between characters', () =>
    serving(async (url) => {
      assert.equal((await ask(url, `/?q=${'a'.repeat(199)}${E('😀')}`)).status, 200);
    }));

  it('finds files whose names are not plain, and none that start with a dot', () =>
    serving(async (url) => {
      for (const path of ['/files/my%20photo.svg', '/files/caf%C3%A9.txt', `/files/${E('créme.txt')}`, '/app/my%20file.txt', '/app/assets/.pnpm/a.js']) assert.equal((await ask(url, path)).status, 200, path);
      for (const path of ['/files/.env', '/files/.git/config', '/files/%2eenv', '/files/%E0%A4']) assert.equal((await ask(url, path)).status, 404, path);
      assert.equal((await ask(url, '/app/.env')).text, 'app');
    }));

  it('keeps the strict policy for HTML among the files', () =>
    serving(async (url) => {
      assert.match((await ask(url, '/files/page.html')).headers['content-security-policy'], /default-src 'none'.*sandbox/);
    }));

  it('serves a file with a tag, and a part of it', () =>
    serving(async (url) => {
      const all = await ask(url, '/files/clip.mp4');
      assert.equal(all.headers['content-type'], 'video/mp4');
      assert.equal(all.headers['accept-ranges'], 'bytes');
      const tag = all.headers['etag'];
      assert.ok(tag);
      assert.equal((await ask(url, '/files/clip.mp4', { headers: { 'if-none-match': tag } })).status, 304);
      const part = async (range: string, more: Record<string, string> = {}) => {
        const r = await ask(url, '/files/clip.mp4', { headers: { range, ...more } });
        return [r.status, r.text, r.headers['content-range']];
      };
      assert.deepEqual(await part('bytes=2-4'), [206, '234', 'bytes 2-4/10']);
      assert.deepEqual(await part('bytes=7-'), [206, '789', 'bytes 7-9/10']);
      assert.deepEqual(await part('bytes=-2'), [206, '89', 'bytes 8-9/10']);
      assert.deepEqual(await part('bytes=8-100'), [206, '89', 'bytes 8-9/10']);
      assert.deepEqual(await part('bytes=10-'), [416, '', 'bytes */10']);
      assert.deepEqual(await part('bytes=0-1,4-5'), [200, '0123456789', undefined]);
      assert.deepEqual(await part('bytes=4-2'), [200, '0123456789', undefined]);
      assert.deepEqual(await part('bytes=0-1', { 'if-range': '"other"' }), [200, '0123456789', undefined]);
    }));

  it('varies by origin when another origin may read', () =>
    serving(async (url) => {
      for (const path of ['/', '/files/clip.mp4']) {
        const reply = await ask(url, path, { headers: { origin: 'https://friend.example' } });
        assert.match(String(reply.headers['vary']), /origin/, path);
        assert.match(String(reply.headers['vary']), /accept-encoding/, path);
      }
    }));

  it('redirects to an address of any letters', () =>
    serving(async (url) => {
      const key = /name="_send" value="([\w-]+)"/.exec((await ask(url, '/')).text)![1]!;
      const reply = await ask(url, '/', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' }, body: `_send=${key}` });
      assert.equal(reply.status, 303);
      assert.equal(reply.headers['location'], '/n%C3%A4st/%E2%82%AC');
    }));

  it('says what an api refused with, when a page asks it', () =>
    serving(async (url, h) => {
      const reply = await ask(url, '/closed');
      assert.equal(reply.status, 409);
      assert.match(reply.text, /Entries are closed/);
      assert.ok(!h.logs.some((line) => line.includes('Entries')));
    }));

  it('draws rows past what a function can be given at once', () => {
    assert.match(out(v.bars(Array.from({ length: 300_000 }, (_, i) => ({ label: 'x', value: i })))), /class="bars"/);
  });
});

describe('a salt replaced while someone reads', () => {
  it('holds up no request', async () => {
    const temp = tempDir();
    const h = await start({ db: temp.db, routes: [route('GET', '/who', { allow: 'anyone' }, (ctx) => ({ v: ctx.visitor }))] });
    const first = (await h.call('GET', '/who', { role: null })).body.v;
    const sqlite = process.getBuiltinModule('node:sqlite');
    const reader = new sqlite.DatabaseSync(temp.db);
    reader.exec('BEGIN');
    reader.prepare('SELECT * FROM lk_visitor').all();
    h.clock.now += 181 * 86_400_000;
    const from = performance.now();
    const second = (await h.call('GET', '/who', { role: null })).body.v;
    const took = performance.now() - from;
    reader.exec('COMMIT');
    reader.close();
    assert.notEqual(second, first);
    assert.ok(took < 1000, `${Math.round(took)} ms`);
    await h.close();
    temp.remove();
  });
});

describe('the script', () => {
  it('uses nothing of a form that a field could be named after', () => {
    // A field's name hides the form's own member of that name. The proof is a run in a browser.
    for (const hidden of [/\.busy\b/, /\.reset\(\)/, /form\.elements/, /dataset\.send/, /form\.getAttribute/, /f\.matches/]) assert.doesNotMatch(CLIENT, hidden);
    assert.ok(Buffer.byteLength(CLIENT) < 6144, `${Buffer.byteLength(CLIENT)} bytes`);
  });
});
