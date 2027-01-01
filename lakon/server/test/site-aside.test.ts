// `aside`: the block beside a page, folded away on a phone, with the current link marked by itself.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CLIENT } from '../site/client.ts';
import { draw } from '../site/document.ts';
import { view as v, type Views } from '../site/views.ts';

const at = (path: string, views: Views) => draw(views, { path, title: 'Docs', spec: {}, values: {} });
const pages = (slugs: string[]) => v.list(slugs, { go: (slug) => `/d/${encodeURIComponent(slug)}` }, (slug) => [v.text(slug)]);
const current = (html: string) => [...html.matchAll(/<a[^>]*aria-current="page"[^>]*href="([^"]*)"|<a[^>]*href="([^"]*)"[^>]*aria-current="page"/g)].map((m) => m[1] ?? m[2]);

describe('aside', () => {
  it('stands before the content as a disclosure that needs no script', () => {
    const { html, aside } = at('/d/a', [v.text('Head', { style: 'title' }), v.aside('All "docs"', [pages(['a'])]), v.text('Body')]);
    assert.ok(aside);
    assert.match(html, /^<aside class="aside" aria-label="All &quot;docs&quot;"><input type="checkbox" id="aside-open" class="aside-toggle"[^>]*><label for="aside-open" class="aside-title">All &quot;docs&quot;<\/label><div class="fold">[\s\S]*<\/div><\/aside><div class="body" id="content" tabindex="-1"><h1 class="t-title">Head<\/h1><p>Body<\/p><\/div>$/);
    assert.equal(at('/d/a', [v.text('x')]).aside, false);
    // Not shown when its `when` is false.
    assert.equal(at('/d/a', [false, v.text('x')]).aside, false);
  });

  it('never takes the h1 of the page', () => {
    const { html } = at('/', [v.aside('S', [v.text('In the side', { style: 'title' }), v.section('Group', [])]), v.text('Words')]);
    assert.match(html, /<h2 class="t-title">In the side<\/h2>/);
    assert.match(html, /<h1 class="hidden">Docs<\/h1>/);
    assert.equal(html.match(/<h1/g)!.length, 1);
  });

  it('marks the link to the address being shown, however either is written', () => {
    for (const [path, slug] of [['/d/plain', 'plain'], ['/d/two words', 'two words'], ['/d/two%20words', 'two words'], ['/d/caf%c3%a9', 'café'], ['/d/café', 'café'], ["/d/o'neil", "o'neil"]] as const) {
      const { html } = at(path, [v.aside('S', [v.section('Group', [pages(['other', slug])])])]);
      assert.equal(current(html).length, 1, `${path} ${html}`);
      assert.equal((html.match(/aria-current/g) ?? []).length, 1, path);
    }
    // A path with folders, the leftover "Open" link of an item without words, and a `link`.
    const deep = v.list(['a/b', 'a'], { go: (s) => `/docs/${s}` }, () => [v.badge('k')]);
    assert.deepEqual(current(at('/docs/a/b', [v.aside('S', [deep, v.link('Here', { go: '/docs/a/b' })])]).html), ['/docs/a/b', '/docs/a/b']);
    // Only in the aside, and never for another site.
    assert.ok(!at('/d/a', [pages(['a'])]).html.includes('aria-current'));
    assert.ok(!at('/', [v.aside('S', [v.link('Away', { open: 'https://x.example/' })])]).html.includes('aria-current'));
  });

  it('keeps the script small, with what the aside needs', () => {
    assert.ok(Buffer.byteLength(CLIENT) <= 6144, `${Buffer.byteLength(CLIENT)} bytes`);
    assert.match(CLIENT, /\.fold/);
    assert.match(CLIENT, /\.body/);
  });
});
