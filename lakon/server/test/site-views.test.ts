// Every view a page may hold, drawn as HTML.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { draw } from '../site/document.ts';
import { ICONS } from '../site/icons.ts';
import { view as v, type Views } from '../site/views.ts';

const X = '<x>"';
const out = (views: Views, state = {}, values = {}) => draw(views, { path: '/r', title: 'Recipes', spec: state, values }).html;
const count = (text: string, part: string | RegExp) => (text.match(typeof part === 'string' ? new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g') : part) ?? []).length;

describe('views', () => {
  it('gives one h1 and headings in order', () => {
    const page = out([v.hero('Big', 'line', [v.button('Go', { go: '/x' })]), v.section('Newest', [v.card([v.text('A card', { style: 'heading' })])]), v.text('Again', { style: 'title' })]);
    assert.deepEqual([...page.matchAll(/<h([1-6])/g)].map((m) => m[1]), ['1', '2', '3', '2']);
    assert.match(out([v.text('T', { style: 'title' })]), /^<h1/);
    // A page with no heading of its own still has one, not seen.
    assert.match(out([v.text('just words')]), /^<h1 class="hidden">Recipes<\/h1><p>just words<\/p>$/);
  });

  it('escapes whatever data holds, in every view', () => {
    const page = out([
      v.text(X), v.text(['a ', X, v.time('2026-01-02T03:04:00Z', 'ago')]), v.badge(X, { tone: 'success' }), v.stat(X, X), v.bars([{ label: X, value: 2 }]),
      v.button(X, { send: '/a', body: { note: X }, toast: X }), v.link(X, { open: 'javascript:x' }), v.hero(X, X), v.section(X, []), v.quote(X, X), v.code(X),
      v.image('javascript:x', X), v.image('/a.png', X), v.list([X], { empty: X }, (item) => [v.text(item, { style: 'heading' })]), v.list([], { empty: X }, () => []),
      v.form(X, { send: '/a', toast: X }, [{ name: 'n', type: 'text', label: X, value: X }, { name: 'o', type: 'item', label: 'o', options: [{ value: X, label: X }] }, { name: 'p', type: 'text', label: 'p', lines: 3, value: X }]),
      v.search('q', X), v.markdown(X),
    ], { q: { default: '' } }, { q: X });
    assert.ok(!page.includes('<x>'), page);
    assert.ok(!page.includes('javascript:'));
    assert.ok(!/ style=| on[a-z]+=/.test(page));
  });

  it('draws badges, stats and bars', () => {
    const page = out([v.badge('New', { tone: 'warning' }), v.stat('Recipes', 12), v.bars([{ label: 'a', value: 1 }, { label: 'b', value: 4 }])]);
    assert.match(page, /<span class="badge warning">New<\/span>/);
    assert.match(page, /<dl class="stat"><dt>Recipes<\/dt><dd>12<\/dd><\/dl>/);
    assert.ok(page.includes('width="25%"') && page.includes('width="100%"'));
    assert.match(out([v.bars([])]), /<ul class="bars"><\/ul>/);
  });

  it('draws a `progress` bar with its value, full at most and empty with no goal', () => {
    const page = out([v.progress(40, 100, { tone: 'danger' }), v.progress(1, 0), v.progress(9, 3)]);
    assert.equal(count(page, 'role="progressbar"'), 3);
    assert.deepEqual([...page.matchAll(/aria-valuenow="(\d+)"/g)].map((match) => match[1]), ['40', '0', '100']);
    assert.match(page, /class="bar progress danger"/);
  });

  it('makes a list of items, numbered or linked, with what to say when there are none', () => {
    const page = out([v.grid(3, [v.list(['a', 'b'], { go: (r) => `/r/${r}`, numbered: true }, (r) => [v.card([v.badge('k'), v.text(r, { style: 'heading' }), v.button('Like', { send: `/r/${r}/like` })])])])]);
    assert.match(page, /<ol class="grid g3 numbered">/);
    assert.equal(count(page, '<li'), 2);
    assert.equal(count(page, /<a class="cover" href="\/r\/[ab]">[ab]<\/a>/g), 2);
    // No heading to hold the link: the first words do.
    assert.match(out([v.list(['a'], { go: () => '/z' }, (r) => [v.text(r)])]), /<a class="cover" href="\/z">a<\/a>/);
    assert.match(out([v.list(['a'], { go: () => '/z' }, () => [v.badge('k')])]), /<a class="cover" href="\/z"><span class="hidden">Open<\/span><\/a>/);
    assert.match(out([v.list([], { empty: 'Nothing yet' }, () => [])]), /<p class="empty">Nothing yet<\/p>/);
    assert.ok(!out([v.list([], {}, () => [])]).includes('<ul'));
  });

  it('gives pictures a text, a size, and leaves the first ones eager', () => {
    const page = out([1, 2, 3, 4].map((n) => v.image(`/files/${n}.svg`, `Loaf ${n}`, { wide: true })));
    assert.equal(count(page, 'loading="lazy"'), 2);
    assert.equal(count(page, 'fetchpriority="high"'), 1);
    assert.equal(count(page, /width="\d+" height="\d+"/g), 4);
    assert.match(page, /alt="Loaf 1"/);
    assert.equal(out([v.image(null, 'none')]), '<h1 class="hidden">Recipes</h1>');
  });

  it('keeps search and filters in the address, without scripts', () => {
    const spec = { q: { default: '' }, course: { default: null, choices: ['soup', 'main'] }, veg: { default: false } };
    const page = out([v.search('q', 'Find a recipe'), v.select('course', 'Course'), v.toggle('veg', 'Meat free')], spec, { q: 'a&b', course: 'soup', veg: false });
    assert.match(page, /<form class="search" role="search" method="get" action="\/r">/);
    assert.match(page, /<input type="hidden" name="course" value="soup">/);
    assert.match(page, /<input [^>]*type="search"[^>]*name="q"[^>]*value="a&amp;b"/);
    assert.match(page, /<label class="hidden" for="s-q">Find a recipe<\/label>/);
    assert.match(page, /href="\/r\?q=a%26b">All<\/a>/);
    assert.match(page, /href="\/r\?q=a%26b&amp;course=soup" aria-current="true">Soup<\/a>/);
    assert.match(page, /href="\/r\?q=a%26b&amp;course=main">Main<\/a>/);
    assert.match(page, /href="\/r\?q=a%26b&amp;course=soup&amp;veg=true"/);
  });

  it('labels every field, keeps room for errors and for what was said, and never sends by address', () => {
    const page = out([v.form('Join', { send: '/members', toast: 'Welcome' }, [
      { name: 'email', type: 'email', label: 'Email', required: true },
      { name: 'age', type: 'number', label: 'Age', min: 18, whole: true },
      { name: 'day', type: 'date', label: 'Day', value: '2026-01-02' },
      { name: 'news', type: 'bool', label: 'News', value: true },
      { name: 'kind', type: 'choice', label: 'Kind', choices: ['cook', 'baker'], value: 'cook' },
      { name: 'notes', type: 'text', label: 'Notes', lines: 4, max: 500 },
      { name: 'ref', type: 'text', value: 'abc' },
    ])]);
    assert.match(page, /<form class="form" method="post" data-send="/);
    for (const name of ['email', 'age', 'day', 'news', 'notes']) assert.match(page, new RegExp(`<label[^>]* for="(f\\d+-${name})"[\\s\\S]*id="\\1"|id="(f\\d+-${name})"[\\s\\S]*<label[^>]* for="\\2"`), name);
    assert.match(page, /<fieldset[\s\S]*<legend>Kind/);
    assert.match(page, /type="email"[^>]*required/);
    assert.match(page, /type="number"[^>]*min="18"[^>]*step="1"/);
    // A length of text is the server's to count: the browser's count would stop people short.
    assert.match(page, /<textarea[^>]*rows="4"/);
    assert.ok(!/(min|max)length/.test(page));
    assert.match(page, /type="hidden"[^>]*name="ref" value="abc"/);
    assert.equal(count(page, 'class="error"'), 6);
    assert.match(page, /<p class="said" role="status"><\/p>/);
    // It can be posted without the script, unless a time in it has no zone.
    assert.ok(page.includes('name="_send"') && !page.includes('<noscript>'));
    assert.match(out([v.form('x', { send: '/x' }, [{ name: 'at', type: 'dateTime', label: 'At' }])]), /<noscript>/);
    assert.throws(() => out([v.form('x', { send: 'https://evil.example' }, [])]));
    // As `/${value}/like` is when the value is empty: off, and nothing is ever sent to another host.
    assert.match(out([v.button('x', { send: '//evil' })]), /<button class="button" type="button" disabled>x<\/button>/);
    // Most often a stored value such as `..` in the address: that button is off, and the page stands.
    assert.match(out([v.button('x', { send: '/a/../b' })]), /<button class="button" type="button" disabled>x<\/button>/);
  });

  it('writes dates that the script can set to the reader\'s clock', () => {
    assert.match(out([v.text(v.time('2026-01-02T23:30:00Z', 'ago'))]), /<time datetime="2026-01-02T23:30:00Z" data-as="ago">\d Jan 2026<\/time>/);
    assert.match(out([v.text(v.time('2026-01-02', 'date'))]), /<time datetime="2026-01-02" data-as="date">2 Jan 2026<\/time>/);
    assert.match(out([v.text(v.time('not a date', 'date'))]), /<p>not a date<\/p>/);
  });

  it('draws each icon as inline SVG, hidden from screen readers', () => {
    const names = ['search', 'heart', 'star', 'book', 'code', 'clock', 'calendar', 'user', 'tag', 'link', 'play', 'arrow', 'check', 'fire', 'chat', 'tool'];
    for (const name of names) assert.ok(Object.hasOwn(ICONS, name), name);
    assert.match(out([v.row([v.text('a')], { spread: true })]), /<div class="row spread">/);
    for (const name of Object.keys(ICONS)) assert.match(out([v.icon(name as 'star')]), /<svg class="icon" viewBox="0 0 24 24"[^>]*aria-hidden="true"/);
    assert.throws(() => out([v.icon('nope' as never)]), /No icon nope: use one of arrow, /);
  });

  it('sets contents beside the markdown, and leaves them out when there are no headings', () => {
    const page = out([v.text('T', { style: 'title' }), v.contents('## One\n## Two'), v.markdown('## One\n## Two')]);
    assert.match(page, /<nav class="contents" aria-label="Contents">[\s\S]*href="#one"[\s\S]*href="#two"[\s\S]*<div class="prose">/);
    assert.ok(!out([v.contents('words')]).includes('<nav'));
  });
});

describe('grids', () => {
  it('lays across only the list they hold directly', () => {
    const page = out([v.grid(2, [v.column([v.list(['a'], { numbered: true }, (r) => [v.text(r)])]), v.card([v.list(['b'], {}, (r) => [v.text(r)])])])]);
    assert.match(page, /<ol class="list numbered">/);
    assert.match(page, /<ul class="list">/);
    assert.match(out([v.grid(2, [v.section('s', [v.list(['b'], {}, (r) => [v.text(r)])])])]), /<ul class="list">/);
  });
});

it('a row of chips shows what it filters by', () => {
  const page = out(v.select('course', 'Course'), { course: { default: null, choices: ['soup'] } }, { course: null });
  assert.match(page, /<nav class="chips" aria-label="Course"><span class="chips-label" aria-hidden="true">Course<\/span><a /);
});
