// `aside` and a site's `url`, from the source to the pages a built server draws.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { compile } from '../src/compile.ts';
import { lakon } from './server-support.ts';

const temp = mkdtempSync(join(tmpdir(), 'lakon-aside-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const cli = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [join(lakon, 'src/cli.ts'), ...args], { cwd, encoding: 'utf8' });
const errors = (text: string) => compile([{ file: 'a.lakon', text }]).diagnostics.map((found) => `${found.line}: ${found.message}`);
const page = (body: string) => `site "S"\npage Home at "/"\n${body}`;

test('an `aside` is one per page, at its top, and holds only what belongs at a side', () => {
  assert.deepEqual(errors(page('  aside "All"\n    section "A"\n      list x in [1, 2] -> go Home\n        row spread\n          text x\n          badge "new"\n        icon book\n      link "Home" -> go Home\n  text "x"\n')), []);
  assert.deepEqual(errors(`site "S"\nview Side(here: Text)\n  column\n    text here\npage Home at "/"\n  aside "All"\n    use Side(here: "x")\n`), []);
  const wrong: [string, RegExp][] = [
    ['  aside "A"\n    text "1"\n  aside "B"\n    text "2"\n', /one `aside`/],
    ['  card\n    aside "A"\n      text "1"\n', /top of a page/],
    ['  aside "A"\n    button "Go" -> go Home\n', /`aside` holds/],
    ['  aside "A"\n    grid 2\n      text "1"\n', /`aside` holds/],
    ['  aside "A"\n  text "x"\n', /./],
    ['  aside "A" -> go Home\n    text "1"\n', /./],
  ];
  for (const [body, message] of wrong) assert.match(errors(page(body)).join('\n'), message, body);
  assert.match(errors(`site "S"\nview Side\n  aside "A"\n    text "1"\npage Home at "/"\n  use Side\n`).join('\n'), /top of a page/);
  assert.match(errors(`site "S"\nview Side\n  button "Go" -> go Home\npage Home at "/"\n  aside "A"\n    use Side\n`).join('\n'), /`aside` holds/);
  assert.match(errors(`app "A"\n  home S\nscreen S\n  aside "A"\n    text "1"\n`).join('\n'), /`aside`/);
});

test('`url` in the `site` block is checked where it is written', () => {
  const site = (url: string) => `site "S"\n  url "${url}"\npage Home at "/"\n  text "x"\n`;
  assert.deepEqual(errors(site('https://example.com')), []);
  assert.deepEqual(errors(site('http://localhost:3000/')), []);
  for (const bad of ['example.com', 'https://example.com/docs', 'ftp://x', 'https://', 'https://a.b?x=1']) assert.match(errors(site(bad)).join(), /2: .*origin|2: .*such as/, bad);
  const result = compile([{ file: 'a.lakon', text: site('https://example.com') }]);
  assert.match(result.server.get('site.ts')!, /url: 'https:\/\/example\.com'/);
});

/** A documentation site: three sections of ten pages and one of forty. */
const DOCS = `site "Handbook"
  url "https://docs.example"
  menu Start

type Doc
  title: Text
  part: Text
  order: Number

content docs: Doc from "docs/*.md"

view Parts(part: Text)
  section "{part}"
    list d in docs where d.part == part sort d.order -> go Page(d.slug)
      text d.title

page Start at "/"
  title "Start"
  hero "Handbook" "All of it."
    button "Read" -> go Page("basics-01")

page Page(slug: Text) at "/docs/{slug}"
  let doc = first(d in docs where d.slug == slug)
  title doc.title
  aside "All pages"
    use Parts(part: "Basics")
    use Parts(part: "Guides")
    use Parts(part: "Running")
    use Parts(part: "Reference")
  text doc.title title
  text join(split(doc.title), " / ")
  contents doc.body
  markdown doc.body
`;

export function writeDocs(root: string): void {
  mkdirSync(join(root, 'lakon/docs'), { recursive: true });
  writeFileSync(join(root, 'lakon/site.lakon'), DOCS);
  for (const [part, count] of [['Basics', 10], ['Guides', 10], ['Running', 10], ['Reference', 40]] as const) {
    for (let n = 1; n <= count; n++) {
      const slug = `${part.toLowerCase()}-${String(n).padStart(2, '0')}`;
      writeFileSync(join(root, `lakon/docs/${slug}.md`), `---\ntitle: ${part} page ${n}\npart: ${part}\norder: ${n}\n---\n## First heading\n\n${'Words to read in this section. '.repeat(40)}\n\n## Second heading\n\n${'More words. '.repeat(120)}\n`);
    }
  }
}

test('a documentation site draws its aside with the page shown marked, and says its own address', async () => {
  const root = join(temp, 'docs-site');
  writeDocs(root);
  const built = cli(root, 'build');
  assert.equal(built.status, 0, built.stdout + built.stderr);
  assert.doesNotMatch(built.stdout, /LAKON_SITE_URL/);
  const child = spawn(process.execPath, ['--experimental-strip-types', 'server/main.ts'], { cwd: root, env: { ...process.env, PORT: '0', LAKON_SITE_URL: '', NODE_NO_WARNINGS: '1' } });
  let said = '';
  try {
    const at = await new Promise<string>((done, fail) => {
      child.stdout.on('data', (chunk) => {
        const found = /Listening on (http:\S+)/.exec((said += chunk));
        if (found) done(found[1]!);
      });
      child.once('exit', () => fail(new Error(said)));
    });
    const html = await (await fetch(`${at}/docs/reference-35`)).text();
    assert.match(html, /Reference \/ page \/ 35/);
    assert.equal(html.match(/aria-current="page"/g)!.length, 1);
    assert.match(html, /<a class="cover" href="\/docs\/reference-35" aria-current="page">Reference page 35<\/a>/);
    assert.match(html, /<aside class="aside" aria-label="All pages">[\s\S]*<\/aside><div class="body" id="content"[\s\S]*<nav class="contents"/);
    assert.match(html, /href="#content"/);
    assert.match(html, /rel="canonical" href="https:\/\/docs\.example\/docs\/reference-35"/);
    assert.equal((await fetch(`${at}/sitemap.xml`)).status, 200);
    // Pages are kept in memory, each with its own mark.
    for (const slug of ['basics-03', 'reference-35', 'basics-03']) {
      const marked = [...(await (await fetch(`${at}/docs/${slug}`)).text()).matchAll(/href="([^"]*)" aria-current="page"/g)].map((m) => m[1]);
      assert.deepEqual(marked, [`/docs/${slug}`]);
    }
  } finally {
    child.kill();
  }
});
