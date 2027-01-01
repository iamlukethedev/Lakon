import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { headings, markdown } from '../site/markdown.ts';

const md = (text: string) => String(markdown(text));

describe('markdown', () => {
  it('writes headings with ids, never an h1, and gives the same ids to the contents', () => {
    const text = '# Bread\n\n## The *dough*\n\ntext\n\n### Rest\n\n## The dough\n\n```\n# not one\n```';
    assert.ok(md(text).startsWith('<h2 id="bread">Bread</h2><h3 id="the-dough">The <em>dough</em></h3><p>text</p><h4 id="rest">Rest</h4><h3 id="the-dough-2">The dough</h3>'));
    assert.deepEqual(headings(text).map((h) => [h.id, h.text, h.level]), [['bread', 'Bread', 2], ['the-dough', 'The dough', 3], ['rest', 'Rest', 4], ['the-dough-2', 'The dough', 3]]);
    // Levels never jump by more than one.
    assert.deepEqual(headings('## a\n#### b').map((h) => h.level), [2, 3]);
  });

  it('writes paragraphs, emphasis, code, links and images', () => {
    assert.equal(md('a **b** *c* _d_ __e__ `f <g>` h\ni'), '<p>a <strong>b</strong> <em>c</em> <em>d</em> <strong>e</strong> <code>f &lt;g&gt;</code> h\ni</p>');
    assert.equal(md('**a *b* c**'), '<p><strong>a <em>b</em> c</strong></p>');
    assert.equal(md('2 * 3 * 4 and snake_case_name'), '<p>2 * 3 * 4 and snake_case_name</p>');
    assert.equal(md('\\*not\\* one'), '<p>*not* one</p>');
    assert.equal(md('[the *site*](https://a.example "T") ![A loaf](/files/loaf.svg)'), '<p><a href="https://a.example">the <em>site</em></a> <img src="/files/loaf.svg" alt="A loaf" loading="lazy" decoding="async"></p>');
    assert.equal(md('```ts\nconst a = "<b>";\n\n  x\n```\nafter'), '<pre tabindex="0"><code>const a = &quot;&lt;b&gt;&quot;;\n\n  x</code></pre><p>after</p>');
    assert.equal(md('a  \nb'), '<p>a<br>\nb</p>');
  });

  it('writes nested lists, quotes, tables and rules', () => {
    assert.equal(md('- a\n- b\n  - c\n  - d\n- e'), '<ul><li>a</li><li>b<ul><li>c</li><li>d</li></ul></li><li>e</li></ul>');
    assert.equal(md('1. a\n2. b\n\n3. c'), '<ol><li>a</li><li>b</li><li>c</li></ol>');
    assert.equal(md('4. a'), '<ol start="4"><li>a</li></ol>');
    assert.equal(md('> a\n> b\n>\n> - c'), '<blockquote><p>a\nb</p><ul><li>c</li></ul></blockquote>');
    assert.equal(md('a\n\n---\n\nb'), '<p>a</p><hr><p>b</p>');
    assert.equal(
      md('| A | B |\n|---|--:|\n| `x|y` | 2 \\| 3 |'),
      '<div class="table" tabindex="0"><table><thead><tr><th scope="col">A</th><th scope="col" class="right">B</th></tr></thead><tbody><tr><td><code>x|y</code></td><td class="right">2 | 3</td></tr></tbody></table></div>',
    );
  });

  it('lets no HTML and no bad address through', () => {
    const out = md('<script>x</script>\n\n<img src=x onerror=y>\n\n[a](javascript:alert(1)) ![b](data:x) [c](//evil)\n\n# <i>h</i>\n\n| <b> |\n|---|\n| <u> |\n\n![" onerror="x](/a.png)');
    assert.ok(!/<(script|img src=x|i>|b>|u>)/.test(out), out);
    assert.ok(!out.includes('javascript:') && !out.includes('data:') && !out.includes('//evil'), out);
    assert.ok(out.includes('alt="&quot; onerror=&quot;x"'));
  });

  it('is not slowed by hostile text', () => {
    const units = ['*', '**a ', '*a **', '_', 'a_ ', '`', '` ``', '[', ']', '[a](', '![', '](', '(', '> ', '- ', '  - a\n', '> - ', '|', '| a ', '#', '# ', ' ', 'a  ', '\\', '1. ', '\n', '\n\n', '```', '~', '<', '**_', '*_*_', '[[a]]', 'http://'];
    const texts = (size: number) => [
      ...units.map((unit) => unit.repeat(Math.ceil(size / unit.length))),
      `${'x|'.repeat(size / 4)}\n${'-|'.repeat(size / 4)}\n${'a\n'.repeat(size / 4)}`,
      `#${' '.repeat(size)}x`,
      `a${' '.repeat(size)}b`,
      Array.from({ length: Math.ceil(Math.sqrt(size)) }, (_, i) => `${' '.repeat(i)}- a`).join('\n'),
      '# same\n'.repeat(size / 8),
    ];
    const time = (text: string) => {
      const start = performance.now();
      markdown(text);
      headings(text);
      return performance.now() - start;
    };
    const small = texts(50_000).map(time);
    texts(200_000).forEach((text, index) => {
      const took = time(text);
      // Four times the text: well under the sixteen times of something quadratic.
      assert.ok(took < Math.max(400, small[index]! * 9), `${index} ${JSON.stringify(text.slice(0, 20))}: ${small[index]!.toFixed(0)} then ${took.toFixed(0)} ms`);
    });
  });
});
