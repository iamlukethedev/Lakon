import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { clean } from './behaviour-support.ts';

test('the account example works with the app declaration', () => {
  const book = readFileSync(new URL('../APP.md', import.meta.url), 'utf8');
  const blocks = [...book.matchAll(/^```\n([\s\S]*?)^```$/gm)].map(match => match[1]!);
  const account = blocks.find(block => block.startsWith('type Person\n'));
  assert.ok(account);
  assert.equal(account.match(/^  input .*: Password/gm)?.length, 1);
  assert.match(account, /^    field .*: Password .* confirm "Repeat"/m);
  const passwordRule = book.split('\n').find(line => line.startsWith('- Password'));
  assert.match(passwordRule!, /no expressions or repeat inputs/i);
  const compiled = clean([blocks.find(block => block.startsWith('app "')), account,
    ...['Orders', 'Drivers', 'Account', 'Welcome', 'Access'].map(name => `screen ${name}\n  text "${name}"\n`)].join('\n'));
  const app = compiled.files.get('_app.tsx')!;
  assert.match(app, /visitorStart=\{'Welcome'\}/);
  assert.match(app, /visitorTabs=\{\['Welcome', 'Access'\]\}/);
  assert.match(app, /signInPage=\{'Access'\}/);
  assert.match(app, /inlineJoin=\{'SignUp'\}/);
  assert.match(app, /signOutTo=\{'Welcome'\}/);
  assert.ok([...compiled.files.values()].some(code => code.includes("Complete every field.")));
});

test('username provisioning shows how to supply required account fields', () => {
  const book = readFileSync(new URL('../APP.md', import.meta.url), 'utf8');
  const command = book.match(/`lakon add-user [^`]+`/)?.[0];
  assert.ok(command);
  assert.match(command, /\[--field name=value\]\.\.\./);
});

test('the public redirect example supplies a separate refusal for both directions', () => {
  const book = readFileSync(new URL('../APP.md', import.meta.url), 'utf8');
  const rule = book.match(/`(public Join guest\(Denied\)[^`]+)`/)?.[1];
  assert.ok(rule);
  const blocks = [...book.matchAll(/^```\n([\s\S]*?)^```$/gm)].map(match => match[1]!);
  const users = blocks.find(block => block.startsWith('type Person\n'))!.split('api POST')[0];
  const compiled = clean(`app "Library"
  users people: Person
  home Books
  ${rule}

${users}
screen Books
  button "Exit" -> signOut

screen Join
  button "Sign in" -> signIn

screen Denied standalone
  text "Access denied"
  button "Sign in" -> signIn
`);
  const app = compiled.files.get('_app.tsx')!;
  assert.match(app, /guestRedirects=\{\[\['Join', 'Denied'\]\]\}/);
  assert.match(app, /visitorHome=\{'Denied'\}/);
});

test('the login label example uses the default username policy and explains case and spaces', () => {
  const book = readFileSync(new URL('../APP.md', import.meta.url), 'utf8');
  const rule = book.split('\n').find(line => line.startsWith('- `users`'))!;
  assert.match(rule, /Person labels/);
  assert.match(rule, /trims.*ignores case/);
  assert.match(rule, /`spaces`.*`exact`.*`distinct`/);
  assert.match(rule, /choose one.*`exact` keeps case and spaces/i);
});
