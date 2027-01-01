// `site`, `page` and `content`: what a public website is made of, from the source to the pages a server draws.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';

import { compile } from '../src/compile.ts';
import { copyFolders } from '../src/site-files.ts';
import { lakon, sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const temp = mkdtempSync(join(tmpdir(), 'lakon-site-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const shared = sharedRuntime(temp);

const cli = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [join(lakon, 'src/cli.ts'), ...args], { cwd, encoding: 'utf8' });
const errors = (text: string) => compile([{ file: 'a.lakon', text }]).diagnostics.map((found) => `${found.code}: ${found.message}`);
const read = (file: string) => readFileSync(join(lakon, file), 'utf8');
const example = (file: string) => [...read(file).matchAll(/```\n([\s\S]*?)```/g)].at(-1)![1]!;

test('a menu names pages that are there, by titles that are plain', () => {
  const unknown = errors(SITE.replace('site "S"', 'site "S"\n  menu Hom'));
  assert.ok(unknown.some((error) => /There is no page `Hom`/.test(error)), unknown.join());
  assert.equal(compile([{ file: 'a.lakon', text: SITE.replace('site "S"', 'site "S"\n  menu Hom') }]).diagnostics[0]!.suggestion, 'Home');
  const loaded = errors('site "S"\n  menu Home\ntype G\n  title: Text\ncontent guides: G from "guides/*.md"\npage Home at "/"\n  title "{count(guides)}"\n  text "x"\n');
  assert.ok(loaded.some((error) => /depends on data/.test(error)), loaded.join());
});

test('a view may be on a page and a screen, if a page and a screen can both draw it', () => {
  const source = (inside: string) => `app "A"
  home S
site "A"
view Line(label: Text)
  card
    text label bold
    ${inside}
screen S
  use Line(label: "a")
page Home at "/"
  use Line(label: "b")
`;
  const result = compile([{ file: 'a.lakon', text: source('badge "new" success') }]);
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.files.has('Line.tsx'));
  assert.match(result.server.get('site.ts')!, /function Line\$view\(/);
  typecheck(new Map([['shared', result.files]]));
  writeServer(join(temp, 'shared-view'), shared, result.server);
  typecheckServers(temp, ['shared-view']);
  assert.ok(errors(source('quote "q"')).some((error) => /`quote` is for a `page`/.test(error)));
});

test('`visitor` is the caller under `allow anyone`, also where inputs are checked first, and stays a word where it is one', () => {
  const caller = compile([{ file: 'a.lakon', text: `${SITE}type L\n  id: Id\n  by: Text\ntable likes: L\napi POST /likes\n  allow anyone\n  input note: Text\n  require not any(l in likes where l.by == visitor) else "Once"\n  add l: L = {by: visitor}\n` }]);
  assert.deepEqual(caller.diagnostics, []);
  writeServer(join(temp, 'visitor'), shared, caller.server);
  typecheckServers(temp, ['visitor']);
  const word = compile([{ file: 'a.lakon', text: 'app "A"\n  home S\n  users people: P\ntype P\n  id: Id\n  email: Email\n  role: member | visitor\ntable people: P\napi POST /x/{id}\n  allow member\n  load p: P = id\n  set p.role = visitor\nscreen S\n  button "x" -> signOut when user.role == visitor\n' }]);
  assert.deepEqual(word.diagnostics, []);
});

test('the Salt & Smoke example builds, type checks and serves every page it links to', async () => {
  const folder = join(temp, 'salt');
  const built = cli(lakon, 'build', 'examples/salt-and-smoke', '--out', join(folder, 'client'), '--server-out', join(folder, 'server'));
  assert.equal(built.status, 0, built.stdout + built.stderr);
  typecheckServers(folder, ['server']);
  await served(join(folder, 'server'), async (at) => {
    const seen = new Set(['/']);
    for (const path of seen) {
      const reply = await fetch(at + path);
      assert.equal(reply.status, 200, path);
      for (const [, href] of (await reply.text()).matchAll(/(?:href|src)="(\/[^"#]*)/g)) seen.add(href!.replaceAll('&amp;', '&'));
    }
    assert.ok(seen.has('/techniques/fire/a-fire-that-lasts'));
  });
  // Told its address, it lists every page for a search engine and a reader of feeds.
  await served(join(folder, 'server'), async (at) => {
    for (const file of ['sitemap.xml', 'feed.xml', 'llms.txt']) {
      const reply = await fetch(`${at}/${file}`);
      assert.equal(reply.status, 200, file);
      const listed = [...(await reply.text()).matchAll(/https:\/\/salt\.example(\/[^<)\s"]*)/g)].map((found) => found[1]!);
      if (file !== 'feed.xml') for (const path of ['/recipes/ember-peaches', '/techniques/fire/a-fire-that-lasts', '/techniques/ahead/salting-ahead']) assert.ok(listed.includes(path), `${file} lacks ${path}: ${listed}`);
      assert.ok(listed.length > 3, file);
      for (const path of listed) assert.equal((await fetch(at + path)).status, 200, `${file}: ${path}`);
    }
  }, { LAKON_SITE_URL: 'https://salt.example' });
});

const PAGES = ['pilot-a', 'pilot-b', 'pilot-c'];
const SOURCES = [...PAGES.map((name) => [name, read(`test/corpus/site/${name}.lakon`)]), ['site-md', example('SITE.md')]] as const;

test('sites that models wrote, and the example of SITE.md, compile and type check', () => {
  for (const [name, text] of SOURCES) {
    const result = compile([{ file: `${name}.lakon`, text: text! }]);
    assert.deepEqual(result.diagnostics, [], name);
    writeServer(join(temp, name!), shared, result.server);
  }
  typecheckServers(temp, SOURCES.map(([name]) => name!));
});

const SITE = 'site "S"\n\npage Home at "/"\n  text "x"\n';

/** What is wrong with the lines added under the smallest site, and a part of what is said of it. */
const WRONG: [string, string, RegExp][] = [
  ['`visitor` outside `allow anyone`', 'type T\n  id: Id\n  by: Text\ntable t: T\napi POST /t\n  add x: T = {by: visitor}\n', /`visitor` tells one caller from another/],
  ['`visitor` on a page', '  text visitor\n', /`visitor` tells one caller/],
  ['a page that loads what reads `visitor`', 'type N\n  by: Text\napi GET /me\n  allow anyone\n  return {by: visitor}\npage Me at "/me"\n  data n: N = GET /me\n  text n.by\n', /cannot depend on `visitor`/],
  ['an address the server keeps', 'page A at "/app"\n  text "x"\n', /are taken/],
  ['two pages at one address', 'page A at "/"\n  text "x"\n', /has this address already/],
  ['a parameter the address misses', 'page A(id: Text) at "/a"\n  text id\n', /Every parameter is in the address/],
  ['a menu page with parameters', 'page A(id: Text) at "/a/{id}"\n  text id\n', /takes parameters/],
  ['a form field that reads another', 'api POST /x\n  allow anyone\n  input a: Text\n  input b: Text?\npage A at "/a"\n  form "Go" -> POST /x\n    field a: Text "A"\n    field b: Text? "B" when a != ""\n', /a form's fields cannot depend on each other/],
  ['a `date` on a page', 'page A at "/a"\n  state d: Text = ""\n  date d "D"\n', /A page has no `date`/],
  ['a page calling an api for some', 'api GET /x\n  allow signedIn\n  return 1\npage A at "/a"\n  data x: Number = GET /x\n  text x\n', /only call APIs that `allow anyone`/],
  ['a state that cannot be in an address', 'page A at "/a"\n  state d: Date? = none\n  text "x"\n', /kept in its address/],
  ['a `pick` on a page', 'page A at "/a"\n  state s: Id? = none\n  pick s "P" from x in [{id: 1}]: x.id\n', /A page has no `pick`/],
  ['a `tick` on a page', 'page A at "/a"\n  state s: [Number] = []\n  list n in [1]\n    tick s n "T"\n', /A page has no `tick`/],
  ['`rows` on a page', 'type L\n  a: Text\napi POST /x\n  allow anyone\n  input lines: [L]\npage A at "/a"\n  form "Go" -> POST /x\n    rows lines "Lines"\n      field a: Text "A"\n', /A page has no `rows`/],
  ['content in a screen', 'app "A"\n  home S\ntype G\n  title: Text\ncontent guides: G from "guides/*.md"\nscreen S\n  text count(guides)\n', /content, which only pages read/],
  ['an `aside` on a screen', 'app "A"\nscreen S\n  aside "x"\n    text "a"\n', /`aside` is for a `page`/],
];

test('what is wrong in a site is said in words that fix it', () => {
  assert.deepEqual(errors(SITE), []);
  for (const [name, lines, message] of WRONG) {
    const head = name === 'a menu page with parameters' ? SITE.replace('site "S"', 'site "S"\n  menu A') : SITE;
    const found = errors(lines.startsWith('  ') ? head + lines : `${head}\n${lines}`);
    assert.ok(found.some((error) => message.test(error)), `${name}: ${found.join('\n')}`);
  }
});

/** Runs the built folder as production would, and stops it when the test is done. */
async function served(folder: string, work: (at: string) => Promise<void>, more: Record<string, string> = {}): Promise<void> {
  const child = spawn(process.execPath, ['--experimental-strip-types', 'main.ts'], { cwd: folder, env: { ...process.env, PORT: '0', LAKON_SECRET: 'a'.repeat(40), NODE_NO_WARNINGS: '1', ...more } });
  let said = '';
  child.stderr.on('data', (chunk) => (said += chunk));
  try {
    const at = await new Promise<string>((done, fail) => {
      child.stdout.on('data', (chunk) => {
        said += chunk;
        const found = /Listening on (http:\S+)/.exec(said);
        if (found) done(found[1]!);
      });
      child.once('exit', () => fail(new Error(said)));
    });
    await work(at);
  } finally {
    // The next test step may write to the same SQLite file immediately.
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
}

test('empty messages on a page respect their own conditions without hiding rows', async () => {
  const text = `site "Results"
page Home at "/"
  let enabled = false
  list n in [1, 2] where n > 3
    text n
    empty "No matches" when enabled
  bars b in [1, 2] where b > 3: "{b}", b
  empty "Nothing to plot" when not enabled
  list n in [5]
    text "Value {n}"
    empty "Not shown" when enabled
`;
  const result = compile([{ file: 'messages.lakon', text }]);
  assert.deepEqual(result.diagnostics, []);
  const folder = join(temp, 'messages');
  writeServer(folder, shared, result.server);
  typecheckServers(temp, ['messages']);
  await served(folder, async at => {
    const response = await fetch(at + '/');
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Nothing to plot/);
    assert.match(html, /Value 5/);
    assert.doesNotMatch(html, /No matches|Not shown/);
  });
});

test('`lakon new --site` makes a site that builds and runs with only Node', async () => {
  const made = cli(temp, 'new', 'my-site', '--site');
  assert.equal(made.status, 0, made.stdout + made.stderr);
  const root = join(temp, 'my-site');
  assert.ok(!existsSync(join(root, 'src')) && !existsSync(join(root, 'app.json')));
  assert.equal(cli(root, 'check').status, 0);
  assert.equal(cli(root, 'build').status, 0);
  await served(join(root, 'server'), async (at) => {
    const get = async (path: string) => {
      const reply = await fetch(at + path);
      return [reply.status, await reply.text()] as const;
    };
    assert.match((await get('/'))[1], /Make it well[\s\S]*Season a cast iron pan/);
    assert.match((await get('/guides?q=board'))[1], /Oil a wooden board/);
    assert.doesNotMatch((await get('/guides?level=medium'))[1], /Oil a wooden board/);
    assert.match((await get('/guides/sharpen-a-knife'))[1], /Find the angle/);
    assert.equal((await get('/guides/none-such'))[0], 404);
  });

  // A file gone from the source goes from the build, and a wrong one stops it.
  const guides = join(root, 'lakon/guides');
  rmSync(join(guides, 'oil-a-board.md'));
  assert.equal(cli(root, 'build').status, 0);
  assert.deepEqual(readdirSync(join(root, 'server/content/guides')).length, 2);
  writeFileSync(join(guides, 'bad.md'), '---\ntitle: Bad\n---\n');
  const bad = cli(root, 'check');
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /guides\/bad\.md[^\n]*summary/);
  // As the editor reads it.
  const [found] = JSON.parse(cli(root, 'check', '--json').stdout);
  assert.deepEqual([found.file, found.code, found.column], ['lakon/guides/bad.md', 'bad-content', 1]);
  assert.ok(found.line >= 1 && found.length === 1);
});

test('the pages the models wrote draw what is in the tables, and a like counts', async () => {
  const folder = join(temp, 'served-pilot-b');
  const file = 'pilot-b.lakon';
  const result = compile([{ file, text: read('test/corpus/site/' + file) }]);
  assert.deepEqual(result.diagnostics, []);
  writeServer(folder, shared, result.server);
  mkdirSync(join(temp, 'notes/techniques'), { recursive: true });
  writeFileSync(join(temp, 'notes/techniques/dry-brining.md'), '---\ntitle: Dry brining\nsummary: Salt early.\nlevel: beginner\ndate: 2026-12-01\n---\n## Why\n\nSalt **early**.\n');
  copyFolders([{ file: join(temp, 'notes/site.lakon'), from: 'techniques', to: 'content/techniques' }], folder);
  await served(folder, async () => {});
  const db = new DatabaseSync(join(folder, 'app.db'));
  const recipe = { id: '1', slug: 'brisket', title: 'Brisket', cook: 'Ada', createdAt: '2026-11-01', minutes: 30, difficulty: 'hard', vegetarian: false, tags: ['smoke'], ingredients: ['salt'], steps: [{ n: 1, instruction: 'Cook' }], picture: null, likes: 9 };
  db.prepare('insert into t_recipes(id,data) values(?,?)').run('1', JSON.stringify(recipe));
  db.close();
  await served(folder, async (at) => {
    for (const [path, text] of [['/', /Brisket/], ['/recipes?difficulty=hard', /1 recipes/], ['/recipes/brisket', /9 likes/], ['/techniques/dry-brining', /<strong>early<\/strong>/]] as const) {
      assert.match(await (await fetch(at + path)).text(), text, path);
    }
    assert.equal((await fetch(`${at}/recipes/none-such`)).status, 404);
    assert.equal((await fetch(`${at}/_api/recipes/1/like`, { method: 'POST' })).status, 200);
    assert.match(await (await fetch(`${at}/recipes/brisket`)).text(), /10 likes/);
  });
  await served(folder, async (at) => {
    assert.match(await (await fetch(`${at}/sitemap.xml`)).text(), /notes\.example\/recipes\/brisket<[\s\S]*/);
    assert.match(await (await fetch(`${at}/sitemap.xml`)).text(), /notes\.example\/techniques\/dry-brining</);
  }, { LAKON_SITE_URL: 'https://notes.example' });
});

test('a screen may `select` from the values of a list, and one `theme` colours app and site', () => {
  const source = `app "A"
  theme "#0f766e" sharp
  home Things
type T
  id: Id
  kind: Text
table things: T
api GET /things
  allow anyone
  return things
screen Things
  data things: [T] = GET /things
  state kind: Text? = none
  select kind "Kind" from unique(t in things sort t.kind: t.kind)
  list t in things where kind == none or t.kind == kind
    text t.kind
site "A"
page Home at "/"
  text "x"
`;
  const result = compile([{ file: 'a.lakon', text: source }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.server.get('site.ts')!, /theme: makeTheme\(\{ color: '#0f766e', character: 'sharp' \}\)/);
  typecheck(new Map([['select', result.files]]));
});

test('`lakon spec --site` prints the site rules after the language', () => {
  const printed = cli(temp, 'spec', '--site').stdout;
  assert.ok(printed.startsWith(read('SPEC.md')) && printed.endsWith(read('SITE.md')));
  // What only apps have is not in it, and is in what `spec` prints.
  const app = cli(temp, 'spec').stdout;
  assert.ok(app.startsWith(read('SPEC.md')) && app.endsWith(read('APP.md')));
  for (const only of [/\| `pick /, /\| `tick /, /\| `date name/, /^`rows`/m, /signOut/, /^  tabs /m]) {
    assert.match(app, only);
    assert.doesNotMatch(printed, only);
  }
});

const BAD = `site "Rows"

type Thing
  id: Id
  slug: Text
  name: Text
  date: Date

table things: Thing

api GET /things
  allow anyone
  return things

api GET /things/{slug}
  allow anyone
  let thing = first(t in things where t.slug == slug)
  require thing != none else 404
  return thing

api POST /things
  allow anyone
  input slug: Text
  input name: Text
  add thing: Thing = {slug: slug, name: name, date: today}
  return thing

page Home at "/"
  data things: [Thing] = GET /things
  list t in things -> go One(t.slug)
    text t.name
  link "Deep" -> go Deep("x")

page One(slug: Text) at "/one/{slug}"
  data thing: Thing = GET /things/{slug}
  title thing.name
  text thing.name

page Deep(slug: Text) at "/deep/{slug}"
  data things: [Thing] = GET /things
  text slug
`;

test('a row that cannot be an address fails no page, sitemap or feed', async () => {
  const folder = join(temp, 'rows');
  const result = compile([{ file: 'site.lakon', text: BAD }]);
  assert.deepEqual(result.diagnostics, []);
  writeServer(folder, shared, result.server);
  typecheckServers(temp, ['rows']);
  await served(folder, async (at) => {
    for (const [slug, name] of [['..', 'Dots'], ['.', 'Dot'], ['a/../b', 'Deep dots'], ['fine', 'Fine']]) {
      const added = await fetch(`${at}/_api/things`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug, name }) });
      assert.equal(added.status, 200, await added.text());
    }
    // As a row written by something else: half a character in both.
    const db = new DatabaseSync(join(folder, 'app.db'));
    db.prepare('insert into t_things(id,data) values(?,?)').run('9', JSON.stringify({ id: '9', slug: 'x\ud83d', name: 'Half \udc00', date: '2026-12-01' }));
    db.close();
    const home = await fetch(`${at}/`);
    const text = await home.text();
    assert.equal(home.status, 200, text);
    assert.match(text, /href="\/one\/fine"/);
    assert.doesNotMatch(text, /href="[^"]*\/(\.|\.\.|%2E|%2E%2E)(\/|")/i);
    for (const file of ['/sitemap.xml', '/llms.txt', '/feed.xml']) {
      const reply = await fetch(at + file);
      assert.equal(reply.status, 200, file);
      assert.match(await reply.text(), /\/one\/fine\b/, file);
    }
    // Half a character in an address is no row, and no failure.
    for (const path of ['/one/%ED%A0%BD', '/one/%F0%9F', '/?q=%ED%A0%BD']) assert.ok((await fetch(at + path)).status < 500, path);
  }, { LAKON_SITE_URL: 'https://rows.example' });
});

test('the helpers for addresses take any stored text', async () => {
  const pure = await import('../../app/src/lakon/pure.ts');
  assert.equal(pure.urlPart('\ud83d'), '%EF%BF%BD');
  assert.equal(pure.urlPart('..'), '%EF%BF%BD');
  assert.equal(pure.urlPart('a b/c'), 'a%20b%2Fc');
  assert.equal(pure.path`/search?q=${'ok \ud83d'}`, '/search?q=ok%20%EF%BF%BD');
  assert.equal(pure.path`/things/${'..'}`, '/things/%EF%BF%BD');
  assert.equal(pure.path`/search?q=${'..'}`, '/search?q=..');
  assert.equal(pure.urlPart('\ude00x\ud83d\ude00'), '%EF%BF%BDx%F0%9F%98%80');
});

test('the build says what the sitemap leaves out, and that it needs the address', () => {
  const root = join(temp, 'noted');
  mkdirSync(join(root, 'lakon'), { recursive: true });
  writeFileSync(join(root, 'lakon/site.lakon'), `${BAD}\npage Two(a: Text, b: Text) at "/two/{a}/{b}"\n  text "{a}{b}"\n`);
  const built = cli(root, 'build');
  assert.equal(built.status, 0, built.stdout + built.stderr);
  assert.match(built.stdout, /site\.lakon:\d+ note: the sitemap and feed leave out page `Two`: its address has two parameters/);
  assert.match(built.stdout, /site\.lakon:\d+ note: the sitemap and feed leave out page `Deep`/);
  assert.doesNotMatch(built.stdout, /leave out page `One`/);
  assert.match(built.stdout, /LAKON_SITE_URL/);
  assert.deepEqual(JSON.parse(cli(root, 'build', '--json').stdout), []);
});

test('the command `build` prints starts the server as it stands, with no secret', async () => {
  const where = join(temp, "a folder's (place)");
  mkdirSync(where);
  assert.equal(cli(where, 'new', 'my site', '--site').status, 0);
  const root = join(where, 'my site');
  const built = cli(root, 'build');
  const command = /start it with `([^`]+)`/.exec(built.stdout)?.[1];
  assert.ok(command, built.stdout);
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: '0' };
  delete env['LAKON_SECRET'];
  const child = spawn('/bin/sh', ['-c', `exec ${command}`], { cwd: root, env });
  let said = '';
  try {
    await new Promise<void>((done, fail) => {
      for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', (chunk) => {
          said += chunk;
          if (/Listening on /.test(said)) done();
        });
      }
      child.once('exit', () => fail(new Error(said)));
    });
  } finally {
    child.kill();
  }
});

test('a misspelt `page` is the one thing said, not also that the site has no `/`', () => {
  assert.deepEqual(errors('site "S"\npagex Home at "/"\n  text "x"\n').map((error) => error.split(':')[0]), ['unknown-keyword']);
});

/** Runs the command `build` printed, with no secret in the environment, until the server listens. */
async function asPrinted(root: string, work: (at: string, said: () => string) => Promise<void>): Promise<void> {
  const built = cli(root, 'build');
  const command = /start it with `([^`]+)`/.exec(built.stdout)?.[1];
  assert.ok(command, built.stdout + built.stderr);
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: '0', NODE_NO_WARNINGS: '1' };
  delete env['LAKON_SECRET'];
  const child = spawn('/bin/sh', ['-c', `exec ${command}`], { cwd: root, env });
  let said = '';
  try {
    const at = await new Promise<string>((done, fail) => {
      for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', (chunk) => {
          said += chunk;
          const found = /Listening on (http:\S+)/.exec(said);
          if (found) done(found[1]!);
        });
      }
      child.once('exit', () => fail(new Error(said)));
    });
    await work(at, () => said);
  } finally {
    const gone = new Promise((done) => child.once('exit', done));
    child.kill();
    await gone;
  }
}

test('a site that counts one like each makes its secret at the first, and keeps it', async () => {
  const root = join(temp, 'trail');
  mkdirSync(join(root, 'lakon/walks'), { recursive: true });
  writeFileSync(join(root, 'lakon/site.lakon'), example('SITE.md'));
  writeFileSync(join(root, 'lakon/walks/cliff.md'), '---\ntitle: Cliff\nsummary: Up.\narea: North\nkm: 3\ndate: 2026-12-01\npicture: /files/none.svg\n---\nWalk.\n');
  const file = join(root, 'app.db.secret');
  const likes = async (at: string) => {
    assert.equal((await fetch(`${at}/_api/likes/cliff`, { method: 'POST' })).status, 204);
    return ((await (await fetch(`${at}/_api/likes/cliff`)).json()) as { count: number }).count;
  };
  await asPrinted(root, async (at, said) => {
    assert.ok(!existsSync(file));
    assert.equal(await likes(at), 1);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(said().split('\n').filter((line) => line.includes('app.db.secret')).length, 1, said());
  });
  const kept = readFileSync(file, 'utf8');
  await asPrinted(root, async (at) => assert.equal(await likes(at), 1, 'the same visitor after a restart'));
  assert.equal(readFileSync(file, 'utf8'), kept);
});
