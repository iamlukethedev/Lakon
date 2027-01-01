// The last additions to the language: each is something a builder of a whole site had to work around.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';

import { alphanumeric, isUrl, pluralOf, textLength, words } from '../../app/src/lakon/pure.ts';
import { compile } from '../src/compile.ts';
import { lakon, sharedRuntime, typecheckServers, withUsers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const temp = mkdtempSync(join(tmpdir(), 'lakon-last-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const shared = sharedRuntime(temp);

const built = (text: string) => compile(withUsers([{ file: 'a.lakon', text }]));
const errors = (text: string) => built(text).diagnostics.map((found) => `${found.line}: ${found.message}`);
const clean = (text: string) => {
  const result = built(text);
  assert.deepEqual(result.diagnostics.map((found) => `${found.file}:${found.line} ${found.message}`), []);
  return result;
};
const put = (root: string, name: string, text: string) => {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
};

const SITE = `site "S"

type Guide
  title: Text
  link: Url
  platforms: [Text]

content guides: Guide from "guides/*.md"

type Item
  id: Id
  name: Text max 5
  link: Url

table items: Item

api POST /items
  allow anyone
  input name: Text
  input link: Url
  require name != "taken" else "That name is taken"
  require not (link endsWith ".exe") else "No programs" when name != "me"
  require name != link else "They differ"
  require count(i in items) < 100 else "Full"
  let lowered = lower(name)
  require lowered != "admin" else "Not {name}"
  add item: Item = {name: name, link: link}

page Other at "/other"
  text "o"

page Home at "/"
  title "S"
  state platform: Text? = none
  state order: newest | mostLiked = mostLiked
  let shown = g in guides where (platform == none or platform in g.platforms) and g.link startsWith "HTTPS://" sort g.title
  select platform "Platform" from unique(p in flat(g in guides: g.platforms) sort p: p)
  select order "Order by"
  text plural(count(shown), "guide")
  text "{plural(2, "person", "people")}"
  text order
  badge order
  text "Sorted by {order}"
  list g in shown -> open g.link
    section g.title
      link g.title -> open g.link
  card
    list p in unique(flat(g in guides: g.platforms))
      badge p
  aside "Menu"
    list g in guides
      text g.title
      list p in g.platforms
        link p -> go Home
      list p in g.platforms
        link "other {p}" -> go Other
  form "Add" -> POST /items then toast "Added"
    field name: Text "Name" required
    field link: Text "Link" required
`;

describe('a `require` that reads one input answers beside that field', () => {
  const server = () => clean(SITE.replace('field link: Text "Link"', 'field link: Url "Link"')).server.get('apis.ts')!;
  test('the message names the input it is about', () => {
    const code = server();
    assert.match(code, /ctx\.fail\('That name is taken', 409, 'name'\)/);
    assert.match(code, /ctx\.fail\('No programs', 409, 'link'\)/);
    // Through a `let`, what is read is still the input.
    assert.match(code, /ctx\.fail\(`Not \$\{[^}]*\}`, 409, 'name'\)/);
  });
  test('with several inputs, or none, it stays beside the button', () => {
    assert.match(server(), /ctx\.fail\('They differ'\)/);
    assert.match(server(), /ctx\.fail\('Full'\)/);
  });
});

describe('a form of a screen knows which field an input came from', () => {
  const SCREEN = `type Item
  id: Id
  link: Text

table items: Item

api POST /items
  allow anyone
  input address: Url
  require not (address endsWith ".exe") else "No programs"
  add item: Item = {link: address}

screen Add
  form "Add" -> POST /items {address: link}
    field link: Url "Link" required
`;
  test('a renamed one is passed along, and the screen typechecks', () => {
    const result = clean(SCREEN);
    assert.match(result.files.get('Add.tsx')!, /sent=\{\{ address: 'link' \}\}/);
    assert.match(result.files.get('Add.tsx')!, /rules\.url\(\)/);
    typecheck(new Map([['url', result.files]]));
  });
  test('nothing is added to a form whose fields are named as the inputs are', () => {
    assert.doesNotMatch(clean(SCREEN.replace('address: link', 'address: address').replace('field link:', 'field address:')).files.get('Add.tsx')!, /sent=/);
  });
});

describe('`Url`', () => {
  test('is an https address, and nothing else', () => {
    for (const good of ['https://example.com', 'HTTPS://Example.com/a?b#c', 'https://a.b.example:8443/x']) assert.ok(isUrl(good), good);
    for (const bad of ['http://example.com', 'https://', 'https://nodot', 'https://a b.com', 'https://user@evil.com', 'javascript:alert(1)', 'https:\\\\x.com', `https://x.com/${'a'.repeat(3000)}`]) assert.ok(!isUrl(bad), bad);
  });
  test('a Text is not taken where a Url is wanted', () => {
    const found = errors(SITE);
    assert.ok(found.some((error) => /Make the field or state a `Url`/.test(error)), found.join('\n'));
  });
  test('an author\'s own type of that name still stands', () => {
    clean('type Url\n  id: Id\n  path: Text\ntable urls: Url\nscreen Home\n  data all: [Url] = GET /urls\n  list u in all\n    text u.path\napi GET /urls\n  allow anyone\n  return urls\n');
  });
});

describe('`startsWith` and `endsWith`', () => {
  test('are written as `contains` is, and names of that spelling are still names', () => {
    clean('screen Home\n  state flat: Text = ""\n  state plural: Text = ""\n  state startsWith: Text = ""\n  search startsWith "Find"\n  text "{flat}{plural}" when startsWith startsWith "a" and startsWith endsWith "b"\n');
  });
});

describe('choices of two words', () => {
  test('are read the same whichever way they are spelt', () => {
    for (const word of ['mostLiked', 'most_liked']) assert.equal(words(word), 'Most liked');
  });
});

describe('`plural`', () => {
  test('gives the number and the word', () => {
    assert.equal(pluralOf(1, 'flow'), '1 flow');
    assert.equal(pluralOf(14, 'flow'), '14 flows');
    assert.equal(pluralOf(0, 'flow'), '0 flows');
    assert.equal(pluralOf(2, 'person', 'people'), '2 people');
    assert.equal(pluralOf(null, 'flow'), null);
  });
  test('takes a number and words', () => {
    assert.match(errors('screen Home\n  text plural("a", "b")\n').join(), /`plural` takes a number/);
  });
});

test('text is as long as the characters people see', () => {
  for (const [text, length] of [['abc', 3], ['café', 4], ['café', 4], ['\u{1F468}‍\u{1F469}‍\u{1F467}', 1], ['\u{1F1EC}\u{1F1E7}\u{1F1EB}\u{1F1F7}', 2], ['\u{1F44D}\u{1F3FD}', 1], ['❤️', 1], ['\r\n', 1], ['', 0]] as const) {
    assert.equal(textLength(text), length, JSON.stringify(text));
  }
  assert.ok(!alphanumeric('café1'));
});

test('a `Url` is drawn, sorted by and chosen from as an address in a Text is', () => {
  clean('site "S"\ntype G\n  u: Url\ncontent gs: G from "g/*.md"\npage Home at "/"\n  state p: Text? = none\n  select p "P" from unique(g in gs sort g.u: g.u)\n  list g in gs where not g.u endsWith "x" sort g.u\n    image g.u "x"\n    link g.u -> open g.u\n');
});

test('on a screen all of it typechecks', () => {
  const result = clean(`type G
  id: Id
  name: Text
  link: Url?
  tags: [Text]
table gs: G
api GET /gs
  allow anyone
  return gs
screen Home
  data all: [G] = GET /gs
  state q: Text = ""
  state tag: Text? = none
  state order: newest | mostLiked = newest
  search q "Find"
  select tag "Tag" from unique(t in flat(g in all: g.tags) sort t: t)
  select order "Order by"
  text plural(count(all), "item")
  text plural(avg(g in all: 1), "one", "many")
  text order
  list g in all where g.name startsWith q or g.name endsWith q
    text g.name
    text "{g.link}" when g.link != none and g.link startsWith "https://a."
`);
  assert.match(result.files.get('Home.tsx')!, /beginsWith\(g\.name, q\.trim\(\)\)/);
  typecheck(new Map([['all', result.files]]));
});

test('the server counts and checks as the screens do', async () => {
  const server = await import('../server/chars.ts');
  assert.equal(String(server.textLength), String(textLength));
  assert.equal(String(server.isUrl), String(isUrl));
  const [mine, theirs] = ['../server/chars.ts', '../../app/src/lakon/pure.ts'].map((file) => /const CHARACTER = .*/.exec(readFileSync(new URL(file, import.meta.url), 'utf8'))![0]);
  assert.equal(mine, theirs);
});

test('a label may be a value without its quotes', () => {
  clean('type G\n  id: Id\n  name: Text\ntable gs: G\napi GET /gs\n  allow anyone\n  return gs\nscreen Home\n  data all: [G] = GET /gs\n  list g in all\n    section g.name\n      stat g.name g.name\n');
});

test('a view with the name of a type is told of that alone', () => {
  const found = errors('site "S"\ntype G\n  title: Text\nview G(t: Text)\n  text t\npage Home at "/"\n  use G(t: "x")\n');
  assert.equal(found.length, 1, found.join('\n'));
  assert.match(found[0]!, /already a type called `G`/);
});

test('a value checked by the `when` of its line needs no second guard', () => {
  clean(`site "S"
type G
  title: Text
  order: Number
content gs: G from "g/*.md"
page One(slug: Text) at "/g/{slug}"
  let g = first(x in gs where x.slug == slug)
  let previous = first(x in gs where x.order < g.order sort x.order desc)
  link "Previous: {previous.title}" -> go One(previous.slug) when previous != none
  button "Back to {previous.title}" -> go One(previous.slug) when previous != none
page Home at "/"
  text "x"
`);
});

describe('on a server', () => {
  const run = async (work: (at: string) => Promise<void>) => {
    const root = join(temp, 'site');
    const cli = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [join(lakon, 'src/cli.ts'), ...args], { cwd, encoding: 'utf8' });
    const made = cli(temp, 'new', root, '--site');
    assert.equal(made.status, 0, made.stdout + made.stderr);
    rmSync(join(root, 'lakon'), { recursive: true });
    put(root, 'lakon/site.lakon', SITE.replace('field link: Text "Link"', 'field link: Url "Link"'));
    put(root, 'lakon/guides/a.md', '---\ntitle: A\nlink: https://a.example.com\nplatforms: [Web, Linux]\n---\nHello\n');
    const done = cli(root, 'build');
    assert.equal(done.status, 0, done.stdout + done.stderr);
    const child = spawn(process.execPath, ['--experimental-strip-types', 'server/main.ts'], { cwd: root, env: { ...process.env, PORT: '0', LAKON_SITE_URL: 'https://x.example', NODE_NO_WARNINGS: '1' } });
    let said = '';
    try {
      const at = await new Promise<string>((ok, fail) => {
        child.stdout.on('data', (chunk) => {
          const found = /Listening on (http:\S+)/.exec((said += chunk));
          if (found) ok(found[1]!);
        });
        child.stderr.on('data', (chunk) => (said += chunk));
        child.once('exit', () => fail(new Error(said)));
      });
      await work(at);
    } finally {
      child.kill();
    }
  };

  test('refusals, lengths, addresses and what the page says', async () => {
    await run(async (at) => {
      const send = async (body: object) => {
        const reply = await fetch(`${at}/_api/items`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at }, body: JSON.stringify(body) });
        return { status: reply.status, ...(JSON.parse((await reply.text()) || '{}') as { error?: string; fields?: Record<string, string> }) };
      };
      assert.deepEqual(await send({ name: 'taken', link: 'https://a.example.com' }), { status: 409, error: 'That name is taken', fields: { name: 'That name is taken' } });
      assert.equal((await send({ name: 'ok', link: 'http://a.example.com' })).fields!.link, 'Enter an address that starts with https://');
      // Five characters as people see them, though many more units.
      assert.equal((await send({ name: '\u{1F468}‍\u{1F469}‍\u{1F467}'.repeat(5), link: 'https://a.example.com' })).status, 204);
      assert.match((await send({ name: '\u{1F468}‍\u{1F469}‍\u{1F467}'.repeat(6), link: 'https://a.example.com' })).fields!.name!, /5/);
      assert.equal((await send({ name: `a${'́'.repeat(5000)}`, link: 'https://a.example.com' })).status, 400);
      const page = await (await fetch(at)).text();
      for (const found of ['1 guide', '2 people', 'Most liked', 'Sorted by Most liked', 'Linux', 'href="https://a.example.com"']) assert.ok(page.includes(found), found);
      assert.ok(!page.includes('mostLiked<'), 'a choice word is never shown as written');
      // What SITE.md says of layout.
      assert.match(page, /<ul class="flow"><li><span class="badge/);
      assert.match(page, /<aside[\s\S]*<li>[\s\S]*<ul class="list">[\s\S]*aria-current="page"/);
      const menu = /<aside[\s\S]*?<\/aside>/.exec(page)![0];
      assert.equal(menu.split('aria-current="page"').length - 1, 2);
      assert.doesNotMatch(menu, /href="\/other" aria-current/);
    });
  });

  test('a content file with another kind of address stops the build', () => {
    const root = join(temp, 'bad');
    const cli = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [join(lakon, 'src/cli.ts'), ...args], { cwd, encoding: 'utf8' });
    cli(temp, 'new', root, '--site');
    rmSync(join(root, 'lakon'), { recursive: true });
    put(root, 'lakon/site.lakon', 'site "S"\ntype G\n  link: Url\ncontent gs: G from "g/*.md"\npage Home at "/"\n  list g in gs\n    text g.link\n');
    put(root, 'lakon/g/a.md', '---\nlink: http://a.example.com\n---\n');
    const done = cli(root, 'build');
    assert.notEqual(done.status, 0);
    assert.match(done.stdout + done.stderr, /g\/a\.md.*https/s);
  });

  test('the server typechecks', () => {
    const result = clean(SITE.replace('field link: Text "Link"', 'field link: Url "Link"'));
    writeServer(join(temp, 'typed'), shared, result.server);
    typecheckServers(temp, ['typed']);
  });
});
