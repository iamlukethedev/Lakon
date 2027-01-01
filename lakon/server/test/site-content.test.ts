import assert from 'node:assert/strict';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { t } from '../index.ts';
import { content } from '../site/content.ts';
import { tempDir } from './helpers.ts';

const shape = { title: t.text(), date: t.date(), minutes: t.number().optional(), tags: t.list(t.text()).default([]), kind: t.choice('bread', 'fire').default('bread') };

function folder(files: Record<string, string>) {
  const temp = tempDir();
  const dir = join(temp.dir, 'guides');
  mkdirSync(dir);
  const write = (name: string, text: string) => writeFileSync(join(dir, name), text);
  for (const [name, text] of Object.entries(files)) write(name, text);
  return { dir, write, remove: temp.remove, rm: (name: string) => rmSync(join(dir, name)) };
}

describe('content', () => {
  it('reads each file: fields at the top, checked against the type, and the rest as the body', () => {
    const f = folder({
      'sour-dough.md': '---\ntitle: "Sour: dough"\ndate: 2026-03-02\nminutes: 90\ntags: [slow, starter]\n---\n\n## Start\n\n---\n\nmore\n',
      'ash.md': '\uFEFF---\r\ntitle: Ash\r\ndate: 2026-01-05\r\nkind: fire\r\ntags: [a, b]\r\n---\r\nbody',
      'notes.txt': 'not read',
    });
    try {
      const guides = content(f.dir, shape).all();
      assert.deepEqual(guides.map((g) => g.slug), ['ash', 'sour-dough']);
      assert.deepEqual(guides[1], { slug: 'sour-dough', body: '## Start\n\n---\n\nmore', title: 'Sour: dough', date: '2026-03-02', minutes: 90, tags: ['slow', 'starter'], kind: 'bread' });
      assert.deepEqual([guides[0]!.body, guides[0]!.kind, guides[0]!.tags], ['body', 'fire', ['a', 'b']]);
    } finally {
      f.remove();
    }
  });

  it('names the file and the field of what is wrong, and no folder above its own', () => {
    for (const [name, text, message] of [
      ['a.md', '---\ndate: 2026-01-01\n---\n', /guides\/a\.md( line \d+)?: title: Required/],
      ['a.md', '---\ntitle: x\ndate: soon\n---\n', /guides\/a\.md( line \d+)?: date: Enter a date/],
      ['a.md', '---\ntitle: x\ndate: 2026-01-01\ncolour: red\n---\n', /guides\/a\.md( line \d+)?: colour: not a field/],
      ['a.md', '---\ntitle: x\ntitle: y\ndate: 2026-01-01\n---\n', /guides\/a\.md( line \d+)?: title: given twice/],
      ['a.md', '---\ntitle: x\nnonsense\n---\n', /guides\/a\.md line 3: /],
      ['a.md', 'no fields', /guides\/a\.md( line \d+)?: title: Required/],
      ['a.md', '---\ntitle: x\n', /guides\/a\.md( line \d+)?: .*closing ---/],
      ['A b.md', '---\ntitle: x\ndate: 2026-01-01\n---\n', /guides\/A b\.md: .*name/],
    ] as const) {
      const f = folder({ [name]: text });
      try {
        assert.throws(() => content(f.dir, shape).all(), (error: Error) => message.test(error.message) && !error.message.includes(f.dir), `${text}`);
      } finally {
        f.remove();
      }
    }
    assert.throws(() => content('/nonexistent-folder/guides', shape).all(), /guides: .*no such folder/);
  });

  it('reads again when asked and something changed', () => {
    const f = folder({ 'a.md': '---\ntitle: one\ndate: 2026-01-01\n---\n' });
    try {
      const guides = content(f.dir, shape);
      assert.equal(guides.all()[0]!.title, 'one');
      assert.equal(guides.refresh(), false);
      f.write('a.md', '---\ntitle: two\ndate: 2026-01-01\n---\n');
      utimesSync(join(f.dir, 'a.md'), new Date(), new Date(Date.now() + 5000));
      assert.equal(guides.refresh(), true);
      assert.equal(guides.all()[0]!.title, 'two');
      f.write('b.md', '---\ntitle: b\ndate: 2026-01-01\n---\n');
      assert.equal(guides.refresh(), true);
      assert.equal(guides.all().length, 2);
      f.rm('b.md');
      assert.equal(guides.refresh(), true);
      assert.equal(guides.all().length, 1);
    } finally {
      f.remove();
    }
  });
});
