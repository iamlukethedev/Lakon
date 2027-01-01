// What a real site of this kind needs: folders of content, one vote each, filters from data, fuller openings,
// a web app beside the site, forms without scripts.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';

import { createApp, route, t, table, type Config } from '../index.ts';
import { content, markdown, page, readingTime, site, view as v, type Views } from '../site/index.ts';
import { draw } from '../site/document.ts';
import { imageSize } from '../site/images.ts';
import { start, tempDir } from './helpers.ts';

function folder(files: Record<string, string | Buffer>) {
  const temp = tempDir();
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(temp.dir, name)), { recursive: true });
    writeFileSync(join(temp.dir, name), text);
  }
  return { dir: temp.dir, remove: temp.remove };
}

const shape = {
  title: t.text(),
  order: t.number().default(0),
  draft: t.bool().default(false),
  note: t.text().optional(),
  tags: t.list(t.text()).default([]),
  levels: t.list(t.choice('low', 'high')).default([]),
  links: t.list(t.object({ label: t.text(), url: t.text(), rank: t.number().optional(), also: t.list(t.text()).default([]) })).default([]),
};

const read = (front: string) => {
  const f = folder({ 'docs/a.md': `---\n${front}\n---\nbody` });
  try {
    return content(join(f.dir, 'docs'), shape).all()[0]!;
  } finally {
    f.remove();
  }
};

describe('the fields at the top of a file', () => {
  it('reads what people really write there', () => {
    const item = read(
      [
        '# a comment',
        'title: "A \\"quoted\\" title: with a colon" # said',
        "note: 'it''s # not a comment'",
        'order: 3',
        'draft: true',
        'tags: [one, "two, three", \'four\', ]',
        'levels:',
        '- low',
        '- "high"',
        'links:',
        '  - label: Home',
        '    url: https://a.example/x#y',
        '    rank: 2',
        '    also: [a, b]',
        '',
        '  - url: /b',
        '    label: B: and more'.replace(': and more', ''),
      ].join('\n'),
    );
    assert.deepEqual(item, {
      slug: 'a', body: 'body', title: 'A "quoted" title: with a colon', note: "it's # not a comment", order: 3, draft: true,
      tags: ['one', 'two, three', 'four'], levels: ['low', 'high'],
      links: [{ label: 'Home', url: 'https://a.example/x#y', rank: 2, also: ['a', 'b'] }, { url: '/b', label: 'B', rank: null, also: [] }],
    });
    assert.deepEqual([read('title: x\nnote: ~\ntags: []').note, read('title: x\nnote:').note, read('title: x\nnote: null').note], [null, null, null]);
    assert.equal(read('title: 1.10').title, '1.10');
  });

  it('refuses anything else, naming the file and the line, and guesses nothing', () => {
    for (const [front, line, message] of [
      ['title: a: b', 2, /quote/],
      ['title: C #1', 2, /quote/],
      ['title: # nothing', 2, /quote/],
      ['title: x\nnote: |\n  long', 3, /several lines/],
      ['title: x\nnote: >-\n  long', 3, /several lines/],
      ['title: {a: 1}', 2, /quote/],
      ['title: &a x', 2, /quote/],
      ['title: *a', 2, /quote/],
      ['title: "open', 2, /closed/],
      ["title: 'a' b", 2, /after/],
      ['title: "\\q"', 2, /\\q/],
      ['title: x\ntags: a, b', 3, /list/],
      ['title: x\ntags: [a, [b]]', 3, /list/],
      ['title: x\ntags: [a', 3, /closed/],
      ['title: x\ntags: [a,,b]', 3, /empty/],
      ['title: x\ntags:\n\t- a', 4, /tab/],
      ['title: x\ntags:\n  - a\n - b', 5, /set in/],
      ['title: x\ntags:\n  -\n  - b', 4, /after "-"/],
      ['title: x\ntags:\n  - - a', 4, /quote/],
      ['title: x\nnote:\n  deeper: 1', 4, /set in/],
      ['title: x\nlinks:\n  - label: a\n     url: b', 5, /set in/],
      ['title: x\nlinks:\n  - label: a\n    also:\n      - b', 6, /\[a, b\]/],
      ['title: x\nlinks:\n  - label: a\n    label: b', 5, /twice/],
      ['title: x\nlinks:\n  - label: a', 4, /links\.0\.url: Required/],
      ['title: x\nlinks:\n  - label: a\n    url: b\n    size: 3', 6, /size: Unknown field/],
      ['title: x\norder: soon', 3, /order: Enter a number/],
      ['title: x\ndraft: yes', 3, /draft/],
      ['title: x\nlevels: [middle]', 3, /levels\.0: Choose/],
      ['title: x\nnote: [a]', 3, /note/],
      ['title: x\n  note: y', 3, /set in/],
      ['just words', 2, /field: value/],
    ] as const) {
      assert.throws(() => read(front), (error: Error) => error.message.startsWith(`docs/a.md line ${line}: `) && message.test(error.message), `${JSON.stringify(front)}`);
    }
  });

  it('is not slowed by hostile fields', () => {
    for (const front of [`title: x\ntags: [${'"a",'.repeat(50_000)}]`, `title: "${'\\\\'.repeat(100_000)}"`, `title: x${' '.repeat(200_000)}y`, `title: x\ntags:\n${'- a\n'.repeat(9000)}`]) {
      const start_ = performance.now();
      try {
        read(front);
      } catch (error) {
        assert.match((error as Error).message, /Too many|at most/);
      }
      assert.ok(performance.now() - start_ < 1000);
    }
  });
});

describe('folders of content', () => {
  it('takes the path as the slug when asked, and fills the last part of an address with it', async () => {
    const f = folder({
      'docs/start.md': '---\ntitle: Start\n---\n',
      'docs/guides/fire/wood.md': '---\ntitle: Wood\n---\n## Oak\n',
      'docs/guides/index.md': '---\ntitle: Guides\n---\n',
    });
    try {
      assert.deepEqual(content(join(f.dir, 'docs'), shape).all().map((d) => d.slug), ['start']);
      const docs = content(join(f.dir, 'docs'), shape, { deep: true });
      assert.deepEqual(docs.all().map((d) => d.slug), ['guides/fire/wood', 'guides/index', 'start']);
      const made = site({
        name: 'S',
        url: 'https://s.example',
        content: [docs],
        pages: [
          page({ path: '/docs/{*slug}', title: (d) => d.doc.title, load: (ctx) => ({ doc: ctx.found(docs.all().find((d) => d.slug === ctx.params.slug)) }), render: (d) => v.text(d.doc.title, { style: 'title' }), paths: () => docs.all().map((d) => ({ params: { slug: d.slug }, title: d.title })) }),
          page({ path: '/docs/about', title: 'About', render: () => v.text('the about page') }),
        ],
      });
      const h = await start({ site: made });
      const get = async (path: string) => {
        const reply = await fetch(h.url + path);
        return { status: reply.status, text: await reply.text() };
      };
      assert.match((await get('/docs/guides/fire/wood')).text, /<h1[^>]*>Wood/);
      assert.match((await get('/docs/about')).text, /the about page/);
      for (const path of ['/docs', '/docs/', '/docs/guides/', '/docs/guides%2Findex', '/docs/guides//index', '/docs/guides/fire', '/docs/%2e%2e/start']) assert.equal((await get(path)).status, 404, path);
      assert.ok((await get('/sitemap.xml')).text.includes('<loc>https://s.example/docs/guides/fire/wood</loc>'));
      assert.match((await get('/llms.txt')).text, /^# S\n[\s\S]*- \[Wood\]\(https:\/\/s\.example\/docs\/guides\/fire\/wood\)/);
      await h.close();
    } finally {
      f.remove();
    }
  });

  it('refuses a folder or file whose name cannot be in an address', () => {
    for (const name of ['docs/A b/x.md', 'docs/a/b c.md', 'docs/a.b/x.md']) {
      const f = folder({ [name]: '---\ntitle: x\n---\n' });
      try {
        assert.throws(() => content(join(f.dir, 'docs'), shape, { deep: true }).all(), /docs\/.*name/);
      } finally {
        f.remove();
      }
    }
  });

  it('counts the minutes to read', () => {
    assert.equal(readingTime(''), 1);
    assert.equal(readingTime('word '.repeat(200)), 1);
    assert.equal(readingTime('word '.repeat(201)), 2);
    assert.equal(readingTime('## ** - | --- |\n'.repeat(500)), 1);
    assert.equal(readingTime('word '.repeat(1000)), 5);
  });
});

const votes = table('votes', { item: t.text(), by: t.text() });
const voting = [
  route('POST', '/vote/{item}', { allow: 'anyone' }, (ctx) => {
    if (!ctx.list(votes).some((l) => l.item === ctx.params.item && l.by === ctx.visitor)) ctx.add(votes, { item: ctx.params.item, by: ctx.visitor });
  }),
  route('GET', '/who', { allow: 'anyone' }, (ctx) => ({ visitor: ctx.visitor })),
  route('POST', '/early', { allow: 'anyone', before: (ctx) => void ctx.require(ctx.visitor.length > 0, 'none') }, (ctx) => ({ visitor: ctx.visitor })),
  route('GET', '/mine', { allow: 'signedIn' }, (ctx) => ({ visitor: ctx.visitor })),
];
const DAY = 86_400_000;

describe('a visitor', () => {
  const who = async (h: Awaited<ReturnType<typeof start>>, headers: Record<string, string> = {}) =>
    (await h.call('GET', '/who', { role: null, headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux) Firefox/130.0', ...headers } })).body.visitor as string;

  it('is the same text for the same address and browser, and another for others', async () => {
    const h = await start({ tables: [votes], routes: voting });
    const one = await who(h);
    assert.match(one, /^[\w-]{32}$/);
    assert.equal(await who(h), one);
    // A browser's update is not a new visitor.
    assert.equal(await who(h, { 'user-agent': 'Mozilla/5.0 (X11; Linux) Firefox/131.0' }), one);
    assert.notEqual(await who(h, { 'user-agent': 'Mozilla/5.0 (Macintosh) Safari/605' }), one);
    // Not believed unless the server is told there is a proxy.
    assert.equal(await who(h, { 'x-forwarded-for': '203.0.113.9' }), one);
    assert.equal((await h.call('POST', '/early', { role: null, headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux) Firefox/130.0' } })).body.visitor, one);
    assert.equal((await h.call('GET', '/mine')).status, 500);
    assert.ok(h.logs.some((line) => line.includes('allow anyone')));
    for (let i = 0; i < 3; i++) await h.call('POST', '/vote/a', { role: null });
    assert.equal(h.app.data((d) => d.list(votes)).length, 1);
    await h.close();
    const proxied = await start({ tables: [votes], routes: voting, trustProxy: true });
    assert.notEqual(await who(proxied, { 'x-forwarded-for': '203.0.113.9' }), await who(proxied, { 'x-forwarded-for': '203.0.113.10' }));
    await proxied.close();
  });

  it('holds while the salt does, outlives a restart, and cannot be made from the database alone', async () => {
    const temp = tempDir();
    const config = { db: temp.db, tables: [votes], routes: voting };
    const first = await start(config);
    const one = await who(first);
    first.clock.now += 179 * DAY;
    assert.equal(await who(first), one);
    await first.close();
    const second = await start(config);
    second.clock.now = first.clock.now;
    assert.equal(await who(second), one);
    second.clock.now += 2 * DAY;
    assert.notEqual(await who(second), one);
    await second.close();
    // The same database under another secret gives another text.
    const other = await start({ ...config, auth: { secret: 'another-secret-another-secret-another!' } });
    other.clock.now = first.clock.now;
    assert.notEqual(await who(other), one);
    await other.close();
    const bytes = Buffer.concat([readFileSync(temp.db)]);
    assert.ok(!bytes.includes('127.0.0.1') && !bytes.includes('Firefox'));
    temp.remove();
  });

  it('says so when there is no secret to make it with', async () => {
    const saved = process.env.LAKON_SECRET;
    delete process.env.LAKON_SECRET;
    const h = await start({ routes: voting, tables: [votes], auth: () => null });
    assert.equal((await h.call('GET', '/who', { role: null })).status, 500);
    assert.ok(h.logs.some((line) => line.includes('LAKON_SECRET')));
    await h.close();
    if (saved !== undefined) process.env.LAKON_SECRET = saved;
  });

  it('is never given to a page', async () => {
    const h = await start({ routes: voting, tables: [votes], site: site({ name: 'S', pages: [page({ path: '/', title: 'x', load: (ctx) => ctx.api('/who'), render: (d: any) => v.text(d.visitor) })] }) });
    const reply = await fetch(h.url);
    assert.equal(reply.status, 500);
    assert.ok(h.logs.some((line) => line.includes('visitor')));
    await h.close();
    // Nor in what runs before the api.
    const early = [route('GET', '/who', { allow: 'anyone', before: (ctx) => void ctx.require(ctx.visitor !== 'x', 'no') }, () => [])];
    const b = await start({ routes: early, site: site({ name: 'S', pages: [page({ path: '/', title: 'x', load: (ctx) => ctx.api('/who'), render: () => v.text('x') })] }) });
    assert.equal((await fetch(b.url)).status, 500);
    assert.ok(b.logs.some((line) => line.includes('visitor')));
    await b.close();
  });

  it('leaves no old salt behind when it is replaced', async () => {
    const temp = tempDir();
    const h = await start({ db: temp.db, tables: [votes], routes: voting });
    await h.call('GET', '/who', { role: null });
    const sqlite = process.getBuiltinModule('node:sqlite');
    const db = new sqlite.DatabaseSync(temp.db);
    const { salt } = db.prepare('SELECT salt FROM lk_visitor').get() as { salt: string };
    db.close();
    h.clock.now += 181 * DAY;
    await h.call('GET', '/who', { role: null });
    for (const file of [temp.db, `${temp.db}-wal`]) assert.ok(!(existsSync(file) && readFileSync(file).includes(salt)), file);
    await h.close();
    temp.remove();
  });
});

describe('reloading while working on a site', () => {
  it('tells the browser in dev mode when the content or the server has changed, and only there', async () => {
    const f = folder({ 'docs/a.md': '---\ntitle: one\n---\n' });
    const docs = content(join(f.dir, 'docs'), shape);
    const made = () => site({ name: 'S', content: [docs], pages: [page({ path: '/', title: 'x', render: () => v.text(docs.all()[0]!.title) })] });
    const dev = await start({ auth: { dev: true }, site: made() });
    const version = async (h: { url: string }) => (await fetch(`${h.url}/_site/version`)).text();
    const script = /<script src="(\/_site\/site-[\w-]+\.js)" defer><\/script><script src="(\/_site\/site-[\w-]+\.js)\?v=[\d.]+"/.exec(await (await fetch(dev.url)).text())![2]!;
    assert.match(await (await fetch(dev.url + script)).text(), /location\.reload/);
    const first = await version(dev);
    assert.equal(await version(dev), first);
    // The script compares with what its page was drawn by, so a restart before its first look is seen too.
    const drawn = async () => /\?v=([\d.]+)"/.exec(await (await fetch(dev.url)).text())?.[1];
    assert.equal(await drawn(), first);
    assert.match(await (await fetch(dev.url + script)).text(), /document\.currentScript\.src/);
    writeFileSync(join(f.dir, 'docs/a.md'), '---\ntitle: two, longer\n---\n');
    dev.clock.now += 1000;
    assert.notEqual(await version(dev), first);
    // A kept page is drawn again, or it would reload for ever.
    assert.equal(await drawn(), await version(dev));
    const again = await start({ auth: { dev: true }, site: made() });
    assert.notEqual(await version(again), await version(dev));
    await again.close();
    await dev.close();
    const live = await start({ site: made() });
    assert.equal((await fetch(`${live.url}/_site/version`)).status, 404);
    assert.equal(count(await (await fetch(live.url)).text(), /<script/g), 1);
    await live.close();
    f.remove();
  });
});

const out = (views: Views, spec = {}, values = {}) => draw(views, { path: '/r', title: 'R', spec, values }).html;
const count = (text: string, part: RegExp) => (text.match(part) ?? []).length;

describe('views for a real site', () => {
  const topics = Array.from({ length: 30 }, (_, i) => `topic ${i + 1}`);
  const spec = { kind: { default: null } };

  it('shows the first dozen choices from data, the rest behind a disclosure, the chosen one always', () => {
    const page_ = out(v.select('kind', 'Topic', [...topics, 'topic 1', '', '<b>']), spec, { kind: null });
    const [shown, rest] = page_.split('<details');
    assert.equal(count(shown!, /class="chip"/g), 13);
    assert.match(rest!, /<summary class="chip">19 more<\/summary>/);
    assert.ok(page_.includes('&lt;b&gt;') && !page_.includes('<b>'));
    const chosen = out(v.select('kind', 'Topic', topics), spec, { kind: 'topic 25' }).split('<details')[0]!;
    assert.match(chosen, /aria-current="true">topic 25</);
    assert.equal(count(chosen, /class="chip"/g), 13);
    // One the data no longer has can still be seen, and left.
    assert.match(out(v.select('kind', 'Topic', topics), spec, { kind: 'gone' }).split('<details')[0]!, /aria-current="true">gone</);
    assert.ok(!out(v.select('kind', 'Topic', topics.slice(0, 12)), spec, { kind: null }).includes('<details'));
  });

  it('sets out what a hero holds, centred when a picture has little to say', () => {
    const full = out(v.hero('A long title about many things that matter', 'And a line under it that goes on long enough to want its own column beside the picture.', [
      v.button('Go', { go: '/x' }), v.badge('New'), v.image('/files/a.svg', 'A'), v.search('q', 'Search'), v.stat('Recipes', 3), v.stat('Cooks', 4),
    ]), { q: { default: '' } }, { q: '' });
    assert.match(full, /<header class="hero split">/);
    const order = ['class="badge', '<h1', 'class="lead"', 'role="search"', 'class="button"', 'class="stats"', 'class="hero-art"'].map((part) => full.indexOf(part));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    assert.ok(order.every((at) => at >= 0), String(order));
    assert.match(out(v.hero('Docs', 'All of it.', [v.image('/a.svg', 'A')])), /<header class="hero centred">[\s\S]*<img[\s\S]*<h1/);
    assert.match(out(v.hero('A long title about many things that matter here', 'And a line under it that goes on long enough to want a column.', [v.image('/a.svg', '', { round: true, small: true })])), /hero centred/);
    assert.match(out(v.hero('Docs', 'All of it.')), /<header class="hero">/);
  });

  it('gives a section a line and a way to see all', () => {
    const page_ = out(v.section('Newest', [v.text('x')], { line: 'Just in', go: '/all' }));
    assert.match(page_, /<h2 class="t-section">Newest<\/h2><p class="muted">Just in<\/p>/);
    assert.match(page_, /<a class="link" href="\/all">See all<span class="hidden"> of Newest<\/span><svg/);
  });

  it('clamps text, sets a small round picture by words, and links what comes before and after', () => {
    assert.match(out(v.text('long', { clamp: 2 })), /<p class="clamp c2">long<\/p>/);
    assert.match(out(v.text('long', { clamp: 99 })), /clamp c6/);
    const row = out([v.row([v.image('/a.svg', '', { round: true, small: true }), v.text('Nia')]), v.image('/b.svg', 'B'), v.image('/c.svg', 'C'), v.image('/d.svg', 'D')]);
    assert.match(row, /<img class="picture round small" src="\/a\.svg" alt="" width="400" height="400"/);
    assert.equal(count(row, /loading="lazy"/g), 1);
    const pager = out(v.pager({ label: 'Before', href: '/a' }, { label: '<After>', href: '/b' }));
    assert.match(pager, /<nav class="pager" aria-label="More"><a class="previous" href="\/a" rel="prev"><span>Previous<\/span> Before<\/a><a class="next" href="\/b" rel="next"><span>Next<\/span> &lt;After&gt;<\/a><\/nav>/);
    assert.equal(out(v.pager(null, null)), '<h1 class="hidden">R</h1>');
  });

  it('gives pictures in markdown their size when the file is known', () => {
    const sizes = (url: string): [number, number] | undefined => (url === '/files/a.png' ? [40, 30] : undefined);
    assert.match(String(markdown('![a](/files/a.png) ![b](/other.png)', 2, sizes)), /src="\/files\/a\.png" alt="a" width="40" height="30"[\s\S]*src="\/other\.png" alt="b" loading/);
    assert.ok(!String(markdown('![a](/files/a.png) ![b](/other.png)', 2)).includes('width'));
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000001900000012c0806000000', 'hex');
    assert.deepEqual(imageSize(png), [400, 300]);
    assert.deepEqual(imageSize(Buffer.from('47494638396120001000', 'hex')), [32, 16]);
    assert.deepEqual(imageSize(Buffer.from('ffd8ffe000044a46ffc0000b080064012c03011100ffd9', 'hex')), [300, 100]);
    assert.deepEqual(imageSize(Buffer.from('<?xml version="1.0"?><svg xmlns="x" viewBox="0 0 800 500">')), [800, 500]);
    assert.deepEqual(imageSize(Buffer.from('<svg width="24px" height="12" viewBox="0 0 800 500">')), [24, 12]);
    const webp = Buffer.alloc(30);
    webp.write('RIFF', 0);
    webp.write('WEBPVP8X', 8);
    webp.writeUIntLE(639, 24, 3);
    webp.writeUIntLE(479, 27, 3);
    assert.deepEqual(imageSize(webp), [640, 480]);
    for (const bad of ['', 'ffd8ffff', '89504e47', 'ffd8ffe00000', 'ffd8' + 'ffe00002'.repeat(10)]) assert.equal(imageSize(Buffer.from(bad, 'hex')), undefined, bad);
    assert.equal(imageSize(Buffer.from('<svg width="100%">')), undefined);
  });
});

const notes = table('notes', { text: t.text().max(20), stars: t.number().optional(), news: t.bool().default(false) });
const writing = [
  route('POST', '/notes', { allow: 'anyone', input: { text: t.text().max(20), stars: t.number().optional(), news: t.bool() } }, (ctx) => ctx.add(notes, ctx.inputs)),
  route('POST', '/mine', { allow: 'signedIn' }, () => true),
  route('POST', '/who', { allow: 'anyone' }, (ctx) => ({ role: ctx.user.role })),
];
const forms = () =>
  page({
    path: '/n',
    title: 'Notes',
    render: () => [
      v.form('Add', { send: '/notes', toast: 'Added.' }, [
        { name: 'text', type: 'text', label: 'Note', required: true },
        { name: 'stars', type: 'number', label: 'Stars' },
        { name: 'news', type: 'bool', label: 'News' },
      ]),
      v.button('Who', { send: '/who', toast: 'You.' }),
      v.button('Mine', { send: '/mine' }),
      v.button('Away', { send: '/who', body: {}, go: '/away' }),
      v.button('Sure', { send: '/who', confirm: 'Sure?' }),
      v.button('Change', { send: '/notes', method: 'DELETE' }),
    ],
  });

describe('forms and buttons without scripts', () => {
  async function posting(work: (post: (body: Record<string, string>, headers?: Record<string, string>, path?: string) => Promise<Response>, h: Awaited<ReturnType<typeof start>>, keys: string[], html: string) => Promise<void>, config: Partial<Config> = {}) {
    const h = await start({ tables: [notes], routes: writing, site: site({ name: 'S', pages: [forms()] }), ...config });
    const html = await (await fetch(`${h.url}/n`)).text();
    const keys = [...html.matchAll(/name="_send" value="([\w-]+)"/g)].map((m) => m[1]!);
    const post = (body: Record<string, string>, headers: Record<string, string> = {}, path = '/n') =>
      fetch(h.url + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', ...headers }, body: new URLSearchParams(body).toString() });
    try {
      await work(post, h, keys, html);
    } finally {
      await h.close();
    }
  }

  it('makes the same call as the script, then shows the page again with what the form says', () =>
    posting(async (post, h, keys, html) => {
      // The form, and the buttons that only post: not one that asks first, nor one that deletes.
      assert.equal(keys.length, 4);
      assert.equal(count(html, /<noscript>/g), 2);
      const reply = await post({ _send: keys[0]!, text: 'hello', stars: '4' });
      assert.equal(reply.status, 303);
      const to = reply.headers.get('location')!;
      assert.equal(to, `/n?_sent=${keys[0]}`);
      assert.deepEqual(h.app.data((d) => d.list(notes)).map((n) => [n.text, n.stars, n.news]), [['hello', 4, false]]);
      const after = await fetch(h.url + to);
      assert.match(await after.text(), /<p class="said" role="status">Added\.<\/p>/);
      // Words in the address are never shown.
      assert.ok(!(await (await fetch(`${h.url}/n?_sent=<b>evil`)).text()).includes('evil'));
      assert.ok(!(await (await fetch(`${h.url}/n`)).text()).includes('>Added.<'));
      await post({ _send: keys[0]!, text: 'on', news: 'on' });
      assert.equal(h.app.data((d) => d.list(notes))[1]!.news, true);
      assert.equal((await post({ _send: keys[3]! })).headers.get('location'), '/away');
    }));

  it('keeps what was typed and says what is wrong, when refused', () =>
    posting(async (post, h, keys) => {
      const reply = await post({ _send: keys[0]!, text: 'x'.repeat(21), stars: 'many' });
      assert.equal(reply.status, 400);
      assert.equal(reply.headers.get('cache-control'), 'no-store');
      const html = await reply.text();
      assert.match(html, /value="xxxxxxxxxxxxxxxxxxxxx"/);
      assert.match(html, /aria-invalid="true"/);
      assert.match(html, /Use at most 20 characters/);
      assert.match(html, /class="said danger" role="status">Check the form/);
      assert.equal(h.app.data((d) => d.list(notes)).length, 0);
    }));

  it('refuses what did not come from its own page, and is never signed in', () =>
    posting(async (post, h, keys) => {
      for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' }] as Record<string, string>[]) {
        assert.equal((await post({ _send: keys[1]! }, headers)).status, 403);
      }
      const bare = await fetch(`${h.url}/n`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `_send=${keys[1]}` });
      assert.equal(bare.status, 403);
      assert.equal((await post({ _send: keys[2]! }, { cookie: 'lakon=x', 'x-lakon-client': 'web', 'x-user': 'a', 'x-role': 'admin' })).status, 401);
      assert.equal((await post({ _send: 'nothing' })).status, 400);
      assert.equal((await post({ _send: keys[1]!, text: 'x'.repeat(20_000) })).status, 413);
      assert.equal((await post({ _send: keys[1]! }, {}, '/elsewhere')).status, 404);
      // Apis do not take this kind of body.
      assert.equal((await post({ text: 'a' }, {}, '/_api/notes')).status, 400);
      assert.equal(h.app.data((d) => d.list(notes)).length, 0);
    }));

  it('is limited like any other write by a caller nobody knows', () =>
    posting(
      async (post, _h, keys) => {
        for (let i = 0; i < 2; i++) assert.equal((await post({ _send: keys[1]! })).status, 303);
        const third = await post({ _send: keys[1]! });
        assert.equal(third.status, 429);
        assert.ok(third.headers.get('retry-after'));
        assert.match(await third.text(), /Too many/);
      },
      { openWrites: { perAddress: [2, 60] } },
    ));
});

describe('a site and a web app in one server', () => {
  const get = (url: string, path: string) =>
    new Promise<{ status: number; headers: Record<string, any>; text: string }>((done) => {
      const { hostname, port } = new URL(url);
      request({ host: hostname, port, path }, (response) => {
        let text = '';
        response.on('data', (chunk) => (text += chunk));
        response.on('end', () => done({ status: response.statusCode!, headers: response.headers, text }));
      }).end();
    });

  it('has the site at / and the app under /app', async () => {
    const f = folder({ 'index.html': '<script src="/app/_expo/a.js"></script>the app', '_expo/a.js': 'js' });
    const h = await start({ web: f.dir, site: site({ name: 'S', pages: [page({ path: '/', title: 'Home', render: () => v.text('the site') })] }) });
    assert.match((await get(h.url, '/')).text, /the site/);
    for (const path of ['/app/', '/app/tickets', '/app/ticket-detail/5?x=1']) assert.match((await get(h.url, path)).text, /the app/, path);
    assert.equal((await get(h.url, '/app/_expo/a.js')).text, 'js');
    const bare = await get(h.url, '/app?x=1');
    assert.equal(bare.status, 308);
    assert.equal(bare.headers.location, '/app/?x=1');
    assert.equal((await get(h.url, '/app/_expo/missing.js')).status, 404);
    for (const path of ['/tickets', '/_expo/a.js', '/index.html', '/apple']) {
      const reply = await get(h.url, path);
      assert.equal(reply.status, 404, path);
      assert.match(reply.text, /Page not found/);
    }
    assert.ok(!h.logs.some((line) => line.includes('baseUrl')));
    await h.close();
    f.remove();
  });

  it('says when the web app was built for the wrong place, and keeps /app for the app', async () => {
    const f = folder({ 'index.html': '<script src="/_expo/a.js"></script>' });
    const h = await start({ web: f.dir, site: site({ name: 'S', pages: [] }) });
    assert.ok(h.logs.some((line) => line.includes('baseUrl')));
    await h.close();
    f.remove();
    const temp = tempDir();
    assert.throws(() => createApp({ db: temp.db, auth: { dev: true }, site: site({ name: 'S', pages: [page({ path: '/app/x', title: 'x', render: () => v.text('x') })] }) }), /reserved/);
    temp.remove();
  });
});

describe('a project that no longer has a site', () => {
  it('has the triggers taken away, and a site that comes back, or is still running, sees every change', async () => {
    const items = table('items', { name: t.text() });
    const routes = [route('GET', '/items', { allow: 'anyone' }, (ctx) => ctx.list(items))];
    const temp = tempDir();
    const pages = [page({ path: '/', title: 'x', load: (ctx) => ctx.api<{ name: string }[]>('/items'), render: (d) => d.map((i) => v.text(i.name)) })];
    const config = { db: temp.db, tables: [items], routes };
    const withSite = await start({ ...config, site: site({ name: 'S', pages }) });
    const text = async () => (await fetch(withSite.url)).text();
    await text();
    const plain = await start(config);
    plain.app.data((d) => d.add(items, { name: 'added while without' }));
    assert.match(await text(), /added while without/);
    // Put back by the running site, so the next change is seen too.
    plain.app.data((d) => d.add(items, { name: 'second' }));
    assert.match(await text(), /second/);
    await plain.close();
    await withSite.close();
    const last = createApp({ ...config, db: temp.db, auth: { dev: true } });
    last.data((d) => d.add(items, { name: 'third' }));
    await last.close();
    const sqlite = process.getBuiltinModule('node:sqlite');
    const db = new sqlite.DatabaseSync(temp.db);
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE (type = 'trigger' AND name LIKE 'lk!_v!_%' ESCAPE '!') OR name = 'lk_site_versions'").all(), []);
    db.close();
    temp.remove();
  });
});
