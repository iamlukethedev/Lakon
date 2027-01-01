// The look: what the screens list says of parameters, `theme` in `app`, and the `image` view.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { compile } from '../src/compile.ts';
import { typecheck } from './support.ts';

const build = (text: string) => compile([{ file: 'a.lakon', text }]);
const clean = (text: string) => {
  const built = build(text);
  assert.deepEqual(built.diagnostics.map((d) => d.message), []);
  return built.files;
};

const linked = `screen Home
  text "Hi"

screen Detail(id: Id, note: Text?)
  text id
`;

test('the screens list names each parameter, and those that may be left out', () => {
  const files = clean(linked);
  const index = files.get('index.ts')!;
  assert.match(index, /\{ name: 'Home', component: HomeScreen as ComponentType<object>, title: 'Home' \},/);
  assert.match(index, /title: 'Detail', params: \['id', 'note'\], optional: \['note'\] \},/);
  typecheck(new Map([['params', files]]));
});

const app = (theme: string) => `app "Shop"
  home Home
  ${theme}

screen Home
  text "Hi"
`;

test('`theme` takes one colour and, if wanted, a character', () => {
  const plain = clean(app('currency EUR'));
  assert.doesNotMatch(plain.get('_app.tsx')!, /theme/);
  assert.match(clean(app('theme "#0f766e"')).get('_app.tsx')!, /theme=\{\{ color: '#0f766e' \}\}/);
  const soft = clean(app('theme "#ABC" soft'));
  assert.match(soft.get('_app.tsx')!, /theme=\{\{ color: '#abc', character: 'soft' \}\}/);
  typecheck(new Map([['theme', soft]]));
});

test('a theme that is not a colour, or a character there is none of, is refused', () => {
  const messages = (theme: string) => build(app(theme)).diagnostics.map((d) => d.message);
  for (const wrong of ['"teal"', '"#12"', '"#12345"', '"#0f766g"', '"0f766e"']) {
    assert.match(messages(`theme ${wrong}`).join(), /is not a colour. Write `#` and six hex digits/, wrong);
  }
  assert.match(messages('theme "#0f766e" round').join(), /not a character of a theme. Write `soft` or `sharp`/);
  assert.match(messages('theme teal').join(), /A theme is one colour in quotes/);
  assert.match(build(app('theme "#000"\n  theme "#fff"')).diagnostics.map((d) => d.message).join(), /already a `theme` line/);
});

const pictures = `type Person
  id: Id
  name: Text
  photo: Text?
  born: Date

table people: Person

api GET /people
  allow anyone
  return p in people

screen Home
  data people: [Person] = GET /people
  image "https://example.org/a.jpg" "The shop front" wide
  list p in people
    row
      image p.photo "Photo of {p.name}" round small
      image p.photo "Photo of {p.name}" round when p.name != ""
    image p.photo "Photo of {p.name}" small if p.name == "a" else muted
`;

test('`image` shows a picture at an address, with what it shows', () => {
  const files = clean(pictures);
  const screen = files.get('Home.tsx')!;
  assert.match(screen, /<Picture uri=(\{'|")https:\/\/example\.org\/a\.jpg('\}|") label="The shop front" wide \/>/);
  assert.match(screen, /<Picture uri=\{p\.photo[^}]*\} label=\{[^\n]*\} variant="caption" round \/>/);
  typecheck(new Map([['pictures', files]]));
});

test('`image` needs text, a description and its own style words', () => {
  const messages = (line: string) => build(`screen Home\n  ${line}\n`).diagnostics.map((d) => d.message).join();
  assert.match(messages('image 4 "Four"'), /`image` shows the https address in a Text, not a Number/);
  assert.match(messages('image "https://example.org/a.png"'), /Expected what the picture shows in quotes/);
  assert.match(messages('image "https://example.org/a.png" "A" bold'), /`bold` does not apply to `image`/);
  assert.match(messages('text "A" round'), /`round` does not apply to `text`/);
  assert.match(messages('image "https://example.org/a.png" "A" -> back'), /`image` cannot take an action/);
});

test('the `app` block in the spec compiles', () => {
  const spec = readFileSync(new URL('../APP.md', import.meta.url), 'utf8');
  const block = /^```\n(app "[\s\S]*?)^```$/m.exec(spec)![1]!;
  const registration = /^```\n(type Person[\s\S]*?)^```$/m.exec(spec)![1]!;
  const screens = ['Orders', 'Drivers', 'Account', 'Welcome', 'Access'].map((name) => `screen ${name}\n  text "${name}"\n`).join('\n');
  const example = clean(`${block}\n${registration}\n${screens}`);
  // The example checks username availability before password errors, even for blanks.
  const join = example.get('SignUp.tsx')!;
  assert.match(join, /registration="password"\s+passwordLast/);
  assert.match(join, /rules.required\(['"]Short['"]\)/);
  assert.match(join, /value === '' \? ['"]Mismatch['"]/);
  typecheck(new Map([['signupExample', example]]));
  clean(`type Person\n  id: Id\n  email: Email\n  role: admin | driver\n\ntable people: Person\n\n${block.replace('SignUp inline', 'SignUp')}\n${screens}\nscreen SignUp\n  text "SignUp"\n`);
});
