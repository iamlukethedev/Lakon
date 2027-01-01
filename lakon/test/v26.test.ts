// Photos: where one may stand, who may be sent one, and what an app is given to send one.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { compile } from '../src/compile.ts';
import { photoNeeds } from '../src/project.ts';

const BASE = `app "Tools"
  users people: Person
  home S

type Person
  id: Id
  email: Email
  role: member | admin
  face: Photo?

table people: Person

type Tool
  id: Id
  name: Text
  owner: Id
  photo: Photo?
  cover: Photo? public

table tools: Tool
`;

const run = (more: string) => compile([{ file: 'a.lakon', text: `${BASE}\n${more}${/^screen S$/m.test(more) ? '' : '\nscreen S\n  text "x"\n'}` }]);
const said = (more: string) => run(more).diagnostics.map((d) => `${d.code}: ${d.message}`);
const fine = (more: string) => assert.deepEqual(said(more), []);
const refused = (more: string, words: RegExp) => {
  const found = said(more);
  assert.ok(found.some((line) => words.test(line)), `${words} is not in:\n${found.join('\n') || '(no errors)'}`);
};

const api = (allow: string, ...lines: string[]) => `api POST /a${lines.some((line) => /(= |\.id\b == )id\b/.test(line)) ? '/{id}' : ''}\n  allow ${allow}\n${lines.map((line) => `  ${line}`).join('\n')}\n`;
const get = (allow: string, ...lines: string[]) => `api GET /a\n  allow ${allow}\n${lines.map((line) => `  ${line}`).join('\n')}\n`;

test('a picture is added, replaced when one was chosen, and removed with none', () => {
  fine(api('signedIn', 'input photo: Photo?', 'add t: Tool = {name: "x", owner: user.id, photo: photo}', 'return t'));
  fine(api('signedIn', 'input photo: Photo?', 'load t: Tool = id', 'set t.photo = photo when photo != none'));
  fine(api('signedIn', 'input photo: Photo', 'load t: Tool = id', 'set t.photo = photo'));
  fine(api('admin', 'load t: Tool = id', 'set t.photo = none'));
  fine(api('admin', 'load t: Tool = id', 'load o: Tool = t.id', 'set t.photo = o.photo'));
});

test('a set that an untouched box would turn into a removal is refused', () => {
  refused(api('signedIn', 'input photo: Photo?', 'load t: Tool = id', 'set t.photo = photo'), /untouched/);
  refused(api('signedIn', 'input photo: Photo?', 'let p = photo', 'load t: Tool = id', 'set t.photo = p'), /untouched/);
});

test('only signed-in people upload, with a method that has a body, one picture to an input', () => {
  refused(api('anyone', 'input photo: Photo?', 'add t: Tool = {name: "x", owner: "1", photo: photo}'), /Only signed-in people upload/);
  refused(get('signedIn', 'input photo: Photo?', 'return 1'), /takes no picture/);
  refused(api('signedIn', 'input photos: [Photo]', 'return 1'), /bad-photo|bad-type|list/);
  refused(`type Wrap\n  photo: Photo?\n\n${api('signedIn', 'input w: Wrap', 'return 1')}`, /input of its own/);
  refused(api('signedIn', 'input photo: Photo? max 3', 'add t: Tool = {name: "x", owner: user.id, photo: photo}'), /max/);
});

test('a picture is nowhere but in the places for one', () => {
  refused(get('signedIn', 'return t in tools: t.photo'), /only goes in/);
  refused(get('signedIn', 'return t in tools: "{t.photo}"'), /only goes in/);
  refused(get('signedIn', 'return t in tools sort t.photo'), /bad-photo|type-mismatch/);
  refused(get('signedIn', 'return t in tools where t.photo == t.cover'), /only goes in/);
  refused('flow f(id: Id)\n  load t: Tool = id\n  send email to "a@b.co" "Hi" "{t.cover}"\n', /only goes in/);
  refused('flow f(id: Id)\n  load t: Tool = id\n  POST "https://x.example" {picture: t.cover}\n', /only goes in|never sent/);
  refused('flow f(id: Id)\n  load t: Tool = id\n  POST "https://x.example" {tool: t}\n', /never sent to another service/);
  refused('flow f(photo: Photo)\n  load p: Tool = "1"\n', /flow takes no picture|bad-type|bad-photo/i);
  refused('type Bag\n  all: [Photo]\n', /one picture to a field|lists of pictures/i);
  refused('type Deep\n  id: Id\n  tool: Tool\n\ntable deeps: Deep\n', /cannot be stored|bad-table|type/);
  refused('screen S\n  data tools: [Tool] = GET /a\n  list t in tools\n    text "{t.photo}"\n\n' + get('signedIn', 'return tools'), /only goes in/);
  refused('screen S\n  state p: Photo?\n  text "x"\n', /cannot be a `Photo`/);
});

test('`public` is only for a picture of a stored type', () => {
  refused('type X\n  id: Id\n  name: Text public\n', /only for a `Photo`/);
  refused('type X\n  picture: Photo? public\n', /the type a table stores/);
  // Copied from a stored type with `...`, it says nothing wrong.
  fine('type X\n  ...Tool\n  more: Text?\n');
});

test('a picture that is not public never reaches `anyone`', () => {
  const leaks = /`allow anyone` would send `(Tool\.photo|Person\.face)`/;
  refused(get('anyone', 'return tools'), leaks);
  refused(get('anyone', 'return t in tools'), leaks);
  refused(get('anyone', 'return first(tools)'), leaks);
  refused(get('anyone', 'return t in tools: {it: t}'), leaks);
  refused(get('anyone', 'return t in tools: {pic: t.photo}'), leaks);
  refused(get('anyone', 'let all = tools', 'return all'), leaks);
  refused(get('anyone', 'return {n: count(tools), faces: p in people: p.face}'), /bad-photo|only goes in|would send/);
  refused(get('anyone', 'return people'), leaks);
  refused(api('anyone', 'load t: Tool = id', 'return t'), leaks);
  refused(api('anyone', 'load t: Tool = id', 'return {cover: t.cover, photo: t.photo}'), leaks);
  refused(get('anyone', 'return {a: tools}'), leaks);
  refused(get('anyone', 'return t in tools: {...t, n: 1}'), leaks);
  refused(get('anyone', 'let x = {a: {b: tools}}', 'return x.a.b'), leaks);
  refused(get('anyone', 'let x = first(t in tools: {pic: t.photo})', 'return {p: x}'), leaks);
  refused(api('anyone', 'load t: Tool = id', 'add c: Tool = {name: t.name, owner: t.owner}', 'return c'), leaks);
  refused(get('anyone', 'return tools ?? []'), /./);
});

test('what is public, or left out with `as`, reaches anyone', () => {
  fine(`type Shown\n  name: Text\n  cover: Photo?\n\n${get('anyone', 'return tools as Shown')}`);
  fine(get('anyone', 'return t in tools: {name: t.name, cover: t.cover}'));
  fine(api('anyone', 'load t: Tool = id', 'return {cover: t.cover}'));
  fine(get('signedIn', 'return tools'));
  refused(`type Shown\n  name: Text\n  photo: Photo?\n\n${get('anyone', 'return tools as Shown')}`, /would send `Tool\.photo`/);
});

test('a private picture is not moved into a public field', () => {
  refused(api('signedIn', 'load t: Tool = id', 'set t.cover = t.photo'), /is public, and `Tool\.photo` is not/);
  refused(api('signedIn', 'load t: Tool = id', 'add c: Tool = {name: "x", owner: user.id, cover: t.photo}'), /is public/);
  fine(api('signedIn', 'load t: Tool = id', 'set t.photo = t.cover'));
  fine(api('signedIn', 'input cover: Photo', 'load t: Tool = id', 'set t.cover = cover'));
});

const SCREENS = `api GET /tools
  allow signedIn
  return tools

api POST /tools
  allow signedIn
  input name: Text
  input photo: Photo?
  add t: Tool = {name: name, owner: user.id, photo: photo}

screen S
  data tools: [Tool] = GET /tools
  list t in tools
    image t.photo "{t.name}" small square
    text t.name
  image first(tools).cover "Cover" wide square
  form "Add" -> POST /tools
    field name: Text "Name" required
    field photo: Photo? "Photo" max 5
`;

test('an app with a picture field is given the picker, and one without is not', () => {
  const { diagnostics, files, server } = run(SCREENS);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual([...files.keys()].filter((name) => name.startsWith('_photo')), ['_photo-field.tsx', '_photo.tsx', '_photo.web.tsx']);
  const screen = files.get('S.tsx')!;
  assert.match(screen, /import \{ PhotoField, photoReady, type PhotoValue \} from '\.\/_photo';/);
  assert.match(screen, /<PhotoField label="Photo" max=\{5\}/);
  assert.match(screen, /photo: f\.photo\?\.data \|\| null/);
  assert.match(screen, /<Picture uri=\{t\.photo\} label=\{`\$\{t\.name\}`\} variant="caption" square blank \/>/);
  assert.doesNotMatch(screen.split('\n').find((line) => line.includes('label={\'Cover\'}') || line.includes('label="Cover"')) ?? '', /blank/);
  assert.match(server.get('tables.ts')!, /photo: t\.photo\(\)\.optional\(\), cover: t\.photo\(\)\.public\(\)\.optional\(\)/);
  assert.match(server.get('apis.ts')!, /photo: t\.photo\(\)\.optional\(\)/);
  assert.match(server.get('types.ts')!, /photo\?: import\('\.\/runtime\/index\.ts'\)\.Photo \| null;/);
  assert.match(files.get('types.ts')!, /photo\?: string \| null;/);

  const without = compile([{ file: 'a.lakon', text: 'app "A"\n  home S\n\ntype T\n  id: Id\n  name: Text\n\ntable ts: T\n\napi GET /t\n  allow anyone\n  return ts\n\nscreen S\n  data all: [T] = GET /t\n  list t in all\n    text t.name\n' }]);
  assert.deepEqual(without.diagnostics, []);
  assert.ok(![...without.files.keys()].some((name) => name.startsWith('_photo')));
});

test('a type of the project\'s own called `Photo` is that type', () => {
  const found = compile([{ file: 'a.lakon', text: 'type Photo\n  id: Id\n  url: Text\n\ntable photos: Photo\n\napi GET /p\n  allow anyone\n  return photos\n' }]);
  assert.deepEqual(found.diagnostics, []);
});

test('the build names what the project lacks, and passes once it has it', () => {
  const root = mkdtempSync(join(tmpdir(), 'lakon-photo-'));
  try {
    const out = join(root, 'src/lakon/generated');
    mkdirSync(out, { recursive: true });
    const write = (name: string, value: unknown) => writeFileSync(join(root, name), JSON.stringify(value));
    write('package.json', { dependencies: { expo: '~58.0.0' } });
    write('app.json', { expo: { plugins: ['expo-secure-store'] } });
    assert.match(photoNeeds(out)!, /npx expo install expo-image-picker expo-image-manipulator/);
    assert.match(photoNeeds(out)!, /"microphonePermission": false/);
    write('package.json', { dependencies: { expo: '~58.0.0', 'expo-image-picker': '*', 'expo-image-manipulator': '*' } });
    write('app.json', { expo: { plugins: ['expo-image-picker'] } });
    assert.doesNotMatch(photoNeeds(out)!, /npx expo install/);
    write('app.json', { expo: { plugins: [['expo-image-picker', { photosPermission: 'a', cameraPermission: 'b' }]] } });
    assert.match(photoNeeds(out)!, /microphonePermission/);
    write('app.json', { expo: { plugins: [['expo-image-picker', { photosPermission: 'a', cameraPermission: 'b', microphonePermission: false }]] } });
    assert.equal(photoNeeds(out), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a website shows a public picture only, and its forms send none', () => {
  const site = (body: string) => `site "S"\n\n${body}`;
  refused(site('page Home at "/"\n  data all = GET /a\n  list t in all\n    text t.name\n\n' + get('anyone', 'return tools')), /would send `Tool\.photo`/);
  refused(site('page Home at "/"\n  form "Add" -> POST /x\n    field photo: Photo? "Photo"\n\napi POST /x\n  allow anyone\n  input photo: Photo?\n  return 1\n'), /website|Only signed-in/);
  const ok = run(site(`type Shown\n  name: Text\n  cover: Photo?\n\n${get('anyone', 'return tools as Shown')}\npage Home at "/"\n  data all = GET /a\n  list t in all\n    image t.cover "{t.name}" wide square\n    text t.name\n`));
  assert.deepEqual(ok.diagnostics, []);
  assert.ok([...ok.server.values()].some((text) => /blank: true/.test(text)));
});

const flow = (...lines: string[]) => `flow f(id: Id)\n${lines.map((line) => `  ${line}`).join('\n')}\n`;
const COPY = 'add c: Tool = {name: "x", owner: "1", photo: t.photo}';

test('a flow keeps no picture between its steps, so none is lost without a word', () => {
  const by = /keeps a `let` between its steps.*load \w+: Tool = id/;
  refused(flow('let t = first(q in tools where q.id == id)', 'require t != none else "Gone"', COPY), by);
  refused(flow('let all = tools', 'for t in all', `  ${COPY}`), by);
  refused(flow('let o = {p: first(tools).photo}', COPY.replace('t.photo', 'o.p')), /keeps a `let`.*Read the picture where it is used/);
  refused(flow('load t: Tool = id', 'for x in [t]', '  add c: Tool = {name: "x", owner: "1", photo: x.photo}'), /keeps the items of this `for`/);
  fine(flow('load t: Tool = id', COPY));
  fine(flow('for t in tools where t.name == "a"', `  ${COPY}`));
  fine(flow('let names = t in tools: t.name', 'for n in names', '  add c: Tool = {name: n, owner: "1"}'));
});

test('a picture is copied only for someone, and replied only once it is stored', () => {
  const nobody = /`allow anyone` cannot copy a picture/;
  refused(api('anyone', 'load t: Tool = id', 'add c: Tool = {name: "x", owner: "1", cover: t.cover}'), nobody);
  refused(api('anyone', 'load t: Tool = id', 'load u: Tool = t.id', 'set u.cover = t.cover'), nobody);
  fine(api('anyone', 'load t: Tool = id', 'set t.cover = none'));
  const unstored = /not stored yet/;
  refused(api('signedIn', 'input photo: Photo', 'return photo'), unstored);
  refused(api('signedIn', 'input photo: Photo', 'return {p: photo}'), unstored);
  fine(api('signedIn', 'input photo: Photo', 'add t: Tool = {name: "x", owner: user.id, photo: photo}', 'return {p: t.photo}'));
});
