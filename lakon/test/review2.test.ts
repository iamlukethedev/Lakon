// What the second review found in the compiler and the commands, each with the case that showed it.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';

import { compile } from '../src/compile.ts';
import { forward } from '../src/project.ts';
import { lakon } from './server-support.ts';
import { typecheck } from './support.ts';

const temp = mkdtempSync(join(tmpdir(), 'lakon-review2-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const cli = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [join(lakon, 'src/cli.ts'), ...args], { cwd, encoding: 'utf8' });
const built = (text: string) => compile([{ file: 'a.lakon', text }]);
const errors = (text: string) => built(text).diagnostics.map((found) => `${found.line}: ${found.message}`).join('\n');
const put = (root: string, name: string, text: string) => {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
};
const read = (root: string, name: string) => readFileSync(join(root, name), 'utf8');
let made = 0;
/** A website alone, as `lakon new --site` makes one. */
function site(): string {
  const root = join(temp, `site${++made}`);
  const done = cli(temp, 'new', root, '--site');
  assert.equal(done.status, 0, done.stdout + done.stderr);
  return root;
}
/** Built, and the server answering; `work` gets its address. */
async function serving(root: string, work: (at: string) => Promise<void>): Promise<void> {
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
}

describe('the sitemap, feed and llms.txt keep what a page keeps hidden', () => {
  const HIDDEN = `site "S"
  url "https://x.example"

type Story
  id: Id
  title: Text
  published: Bool
  date: Date

table stories: Story

api GET /stories
  allow anyone
  return s in stories sort s.date desc

api GET /stories/{id}
  allow anyone
  load s: Story = id
  require s.published else 404
  return s

page News at "/"
  title "News"
  data stories: [Story] = GET /stories
  list s in stories sort s.date desc limit 3 -> go All
    text s.title
  list s in stories where s.published and s.date <= today -> go StoryPage(s.id)
    text s.title

page All at "/all"
  text "x"

page StoryPage(id: Id) at "/news/{id}"
  data story: Story = GET /stories/{id}
  title story.title
  text story.title title
`;

  test('the conditions of the list that links are kept', () => {
    assert.equal(errors(HIDDEN), '');
    assert.match(built(HIDDEN).server.get('site.ts')!, /paths: \(ctx\) => [^\n]*\.filter\([^\n]*published[^\n]*ctx\.today/);
  });

  test('a condition that cannot be kept lists nothing, and the build says so', () => {
    const chosen = HIDDEN.replace('page News at "/"\n  title "News"\n', 'page News at "/"\n  title "News"\n  state q: Text = ""\n  search q "Find"\n').replace('where s.published and s.date <= today', 'where s.published and s.title contains q').replace('  list s in stories sort s.date desc limit 3 -> go All\n    text s.title\n', '');
    const result = built(chosen);
    assert.equal(errors(chosen), '');
    assert.doesNotMatch(result.server.get('site.ts')!, /paths:/);
    assert.match(result.notes.map((note) => note.message).join('\n'), /leave out page `StoryPage`/);
  });

  test('a lookup that hides an item with a value of the page lists nothing', () => {
    const text = `site "S"
type P
  title: Text
  area: Text
content posts: P from "posts/*.md"
page Home at "/"
  list p in posts -> go One(p.slug)
    text p.title
page One(slug: Text) at "/p/{slug}"
  state area: Text = "x"
  let post = first(p in posts where p.slug == slug and p.area == area)
  text post.title
`;
    assert.equal(errors(text), '');
    assert.doesNotMatch(built(text).server.get('site.ts')!, /paths:/);
  });

  test('a list made through `let` keeps each condition on the way', () => {
    const text = `site "S"
type P
  title: Text
  draft: Bool
content posts: P from "posts/*.md"
page Home at "/"
  let live = p in posts where not p.draft
  let shown = x in live where x.title != "no"
  list p in shown -> go One(p.slug)
    text p.title
page One(slug: Text) at "/p/{slug}"
  text slug
`;
    assert.equal(errors(text), '');
    assert.match(built(text).server.get('site.ts')!, /paths: \(\) => posts[^\n]*\.filter\([^\n]*draft[^\n]*\.filter\([^\n]*title/);
  });
});

test('names that would collide in what is emitted do not', async () => {
  const root = site();
  const names = `site "S"
type G
  title: Text
content Card: G from "guides/*.md"
view HomePage(g: G)
  text g.title
view OnePage(g: G)
  text g.title
view Row(g: G)
  text g.title
page Home at "/"
  state Row: Text = "a"
  let HomePage_ = Row
  text HomePage_
  list g in Card -> go One(g.slug)
    use HomePage(g: g)
    use OnePage(g: g)
    use Row(g: g)
page One(id: Id) at "/one/{id}"
  let Row = first(g in Card where g.slug == id)
  title Row.title
  use Row(g: Row)
`;
  rmSync(join(root, 'lakon/guides'), { recursive: true });
  put(root, 'lakon/site.lakon', names);
  put(root, 'lakon/guides/a.md', '---\ntitle: Alpha\n---\nhi\n');
  await serving(root, async (at) => {
    for (const path of ['/', '/one/a']) {
      const reply = await fetch(at + path);
      assert.equal(reply.status, 200, path);
      assert.match(await reply.text(), /Alpha/, path);
    }
  });
});

test('`__proto__`, and a page parameter that starts with `_`, are refused where they are written', () => {
  assert.match(errors('site "S"\npage A at "/"\n  state __proto__: Text = "a"\n  text __proto__\n'), /3: .*__proto__/);
  assert.match(errors('site "S"\ntype T\n  __proto__: Text\npage A at "/"\n  text "x"\n'), /3: .*__proto__/);
  assert.match(errors('site "S"\npage A at "/"\n  text "x"\npage B(_id: Id) at "/b/{_id}"\n  text _id\n'), /start with a letter/);
});

test('a page calls the api it names, not the one its address happens to reach', async () => {
  const root = site();
  put(
    root,
    'lakon/site.lakon',
    `site "S"
type Count
  count: Number
api GET /reviews/stats
  allow anyone
  return {count: 777}
api GET /reviews/{slug}
  allow anyone
  return {count: length(slug)}
page Home at "/"
  data all: Count = GET /reviews/stats
  text "{all.count} in all"
page One(slug: Text) at "/r/{slug}"
  data mine: Count = GET /reviews/{slug}
  text "{mine.count} for this"
`,
  );
  await serving(root, async (at) => {
    assert.match(await (await fetch(`${at}/`)).text(), /777 in all/);
    assert.match(await (await fetch(`${at}/r/soup`)).text(), /4 for this/);
    const taken = await fetch(`${at}/r/stats`);
    assert.equal(taken.status, 404);
    assert.doesNotMatch(await taken.text(), /777/);
  });
});

describe('a stored `visitor` value does not reach a page', () => {
  const head = 'site "S"\ntype Like\n  id: Id\n  walk: Text\n  by: Text\ntable likes: Like\napi POST /likes/{walk}\n  allow anyone\n  add x: Like = {walk: walk, by: visitor}\n';
  const page = 'page A at "/"\n  data d: ';
  test('refused where an api a page loads returns it', () => {
    for (const [returns, type] of [
      ['return likes', '[Like]'],
      ['return l in likes where l.walk == "a"', '[Like]'],
      ['return {who: l in likes: l.by}', 'Who'],
      ['return {all: likes}', 'All'],
    ] as const) {
      const types = type === 'Who' ? 'type Who\n  who: [Text]\n' : type === 'All' ? 'type All\n  all: [Like]\n' : '';
      assert.match(errors(`${head}${types}api GET /l\n  allow anyone\n  ${returns}\n${page}${type} = GET /l\n  text "x"\n`), /`visitor`/, returns);
    }
  });
  test('refused through a type that keeps the field', () => {
    for (const returns of ['return likes as Mine', 'return l in likes: l as Mine', 'return l in likes: {who: l.by}']) {
      const type = returns.includes('who') ? 'type Mine\n  who: Text\n' : 'type Mine\n  walk: Text\n  by: Text\n';
      assert.match(errors(`${head}${type}api GET /l\n  allow anyone\n  ${returns}\n${page}[Mine] = GET /l\n  text "x"\n`), /`visitor`/, returns);
    }
  });
  test('allowed when only other fields are returned', () => {
    for (const [types, returns, type] of [
      ['type Short\n  walk: Text\n', 'return likes as Short', '[Short]'],
      ['type N\n  count: Number\n', 'return {count: count(l in likes where l.by == "x")}', 'N'],
    ] as const) assert.equal(errors(`${head}${types}api GET /l\n  allow anyone\n  ${returns}\n${page}${type} = GET /l\n  text "x"\n`), '', returns);
  });
});

describe('a link never takes a file from outside the source into the server', () => {
  for (const [name, link, to] of [
    ['a link in files/ to a file outside', 'lakon/files/key.txt', 'secret.txt'],
    ['a content file that is a link outside', 'lakon/guides/x.md', 'secret.md'],
    ['a broken link', 'lakon/files/gone.png', 'nothing-here'],
    ['a link to a folder', 'lakon/files/dir', '.'],
    ['files/ itself a link outside', 'lakon/files', 'elsewhere'],
  ] as const) {
    test(name, () => {
      const root = site();
      const outside = mkdtempSync(join(temp, 'out-'));
      put(outside, 'secret.txt', 'SECRET');
      put(outside, 'secret.md', '---\ntitle: S\nsummary: S\ndate: 2026-01-01\n---\nSECRET\n');
      mkdirSync(join(outside, 'elsewhere'));
      put(outside, 'elsewhere/a.txt', 'SECRET');
      if (link === 'lakon/files') rmSync(join(root, link), { recursive: true, force: true });
      mkdirSync(dirname(join(root, link)), { recursive: true });
      symlinkSync(join(outside, to), join(root, link));
      for (const command of ['check', 'build']) {
        const done = cli(root, command);
        assert.equal(done.status, 1, `${command}: ${done.stdout}${done.stderr}`);
        assert.match(done.stdout, /link/, done.stdout + done.stderr);
        assert.doesNotMatch(done.stderr, /\n\s+at /);
      }
      assert.ok(!existsSync(join(root, 'server', link.slice('lakon/'.length).replace('guides', 'content/guides'), '')) || link === 'lakon/files');
    });
  }
  test('a link that stays within the source is followed', () => {
    const root = site();
    put(root, 'lakon/shared.txt', 'fine');
    mkdirSync(join(root, 'lakon/files'), { recursive: true });
    symlinkSync('../shared.txt', join(root, 'lakon/files/shared.txt'));
    assert.equal(cli(root, 'build').status, 0);
    assert.equal(read(root, 'server/files/shared.txt'), 'fine');
  });
  test('secrets and databases are not copied from files/, and the build says so', () => {
    const root = site();
    put(root, 'lakon/files/app.db', 'x');
    put(root, 'lakon/files/id_rsa', 'x');
    const done = cli(root, 'build');
    assert.equal(done.status, 0, done.stdout);
    assert.ok(!existsSync(join(root, 'server/files/app.db')) && !existsSync(join(root, 'server/files/id_rsa')));
    assert.match(done.stdout, /note: .*app\.db/);
  });
});

describe('no command overwrites or deletes what it did not make', () => {
  test('a file of the user in server/files stands, and nothing is written', () => {
    const root = site();
    put(root, 'server/files/mine.txt', 'MINE');
    put(root, 'lakon/files/mine.txt', 'theirs');
    const done = cli(root, 'build');
    assert.equal(done.status, 1, done.stdout);
    assert.match(done.stdout + done.stderr, /mine\.txt/);
    assert.equal(read(root, 'server/files/mine.txt'), 'MINE');
  });

  test('what was copied is still updated and removed', () => {
    const root = site();
    put(root, 'lakon/files/a.txt', 'one');
    cli(root, 'build');
    put(root, 'lakon/files/a.txt', 'two');
    assert.equal(cli(root, 'build').status, 0);
    assert.equal(read(root, 'server/files/a.txt'), 'two');
    rmSync(join(root, 'lakon/files/a.txt'));
    assert.equal(cli(root, 'build').status, 0);
    assert.ok(!existsSync(join(root, 'server/files/a.txt')));
  });

  test('the list of copied files cannot name a file outside server/', () => {
    const root = site();
    put(root, 'keep.txt', 'KEEP');
    put(dirname(root), 'keep-beside.txt', 'KEEP');
    put(root, 'server/.lakon-copied.json', JSON.stringify(['../keep.txt', 'files/../../keep.txt', '../../keep-beside.txt', join(root, 'keep.txt'), 'main.ts']));
    assert.equal(cli(root, 'build').status, 0);
    assert.equal(read(root, 'keep.txt'), 'KEEP');
    assert.equal(read(dirname(root), 'keep-beside.txt'), 'KEEP');
    assert.ok(existsSync(join(root, 'server/main.ts')));
  });

  test('a link waiting where a temporary file goes is not written through', () => {
    const root = site();
    put(root, 'victim.txt', 'KEEP');
    rmSync(join(root, 'server'), { recursive: true, force: true });
    mkdirSync(join(root, 'server'), { recursive: true });
    for (const name of ['main.ts.tmp', 'main.ts.lakon-tmp']) symlinkSync(join(root, 'victim.txt'), join(root, 'server', name));
    assert.equal(cli(root, 'build').status, 0);
    assert.equal(read(root, 'victim.txt'), 'KEEP');
  });

  test('`add site` keeps a SITE.md and an old copy of linking.ts that are there', () => {
    const root = join(temp, 'app-add');
    assert.equal(cli(temp, 'new', root).status, 0);
    put(root, 'SITE.md', 'MY NOTES');
    put(root, 'src/lakon/linking.ts', 'export const linking = {};\n');
    put(root, 'src/lakon/linking.ts.old', 'OLDER');
    const done = cli(root, 'add', 'site');
    assert.equal(done.status, 0, done.stdout + done.stderr);
    assert.equal(read(root, 'SITE.md'), 'MY NOTES');
    assert.match(done.stdout, /SITE\.md/);
    assert.equal(read(root, 'src/lakon/linking.ts.old'), 'OLDER');
    assert.equal(read(root, 'src/lakon/linking.ts.old2'), 'export const linking = {};\n');
  });
});

test('what is private is the same to the build as to the server', async () => {
  const [build, server] = [await import('../src/site-files.ts'), await import('../server/web.ts')];
  assert.equal(String(build.PRIVATE_FILE), String(server.PRIVATE_FILE));
});

test('`dev --lan` answers to this machine’s addresses only', async () => {
  const front = await forward('127.0.0.1', 1, 0);
  const port = (front.address() as AddressInfo).port;
  const status = (headers: Record<string, string>) =>
    new Promise<number>((ok, fail) => {
      const outgoing = request({ host: '127.0.0.1', port, headers, agent: false }, (reply) => (reply.resume(), ok(reply.statusCode!)));
      outgoing.on('error', fail);
      outgoing.end();
    });
  try {
    for (const host of ['evil.example', `evil.example:${port}`, '127.0.0.1.evil.example']) {
      assert.equal(await status({ host }), 403, host);
      assert.equal(await status({ host, origin: `http://${host}` }), 403, host);
    }
    // Nothing listens behind it, so what gets through answers 502.
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) assert.equal(await status({ host }), 502, host);
  } finally {
    front.close();
  }
});

/** The same counts asked for both ways: by equality, which is grouped, and by its double negative, which is not. */
const COUNTS = `site "S"
type Idea
  id: Id
  name: Text
type Vote
  id: Id
  idea: Text
  kind: Text?
type Row
  name: Text
  fast: Number
  slow: Number
  none: Number
  noneSlow: Number
  both: Number
  bothSlow: Number
table ideas: Idea
table votes: Vote
api GET /rows
  allow anyone
  return i in ideas sort count(v in votes where v.idea == i.name) desc, i.name: {name: i.name, fast: count(v in votes where v.idea == i.name), slow: count(v in votes where not (v.idea != i.name)), none: count(v in votes where v.kind == none), noneSlow: count(v in votes where not (v.kind != none)), both: count(v in votes where v.kind == "a" and i.name == v.idea), bothSlow: count(v in votes where not (v.kind != "a") and not (v.idea != i.name))}
api POST /ideas
  allow anyone
  input name: Text
  add i: Idea = {name: name}
api POST /votes
  allow anyone
  input idea: Text
  input kind: Text?
  add v: Vote = {idea: idea, kind: kind}
view Line(r: Row)
  text "{r.name} {r.fast} {count(x in [r.name, "other"] where x == r.name)}"
page Home at "/"
  data rows: [Row] = GET /rows
  list r in rows
    use Line(r: r)
`;

test('grouping a list by the compared field gives what reading it through gives, on random data and after writes', async () => {
  const code = built(COUNTS).server.get('apis.ts')!;
  assert.equal(errors(COUNTS), '');
  assert.match(code, /matching\(ctx\.list\(tables\.votes\), 'idea', i\.name\)\.length/);
  assert.match(built(COUNTS).notes.map((note) => note.message).join('\n'), /limit/);
  const root = site();
  rmSync(join(root, 'lakon/guides'), { recursive: true });
  put(root, 'lakon/site.lakon', COUNTS);
  let seed = 7;
  const pick = <T>(from: T[]) => from[(seed = (seed * 48271) % 2147483647) % from.length]!;
  const names = ['a', 'b', 'c', '__proto__', 'constructor', '1', ''];
  await serving(root, async (at) => {
    const post = (path: string, body: unknown) => fetch(`${at}/_api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    for (const name of names.slice(0, 6)) await post('/ideas', { name });
    for (let round = 0; round < 3; round++) {
      for (let n = 0; n < 15; n++) assert.ok((await post('/votes', { idea: pick(names.slice(0, 6)), ...pick<object>([{}, { kind: 'a' }, { kind: 'b' }]) })).ok);
      const rows = (await (await fetch(`${at}/_api/rows`)).json()) as { name: string; fast: number; slow: number; none: number; noneSlow: number; both: number; bothSlow: number }[];
      assert.equal(rows.reduce((all, row) => all + row.fast, 0), (round + 1) * 15);
      for (const row of rows) assert.deepEqual([row.fast, row.none, row.both], [row.slow, row.noneSlow, row.bothSlow], row.name);
      const html = await (await fetch(`${at}/`)).text();
      for (const row of rows) assert.ok(html.includes(`${row.name} ${row.fast} 1`), row.name);
    }
  });
});

test('a screen groups by equality too, and not a list whose items may be `none`', () => {
  const app = (body: string) => `app "A"\n  home S\ntype R\n  id: Id\n  group: Text\ntable rows: R\napi GET /rows\n  allow anyone\n  return rows\nscreen S\n  data rows: [R] = GET /rows\n${body}`;
  const result = built(app('  list r in rows\n    text "{r.group} {count(x in rows where x.group == r.group and x.id != r.id)}"\n'));
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.files.get('S.tsx')!, /matching\(rows\.data \?\? \[\]|matching\(/);
  typecheck(new Map([['grouped', result.files]]));
  const gaps = built(app('  let one = first(r in rows)\n  let some = [one]\n  text count(x in some where x.group == "a")\n'));
  assert.deepEqual(gaps.diagnostics, []);
  assert.doesNotMatch(gaps.files.get('S.tsx')!, /matching\(/);
});

test('a button or form of a page does not reach another api either', async () => {
  const root = site();
  put(
    root,
    'lakon/site.lakon',
    `site "S"
type Hit
  id: Id
  by: Text
table hits: Hit
api POST /reset/all
  allow anyone
  add h: Hit = {by: "all"}
api POST /reset/{name}
  allow anyone
  add h: Hit = {by: name}
page Home at "/"
  text "x"
page One(name: Text) at "/r/{name}"
  button "Reset {name}" -> POST /reset/{name}
`,
  );
  await serving(root, async (at) => {
    assert.match(await (await fetch(`${at}/r/soup`)).text(), /Reset soup/);
    assert.doesNotMatch(await (await fetch(`${at}/r/all`)).text(), /Reset all|data-send/);
  });
});

test('what a page hides is in no sitemap, feed or llms.txt that the server writes', async () => {
  const root = site();
  put(
    root,
    'lakon/site.lakon',
    `site "S"
type Story
  id: Id
  title: Text
  published: Bool
  date: Date
table stories: Story
api GET /stories
  allow anyone
  return s in stories sort s.date desc
api GET /stories/{id}
  allow anyone
  load s: Story = id
  require s.published else 404
  return s
api POST /stories
  allow anyone
  input title: Text
  input published: Bool
  add s: Story = {title: title, published: published, date: today}
  return s
page News at "/"
  title "News"
  data stories: [Story] = GET /stories
  list s in stories where s.published limit 20 -> go StoryPage(s.id)
    text s.title
page StoryPage(id: Id) at "/news/{id}"
  data story: Story = GET /stories/{id}
  title story.title
  text story.title title
`,
  );
  rmSync(join(root, 'lakon/guides'), { recursive: true });
  await serving(root, async (at) => {
    const add = async (title: string, published: boolean) =>
      ((await (await fetch(`${at}/_api/stories`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, published }) })).json()) as { id: string }).id;
    const [shown, hidden] = [await add('Open news', true), await add('Secret draft', false)];
    for (const file of ['/sitemap.xml', '/feed.xml', '/llms.txt']) {
      const text = await (await fetch(at + file)).text();
      assert.ok(text.includes(shown), `${file} ${text}`);
      assert.ok(!text.includes(hidden) && !text.includes('Secret draft'), `${file} ${text}`);
    }
  });
});

test('a state named as a `view` does not stand in front of its component', () => {
  const screen = built('app "A"\n  home S\nview Line(text: Text)\n  text text\nscreen S\n  state Line: Text = "a"\n  use Line(text: Line)\n').files.get('S.tsx')!;
  assert.match(screen, /import Line\$ from '\.\/Line';/);
  assert.match(screen, /<Line\$ text=\{Line\} \/>/);
});
