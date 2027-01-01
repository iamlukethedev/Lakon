// A site on the API's own server: pages written by hand, as the compiler would write them.
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

import { route, t, table, type Config } from '../index.ts';
import { content, page, site, view as v, type SiteOptions } from '../site/index.ts';
import { start, tempDir } from './helpers.ts';

const recipes = table('recipes', { slug: t.text(), title: t.text(), course: t.choice('soup', 'main'), likes: t.number().default(0), added: t.date() });
const notes = table('notes', { text: t.text() });

const routes = [
  route('GET', '/recipes', { allow: 'anyone', input: { course: t.choice('soup', 'main').optional() } }, (ctx) =>
    ctx.list(recipes).filter((r) => !ctx.inputs.course || r.course === ctx.inputs.course),
  ),
  route('GET', '/recipes/{slug}', { allow: 'anyone' }, (ctx) => {
    const found = ctx.list(recipes).find((r) => r.slug === ctx.params.slug);
    return found ?? ctx.fail('Not found', 404);
  }),
  route('POST', '/recipes/{id}/like', { allow: 'anyone' }, (ctx) => {
    const recipe = ctx.load(recipes, ctx.params.id);
    ctx.set(recipes, recipe, { likes: recipe.likes + 1 });
  }),
  route('POST', '/notes', { allow: 'anyone', input: { text: t.text() } }, (ctx) => ctx.add(notes, { text: ctx.inputs.text })),
  route('GET', '/notes', { allow: 'signedIn' }, (ctx) => ctx.list(notes)),
  route('GET', '/since', { allow: 'anyone' }, (ctx) => ({ today: ctx.today })),
];

type Recipe = { id: string; slug: string; title: string; likes: number; added: string };

/** How often each page was drawn, to tell a kept one from a drawn one. */
const drawn: Record<string, number> = {};
const counted = (name: string) => (drawn[name] = (drawn[name] ?? 0) + 1);

function pages() {
  return [
    page({
      path: '/',
      title: 'Home',
      about: 'All about "soup" & more',
      load: (ctx) => ({ all: ctx.api<Recipe[]>('/recipes') }),
      render: ({ all }) => (counted('home'), v.section('Newest', v.list(all, { go: (r) => `/recipes/${r.slug}` }, (r) => [v.text(r.title, { style: 'heading' }), v.text(`${r.likes} likes`)]))),
    }),
    page({
      path: '/recipes',
      title: 'Recipes',
      state: { course: { default: null, choices: ['soup', 'main'] }, q: { default: '' } },
      load: (ctx) => ({ found: ctx.api<Recipe[]>(`/recipes${ctx.state.course ? `?course=${ctx.state.course}` : ''}`).filter((r) => r.title.toLowerCase().includes(String(ctx.state.q).toLowerCase())) }),
      render: ({ found }) => (counted('list'), [v.text('Recipes', { style: 'title' }), v.search('q', 'Search'), v.select('course', 'Course'), v.list(found, {}, (r) => v.text(r.title))]),
    }),
    page({
      path: '/recipes/{slug}',
      title: (d: { recipe: Recipe }) => d.recipe.title,
      load: (ctx) => ({ recipe: ctx.api<Recipe>(`/recipes/${encodeURIComponent(ctx.params.slug!)}`) }),
      render: ({ recipe }) => (counted('one'), [v.text(recipe.title, { style: 'title' }), v.button('Like', { send: `/recipes/${recipe.id}/like` })]),
      paths: (ctx) => ctx.api<Recipe[]>('/recipes').map((r) => ({ params: { slug: r.slug }, title: r.title, date: r.added, summary: `${r.title} <&>` })),
    }),
    page({
      path: '/clock',
      title: 'Clock',
      load: (ctx) => ({ now: ctx.now }),
      render: (d) => (counted('clock'), v.text(d.now)),
    }),
    page({
      path: '/day',
      title: 'Day',
      load: (ctx) => ctx.api<{ today: string }>('/since'),
      render: (d) => (counted('day'), v.text(d.today)),
    }),
    page({
      path: '/nobody',
      title: 'Nobody',
      load: (ctx) => ({ one: ctx.found(null as string | null) }),
      render: (d) => v.text(d.one),
    }),
    page({ path: '/private', title: 'P', load: (ctx) => ({ all: ctx.api('/notes') }), render: () => v.text('never') }),
    page({ path: '/broken', title: 'B', render: () => { throw new Error('secret detail'); } }),
  ];
}

async function serving(work: (app: Awaited<ReturnType<typeof open>>) => Promise<void>, options: Partial<SiteOptions> = {}, config: Partial<Config> = {}) {
  const app = await open(options, config);
  try {
    await work(app);
  } finally {
    await app.h.close();
  }
}

async function open(options: Partial<SiteOptions>, config: Partial<Config>) {
  for (const key of Object.keys(drawn)) delete drawn[key];
  const made = site({ name: 'Salt', url: 'https://salt.example', menu: [{ label: 'Recipes', href: '/recipes' }], footer: 'By cooks', pages: pages(), ...options });
  const h = await start({ tables: [recipes, notes], routes, site: made, ...config });
  const [soup] = h.app.data((d) => [
    d.add(recipes, { slug: 'soup', title: 'Smoked soup', course: 'soup', likes: 0, added: '2026-04-01' }),
    d.add(recipes, { slug: 'ribs', title: 'Ribs', course: 'main', likes: 0, added: '2026-04-02' }),
  ]);
  const get = (path: string, headers: Record<string, string> = {}, method = 'GET') => {
    const { hostname, port } = new URL(h.url);
    return new Promise<{ status: number; headers: Record<string, any>; body: Buffer; text: string }>((done, fail) => {
      request({ host: hostname, port, path, method, headers }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const body = Buffer.concat(chunks);
          done({ status: response.statusCode!, headers: response.headers, body, text: body.toString() });
        });
      }).on('error', fail).end();
    });
  };
  return { h, get, soup: soup! };
}

describe('serving a site', () => {
  it('draws the whole page in the first reply, with what search engines and readers need', () =>
    serving(async ({ get }) => {
      const reply = await get('/');
      assert.equal(reply.status, 200);
      assert.equal(reply.headers['content-type'], 'text/html; charset=utf-8');
      for (const part of [
        '<!doctype html><html lang="en">', '<title>Home · Salt</title>', 'name="description" content="All about &quot;soup&quot; &amp; more"',
        '<link rel="canonical" href="https://salt.example/">', 'property="og:title" content="Home"', 'name="twitter:card"',
        '<a class="skip" href="#main">', '<header class="top">', '<nav aria-label="Main">', '<main id="main"', '<footer>', 'Smoked soup', 'By cooks',
        '<a class="cover" href="/recipes/soup">Smoked soup</a>',
      ]) assert.ok(reply.text.includes(part), part);
      assert.equal(reply.text.match(/<h1/g)!.length, 1);
      assert.ok(!/ style=|<style|<script(?![^>]* src=)/.test(reply.text));
      const policy = reply.headers['content-security-policy'];
      assert.match(policy, /default-src 'none'/);
      assert.match(policy, /script-src 'self'/);
      assert.ok(!policy.includes('unsafe'));
      assert.equal(reply.headers['x-content-type-options'], 'nosniff');
      assert.equal(reply.headers['x-frame-options'], 'DENY');
    }));

  it('serves one stylesheet and one script under names that hold their content', () =>
    serving(async ({ get }) => {
      const { text } = await get('/');
      const css = /href="(\/_site\/site-[\w-]+\.css)"/.exec(text)![1]!;
      const js = /src="(\/_site\/site-[\w-]+\.js)"/.exec(text)![1]!;
      for (const [path, type] of [[css, 'text/css; charset=utf-8'], [js, 'text/javascript; charset=utf-8']] as const) {
        const reply = await get(path, { 'accept-encoding': 'br' });
        assert.equal(reply.headers['content-type'], type);
        assert.equal(reply.headers['cache-control'], 'public, max-age=31536000, immutable');
        assert.equal(reply.headers['content-encoding'], 'br');
        assert.ok(brotliDecompressSync(reply.body).length > 1000);
      }
      const script = (await get(js)).text;
      new Function(script);
      assert.ok(Buffer.byteLength(script) <= 6144, `${Buffer.byteLength(script)} bytes of script`);
      assert.equal((await get('/_site/site-nothing.css')).status, 404);
    }));

  it('keeps state in the address, and reads it forgivingly', () =>
    serving(async ({ get }) => {
      const soups = (await get('/recipes?course=soup')).text;
      assert.ok(soups.includes('Smoked soup') && !soups.includes('>Ribs<'));
      assert.match(soups, /href="\/recipes\?course=soup" aria-current="true">Soup/);
      const found = (await get('/recipes?q=rib&course=nonsense&extra=1')).text;
      assert.ok(found.includes('>Ribs<') && !found.includes('Smoked soup'));
      assert.match(found, /value="rib"/);
      assert.equal((await get('/recipes?q=%')).status, 200);
      const long = (await get(`/recipes?q=${'a'.repeat(3000)}`)).text;
      assert.ok(!long.includes('a'.repeat(201)));
    }));

  it('says "not found" in its own look, with 404', () =>
    serving(async ({ get, h }) => {
      for (const path of ['/nothing', '/recipes/absent', '/nobody', '/recipes/soup/more', '/recipes/%', '/_site/x', '/recipes/']) {
        const reply = await get(path);
        assert.equal(reply.status, 404, path);
        if (path !== '/_site/x') assert.match(reply.text, /<header class="top">[\s\S]*Page not found/, path);
      }
      assert.equal((await get('/nothing')).headers['cache-control'], 'no-store');
      // A page that asks for what `anyone` may not read is a fault of the site, said without detail.
      for (const path of ['/broken', '/private']) {
        const reply = await get(path);
        assert.equal(reply.status, 500, path);
        assert.match(reply.text, /<header class="top">[\s\S]*Something went wrong/);
        assert.ok(!reply.text.includes('secret detail') && !reply.text.includes('never'));
      }
      assert.ok(h.logs.some((line) => line.includes('secret detail')));
      const post = await get('/recipes', {}, 'POST');
      assert.equal(post.status, 405);
      assert.equal(post.headers.allow, 'GET, HEAD, POST');
      assert.equal((await get('/nothing', {}, 'POST')).status, 404);
      // The apis are where they were.
      assert.equal((await get('/_api/recipes')).headers['content-type'], 'application/json; charset=utf-8');
      assert.equal((await get('/_api/nothing')).text, '{"error":"Not found"}');
      assert.equal((await get('/_health')).text, '{"ok":true}');
    }));

  it('makes a sitemap, a feed and robots.txt', () =>
    serving(async ({ get }) => {
      const map = await get('/sitemap.xml');
      assert.equal(map.headers['content-type'], 'application/xml; charset=utf-8');
      for (const path of ['/', '/recipes', '/recipes/soup', '/recipes/ribs', '/clock']) assert.ok(map.text.includes(`<loc>https://salt.example${path}</loc>`), path);
      assert.ok(!map.text.includes('{'));
      const feed = await get('/feed.xml');
      assert.equal(feed.headers['content-type'], 'application/rss+xml; charset=utf-8');
      assert.match(feed.text, /<item><title>Ribs<\/title><link>https:\/\/salt\.example\/recipes\/ribs<\/link>[\s\S]*<title>Smoked soup/);
      assert.ok(feed.text.includes('Ribs &amp;lt;&amp;amp;&amp;gt;') && feed.text.includes('Thu, 02 Apr 2026'));
      assert.equal((await get('/robots.txt')).text, 'User-agent: *\nAllow: /\nSitemap: https://salt.example/sitemap.xml\n');
      assert.match((await get('/')).text, /type="application\/rss\+xml"/);
    }));

  it('leaves out full addresses when it is not told its own, whatever the request says', () =>
    serving(
      async ({ get }) => {
        const reply = await get('/', { host: 'evil.example' });
        assert.ok(!reply.text.includes('evil.example') && !reply.text.includes('canonical'));
        assert.equal((await get('/sitemap.xml')).status, 404);
        assert.equal((await get('/robots.txt')).text, 'User-agent: *\nAllow: /\n');
      },
      { url: undefined },
    ));

  it('takes LAKON_SITE_URL over the address the site gives, when it is set and not empty', async () => {
    const was = process.env.LAKON_SITE_URL;
    try {
      for (const [set, used] of [['https://other.example', 'https://other.example'], ['', 'https://salt.example']]) {
        process.env.LAKON_SITE_URL = set;
        await serving(async ({ get }) => assert.ok((await get('/')).text.includes(`rel="canonical" href="${used}/"`), used));
      }
    } finally {
      if (was === undefined) delete process.env.LAKON_SITE_URL;
      else process.env.LAKON_SITE_URL = was;
    }
  });
});

describe('kept pages', () => {
  it('draws once, until a table the page read changes', () =>
    serving(async ({ get, h, soup }) => {
      await get('/');
      await get('/');
      await get('/?utm=1');
      assert.equal(drawn.home, 1);
      // A table the page did not read.
      h.app.data((d) => d.add(notes, { text: 'x' }));
      await get('/');
      assert.equal(drawn.home, 1);
      assert.equal((await h.call('POST', `/recipes/${soup.id}/like`)).status, 204);
      assert.match((await get('/')).text, /1 likes/);
      assert.equal(drawn.home, 2);
      h.app.data((d) => d.remove(recipes, soup));
      assert.ok(!(await get('/')).text.includes('Smoked soup'));
      assert.equal(drawn.home, 3);
    }));

  it('keeps each state of a page apart', () =>
    serving(async ({ get }) => {
      for (const path of ['/recipes', '/recipes?course=soup', '/recipes', '/recipes?course=soup', '/recipes?course=', '/recipes?zzz=1']) await get(path);
      assert.equal(drawn.list, 2);
      assert.ok(!(await get('/recipes?course=soup')).text.includes('>Ribs<'));
    }));

  it('keeps a page that uses the time for a minute at most, and not past midnight', () =>
    serving(async ({ get, h }) => {
      h.clock.now = new Date(2026, 4, 1, 12, 0, 0).getTime();
      await get('/clock');
      h.clock.now += 59_000;
      await get('/clock');
      assert.equal(drawn.clock, 1);
      h.clock.now += 2000;
      await get('/clock');
      assert.equal(drawn.clock, 2);
      h.clock.now = new Date(2026, 4, 1, 23, 59, 50).getTime();
      await get('/day');
      h.clock.now += 20_000;
      assert.match((await get('/day')).text, /2026-05-02/);
      assert.equal(drawn.day, 2);
    }));

  it('keeps no more than it may', () =>
    serving(
      async ({ get }) => {
        await get('/');
        await get('/');
        assert.equal(drawn.home, 2);
      },
      { cacheBytes: 100 },
    ));

  it('answers 304 when the reader has it, and compresses', () =>
    serving(async ({ get, h, soup }) => {
      const first = await get('/', { 'accept-encoding': 'gzip' });
      assert.equal(first.headers['content-encoding'], 'gzip');
      assert.equal(first.headers.vary, 'accept-encoding');
      assert.equal(first.headers['cache-control'], 'no-cache');
      assert.ok(gunzipSync(first.body).toString().includes('Smoked soup'));
      const br = await get('/', { 'accept-encoding': 'gzip, br' });
      assert.equal(br.headers['content-encoding'], 'br');
      const etag = first.headers.etag;
      const again = await get('/', { 'if-none-match': etag });
      assert.equal(again.status, 304);
      assert.equal(again.body.length, 0);
      const head = await get('/', {}, 'HEAD');
      assert.equal(head.body.length, 0);
      assert.ok(Number(head.headers['content-length']) > 1000);
      await h.call('POST', `/recipes/${soup.id}/like`);
      assert.equal((await get('/', { 'if-none-match': etag })).status, 200);
    }));
});

describe('content and files', () => {
  function folders() {
    const temp = tempDir();
    mkdirSync(join(temp.dir, 'guides'));
    mkdirSync(join(temp.dir, 'files'));
    const write = (title: string) => writeFileSync(join(temp.dir, 'guides', 'fire.md'), `---\ntitle: ${title}\n---\n## Wood\n`);
    write('Fire');
    writeFileSync(join(temp.dir, 'files', 'a.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    writeFileSync(join(temp.dir, 'secret.txt'), 'outside');
    const guides = content(join(temp.dir, 'guides'), { title: t.text() });
    const made = [page({ path: '/', title: 'G', load: () => ({ all: guides.all() }), render: ({ all }) => all.map((g) => v.text(g.title)) })];
    return { temp, write, guides, made, files: join(temp.dir, 'files') };
  }

  it('refuses to start with content that does not fit its type', () => {
    const f = folders();
    writeFileSync(join(f.temp.dir, 'guides', 'bad.md'), '---\n---\n');
    const temp = tempDir();
    return import('../index.ts').then(({ createApp }) => {
      assert.throws(() => createApp({ db: temp.db, auth: { dev: true }, site: site({ name: 'S', pages: f.made, content: [f.guides] }) }), /guides\/bad\.md: title: Required/);
      temp.remove();
      f.temp.remove();
    });
  });

  it('reads content again in dev, and serves the public files and nothing above them', async () => {
    const f = folders();
    try {
      for (const dev of [true, false]) {
        f.write('Fire');
        f.guides.refresh();
        const app = await open({ pages: f.made, content: [f.guides], public: f.files }, dev ? { auth: { dev: true } } : {});
        assert.match((await app.get('/')).text, /Fire/);
        f.write('Smoke');
        utimesSync(join(f.temp.dir, 'guides', 'fire.md'), new Date(), new Date(Date.now() + 5000));
        app.h.clock.now += 1000;
        assert.match((await app.get('/')).text, dev ? /Smoke/ : /Fire/);
        const picture = await app.get('/files/a.svg');
        assert.equal(picture.headers['content-type'], 'image/svg+xml');
        assert.match(picture.headers['content-security-policy'], /sandbox/);
        for (const path of ['/files/../secret.txt', '/files/%2e%2e/secret.txt', '/files/..%2fsecret.txt', '/files/none']) {
          const reply = await app.get(path);
          assert.ok(reply.status === 404 && !reply.text.includes('outside'), path);
        }
        await app.h.close();
      }
    } finally {
      f.temp.remove();
    }
  });

  it('refuses a site that cannot work', async () => {
    const one = (path: string) => page({ path, title: 'x', render: () => v.text('x') });
    for (const [pages_, message] of [
      [[one('/_x')], /reserved/], [[one('/a/{id}'), one('/a/{b}')], /Two pages/], [[one('no-slash')], /path/],
    ] as const) {
      const temp = tempDir();
      const { createApp } = await import('../index.ts');
      assert.throws(() => createApp({ db: temp.db, auth: { dev: true }, site: site({ name: 'S', pages: pages_ }) }), message);
      temp.remove();
    }
  });
});

describe('time taken by an api on its own', () => {
  it('counts when an input starts at or is bound by today', async () => {
    let drawnDay = 0;
    const made = site({ name: 'S', pages: [page({ path: '/', title: 'd', load: (ctx) => ctx.api<{ day: string }>('/day'), render: (d) => (drawnDay++, v.text(d.day)) })] });
    const h = await start({ routes: [route('GET', '/day', { allow: 'anyone', input: { day: t.date().default(({ today }) => today) } }, (ctx) => ({ day: ctx.inputs.day }))], site: made });
    try {
      h.clock.now = new Date(2026, 4, 1, 23, 59, 50).getTime();
      await fetch(`${h.url}/`);
      h.clock.now += 20_000;
      assert.match(await (await fetch(`${h.url}/`)).text(), /2026-05-02/);
      assert.equal(drawnDay, 2);
    } finally {
      await h.close();
    }
  });
});
