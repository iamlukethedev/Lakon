// What a page is written with: nothing from data is ever read as HTML, and no address can run anything.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { el, safeUrl, Html } from '../site/html.ts';

const HOSTILE = `"><script>alert(1)</script><img src=x onerror='y'>&`;

describe('safe HTML', () => {
  it('escapes every value, in text and in attributes', () => {
    const out = String(el('p', { title: HOSTILE, class: 'a' }, HOSTILE, [1, null, false, undefined, ['<b>']]));
    assert.ok(!out.includes('<script') && !out.includes('<img') && !out.includes('<b>'));
    assert.ok(out.startsWith('<p title="&quot;&gt;&lt;script&gt;'));
    assert.ok(out.endsWith('1&lt;b&gt;</p>'));
  });

  it('cannot be forged by data', () => {
    for (const forged of [{ html: '<b>' }, JSON.parse('{"__proto__":{"x":1},"toString":"<b>"}'), Object.create(Html.prototype)]) {
      assert.throws(() => el('p', {}, forged), TypeError);
    }
  });

  it('refuses handlers, inline styles, and tags that run or style', () => {
    assert.throws(() => el('p', { onclick: 'x' }));
    assert.throws(() => el('p', { style: 'x' }));
    assert.throws(() => el('iframe', { srcdoc: 'x' }));
    assert.throws(() => el('style', {}, 'p{}'));
    assert.throws(() => el('script', {}, 'x'));
    assert.throws(() => el('script', { src: 'https://elsewhere.example/a.js' }));
    assert.throws(() => el('p x', {}));
    assert.throws(() => el('p', { 'a="1" b': 'x' }));
    assert.equal(String(el('input', { disabled: true, hidden: false, value: 0 })), '<input disabled value="0">');
  });

  it('keeps only https, local http, mail and paths of this site', () => {
    for (const good of ['https://a.example/x?y=1#z', 'http://localhost:3000/a', 'http://127.0.0.1/', 'mailto:a@b.co', '/', '/a/b?c=d', '#top', '?q=1', 'HTTPS://A.EXAMPLE']) {
      assert.equal(safeUrl(good), good, good);
    }
    for (const bad of [
      'javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\nscript:alert(1)', 'java\tscript:x', 'data:text/html,x', 'vbscript:x',
      '//evil.example', '/\\evil.example', '\\\\evil', '/\t/evil.example', 'http://evil.example', 'http://localhost.evil.example', 'ftp://a', 'file:///etc',
      'relative/path', '', ' ', '\u0001https://a', 'https://', 7, null, undefined, { toString: () => '/a' },
    ]) {
      assert.equal(safeUrl(bad), null, JSON.stringify(bad));
    }
    assert.equal(String(el('a', { href: 'javascript:alert(1)' }, 'x')), '<a>x</a>');
    assert.equal(String(el('img', { src: '//evil.example/a.png', alt: '' })), '<img alt="">');
    assert.equal(String(el('form', { action: 'https://ok.example' })), '<form action="https://ok.example"></form>');
  });
});
