// What the engine draws by itself: filters, tags, the way to the neighbours, the menu, a logo and the limits.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { route } from '../index.ts';
import { page, site, view as v, type StateSpec, type Views } from '../site/index.ts';
import { draw } from '../site/document.ts';
import { openWriteLimit } from '../web.ts';
import { words } from '../../../app/src/lakon/pure.ts';
import { choiceWords } from '../site/views.ts';
import { start, tempDir } from './helpers.ts';

const out = (views: Views, spec: Record<string, StateSpec> = {}, values: Record<string, string | boolean | null> = {}) => draw(views, { path: '/p', title: 'T', spec, values }).html;
const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
const text = (default_: string | null = null) => ({ default: default_ });

describe('filters', () => {
  it('a long list of choices is a menu in a form that needs no script', () => {
    const html = out([v.select('t', 'Tag', many)], { t: text() }, { t: 'b' });
    assert.match(html, /<form class="filters" method="get" action="\/p"><label class="pick"><span>Tag<\/span><select id="f-t" name="t" autocomplete="off"><option value="">All<\/option>/);
    assert.match(html, /<option value="b" selected>b<\/option>/);
    assert.match(html, /<button class="button" type="submit">Apply<\/button>/);
  });
  it('takes its choices from the address, not from what the browser remembers of the form', () => {
    const html = out([v.select('t', 'Tag', many), v.toggle('m', 'M')], { t: text(), m: { default: false } }, { t: null, m: true });
    assert.equal(html.match(/<(select|input type="checkbox")[^>]*autocomplete="off"/g)?.length, 2);
  });
  it('a short one stays as chips', () => {
    assert.match(out([v.select('t', 'Tag', ['a', 'b'])], { t: text() }, { t: null }), /class="chips"/);
  });
  it('three rows of them, with a search and a toggle in a row, are one form', () => {
    const spec = { q: text(''), a: text(), b: text(), c: text(), m: { default: true }, other: text('') };
    const html = out([v.search('q', 'Find'), v.select('a', 'A', ['1']), v.select('b', 'B', ['2']), v.row([v.toggle('m', 'Meat free'), v.select('c', 'C', ['3'])])], spec, { q: '', a: null, b: null, c: null, m: false, other: 'kept' });
    assert.equal(html.split('<form').length, 2);
    assert.match(html, /role="search"/);
    assert.match(html, /<input type="hidden" name="other" value="kept">/);
    // Unticked, a toggle that starts ticked still says so.
    assert.match(html, /<input type="checkbox" name="m" value="true" autocomplete="off">Meat free<input type="hidden" name="m" value="false">/);
    assert.ok(!html.includes('class="chips"') && !html.includes('class="row"'));
  });
  it('a row of filters that stays chips stays a row', () => {
    assert.match(out([v.row([v.toggle('m', 'M'), v.select('a', 'A', ['1'])])], { m: { default: false }, a: text() }, { m: false, a: null }), /class="row"/);
  });
  it('writes a choice as words, as the app does', () => {
    for (const one of ['mostLiked', 'on_route', 'a1B', 'x', 'Already here']) assert.equal(choiceWords(one), words(one));
  });
});

describe('a list of badges', () => {
  it('flows as tags, whatever it is laid in', () => {
    const html = out([v.grid(4, v.list(['a', 'b'], {}, (t) => v.badge(t)))]);
    assert.match(html, /<ul class="flow">/);
  });
  it('is a grid when there is more to a row', () => {
    assert.match(out([v.grid(4, v.list(['a'], {}, (t) => [v.badge(t), v.text(t)]))]), /<ul class="grid g4">/);
  });
});

describe('the way to the neighbouring pages', () => {
  const pair = (a: string, b: string) => v.row([v.link(a, { go: '/a' }), v.link(b, { go: '/b' })], { spread: true });
  it('is two boxes when two links have arrows', () => {
    const html = out([pair('← Previous: One <1>', 'Next: Two →')]);
    assert.match(html, /<nav class="pager"[^>]*><a class="previous" href="\/a" rel="prev"><span>← Previous<\/span>One &lt;1&gt;<\/a><a class="next" href="\/b" rel="next"><span>Next →<\/span>Two<\/a><\/nav>/);
  });
  it('is one box at the first and the last', () => {
    assert.match(out([v.row([v.link('Next: Two →', { go: '/b' }), false], { spread: true })]), /class="pager"/);
  });
  it('is left as a row otherwise', () => {
    for (const row of [pair('One', 'Two →'), pair('← a', '← b'), v.row([v.link('← a', { open: 'https://x.example' })], { spread: true }), v.row([v.link('← a', { go: '/a' }), v.text('x')], { spread: true }), v.row([v.link('← a', { go: '/a' })])]) {
      assert.ok(!out([row]).includes('pager'));
    }
  });
});

describe('a site', () => {
  const pages = ['/', '/docs', '/docs/{slug}', '/flows', '/videos', '/repos', '/changelog'].map((path) => page({ path, title: 'x', render: () => v.text('x') }));
  const menu = (...names: string[]) => names.map((name) => ({ label: name, href: `/${name.toLowerCase()}` }));

  it('marks the part of the menu a page is within', async () => {
    const h = await start({ site: site({ name: 'S', menu: menu('Docs', 'Flows'), pages }) });
    const at = async (path: string) => await (await fetch(h.url + path)).text();
    assert.match(await at('/docs'), /href="\/docs" aria-current="page"/);
    assert.match(await at('/docs/one'), /href="\/docs" aria-current="true"/);
    assert.ok(!(await at('/docs/one')).includes('menu-toggle'));
    await h.close();
  });
  it('folds a long menu behind a button that needs no script', async () => {
    const h = await start({ site: site({ name: 'S', menu: menu('Docs', 'Flows', 'Videos', 'Repos', 'Changelog', 'Share-a-flow'), pages }) });
    assert.match(await (await fetch(h.url)).text(), /<input type="checkbox" id="menu-open" class="menu-toggle" autocomplete="off"><label for="menu-open" class="menu-button">Menu<\/label><nav/);
    await h.close();
  });
  it('answers for /favicon.ico with its icon, which some browsers ask for whatever the page says', async () => {
    const folder = tempDir();
    writeFileSync(join(folder.dir, 'logo.png'), 'x');
    for (const [options, type, body] of [[{ name: 'S', pages }, 'image/svg+xml', /^<svg /], [{ name: 'S', pages, public: folder.dir }, 'image/png', /^x$/]] as const) {
      const h = await start({ site: site(options) });
      const reply = await fetch(h.url + '/favicon.ico');
      assert.deepEqual([reply.status, reply.headers.get('content-type')], [200, type]);
      assert.match(await reply.text(), body);
      await h.close();
    }
  });
  it('wears its own logo, and loads its heading face first', async () => {
    const folder = tempDir();
    writeFileSync(join(folder.dir, 'logo.png'), 'x');
    const h = await start({ site: site({ name: 'S', pages, public: folder.dir }) });
    const html = await (await fetch(h.url)).text();
    assert.match(html, /<link rel="icon" type="image\/png" href="\/files\/logo.png">/);
    assert.match(html, /<img src="\/files\/logo.png"/);
    const font = /rel="preload" as="font" type="font\/woff2" href="([^"]+)"/.exec(html)![1]!;
    const reply = await fetch(h.url + font);
    assert.equal(reply.headers.get('content-type'), 'font/woff2');
    assert.equal(reply.headers.get('content-encoding'), null);
    assert.equal((await reply.arrayBuffer()).byteLength > 10_000, true);
    const css = await (await fetch(h.url + /href="(\/_site\/[^"]+\.css)"/.exec(html)![1]!)).text();
    assert.match(css, /font-display:swap/);
    assert.match(css, /size-adjust/);
    await h.close();
    folder.remove();
  });
});

describe('writes anyone may make', () => {
  it('are counted for each api, within a count for all of them', () => {
    const take = openWriteLimit({ perAddress: [2, 60] }, () => 0);
    assert.deepEqual([take('a', 'likes'), take('a', 'likes')], [0, 0]);
    assert.ok(take('a', 'likes') > 0);
    assert.deepEqual([take('a', 'signups'), take('a', 'signups'), take('a', 'flows'), take('a', 'flows')], [0, 0, 0, 0]);
    // Six in all, three times two.
    assert.ok(take('a', 'other') > 0);
    assert.equal(take('b', 'likes'), 0);
  });
  it('counts `/likes/a` and `/likes/b` as one api', async () => {
    const h = await start({ openWrites: { perAddress: [1, 60] }, routes: [route('POST', '/likes/{id}', { allow: 'anyone' }, () => true), route('POST', '/signups', { allow: 'anyone' }, () => true)] });
    const status = async (path: string) => (await h.call('POST', path, { role: null, body: {} })).status;
    assert.deepEqual([await status('/likes/a'), await status('/likes/b'), await status('/signups')], [200, 429, 200]);
    await h.close();
  });
});
