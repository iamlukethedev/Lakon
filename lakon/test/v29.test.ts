// 0.8.0: sign-in by password, as an option that one word turns on.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { compile } from '../src/compile.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const folder = mkdtempSync(join(tmpdir(), 'lakon-v29-'));
after(() => rmSync(folder, { recursive: true, force: true }));
const shared = sharedRuntime(folder);

const APP = `app "Club"
  users people: Person
  public Register
  home Home

type Person
  id: Id
  name: Text max 80
  email: Email
  role: member | manager
  password: Password

api POST /register
  allow anyone
  input name: Text max 80
  input email: Email
  input password: Password
  require not any(p in people where p.email == email) else "That email is already registered."
  add person: Person = {name: name, email: email, role: member, password: password}
  return {ok: true}

api POST /people
  allow manager
  input name: Text max 80
  input email: Email
  input secret: Password
  add person: Person = {name: name, email: email, role: member, password: secret}
  return person

api GET /me
  allow signedIn
  load me: Person = user.id
  return {...me}

screen Home
  data me = GET /me
  text me.name title
  form "Add member" -> POST /people then toast "Added" when user.role == manager
    field name: Text "Name" required
    field email: Email "Email" required
    field secret: Password "Starting password"

screen Register
  form "Register" -> POST /register
    field name: Text "Name" required
    field email: Email "Email" required
    field password: Password "Password" else "Use 8 characters or more."
`;

const build = (text: string) => compile([{ file: 'app.lakon', text }]);
const codes = (text: string) => build(text).diagnostics.map((d) => d.code);
const swap = (from: string, to: string) => {
  assert.ok(APP.includes(from), from);
  return APP.replace(from, to);
};

test('an app with a password type-checks, and keeps it out of everything but the add and the form', () => {
  const result = build(APP);
  assert.deepEqual(result.diagnostics, []);
  writeServer(join(folder, 'club'), shared, result.server);
  typecheckServers(folder, ['club']);
  typecheck(new Map([['club', result.files]]));
  const apis = result.server.get('apis.ts')!;
  assert.match(apis, /password: t\.password\(\)/);
  assert.match(apis, /ctx\.add\(tables\.people, \{ name: ctx\.inputs\.name, email: ctx\.inputs\.email, role: 'member' \}, ctx\.inputs\.password\)/);
  // Neither the row's shape nor what `{...me}` returns has it.
  assert.doesNotMatch(result.server.get('tables.ts')!, /password/i);
  assert.match(apis, /return \{ id: me\.id, name: me\.name, email: me\.email, role: me\.role \};/);
  assert.match(result.server.get('main.ts')!, /password: 'password' \}/);
  const all = [...result.files].filter(([file]) => !file.includes('/')).map(([, code]) => code).join('\n');
  assert.match(all, /<PasswordField label="Starting password" autoComplete="new-password"/);
  assert.match(all, /autoComplete="username"/);
  // Only the form that registers hands on to sign-in.
  assert.equal(all.match(/signInWith\(f\./g)!.length, 1);
  assert.match(all, /signInWith\(f\.email, f\.password\);/);
  assert.match(all, /secret=\{\['secret'\]\}/);
});

test('without the word, nothing of passwords is generated', () => {
  const plain = APP.replace('  password: Password\n', '').replaceAll(/  input (password|secret): Password\n/g, '').replaceAll(/, password: (password|secret)\}/g, '}').replaceAll(/    field (password|secret): Password[^\n]*\n/g, '');
  const result = build(plain);
  assert.deepEqual(result.diagnostics, []);
  const all = [...result.server].concat([...result.files].filter(([file]) => !file.includes('/'))).map(([, code]) => code).join('\n');
  assert.doesNotMatch(all, /password|signInWith/i);
});

test('a password is only written', () => {
  const refused: [string, string][] = [
    ['reading it back', swap('return person', 'return {p: person.password}')],
    ['an item of another name', swap('return person', 'return {p: secret}')],
    ['a `let`', swap('  return person\n', '  let kept = secret\n  return person\n')],
    ['a condition', swap('  return person\n', '  require secret != name else "No"\n  return person\n')],
    ['text', swap('  return person\n', '  send email to email "Hello" "{secret}"\n  return person\n')],
    ['another field', swap('{name: name, email: email, role: member, password: secret}', '{name: secret, email: email, role: member, password: secret}')],
    ['a `set`', swap('  return person\n', '  set person.password = secret\n  return person\n')],
    ['stored from text', swap('password: secret}', 'password: name}')],
    ['written out', swap('password: secret}', 'password: "starting one"}')],
    ['left out of an `add`', swap('role: member, password: secret}', 'role: member}')],
    ['not stored', swap('  add person: Person = {name: name, email: email, role: member, password: secret}\n  return person\n', '  return {ok: true}\n')],
    ['two inputs', swap('  input secret: Password\n', '  input secret: Password\n  input other: Password\n')],
    ['a default', swap('input secret: Password', 'input secret: Password = "starting one"')],
    ['a weak minimum', swap('input secret: Password', 'input secret: Password min 7')],
    ['optional', swap('input secret: Password', 'input secret: Password?')],
    ['optional in the type', swap('  password: Password\n', '  password: Password?\n')],
    ['a list', swap('input secret: Password', 'input secret: [Password]')],
    ['a `GET`', swap('api POST /people', 'api GET /people')],
    ['a `DELETE`', swap('api POST /people', 'api DELETE /people')],
    ['a box of text into it', swap('field secret: Password "Starting password"', 'field secret: Text "Starting password" required')],
    ['it into text', swap('  input secret: Password\n  add person: Person = {name: name, email: email, role: member, password: secret}', '  input secret: Text\n  add person: Person = {name: secret, email: email, role: member, password: password}')],
    ['shown on the screen', swap('    field secret: Password "Starting password"\n', '    field secret: Password "Starting password"\n    text secret\n')],
    ['in a toast', swap('then toast "Added"', 'then toast "{secret}"')],
    ['started from something', swap('field secret: Password "Starting password"', 'field secret: Password "Starting password" = me.name')],
    ['on a type nobody signs in as', `${APP}\ntype Other\n  id: Id\n  password: Password\n`],
    ['two on the type', swap('  password: Password\n', '  password: Password\n  other: Password\n')],
  ];
  for (const [what, text] of refused) assert.notDeepEqual(codes(text), [], what);
});

test('another type that copies the person leaves the password out without a word', () => {
  const result = build(`${APP}\ntype Card\n  id: Id\n  ...Person\n\napi GET /cards\n  allow manager\n  return p in people as Card\n`);
  assert.deepEqual(result.diagnostics, []);
});

test('a website page cannot send one', () => {
  const site = `${APP}
site "Club" "A club."
  at "/join" -> Join

page Join "Join"
  form "Register" -> POST /register
    field name: Text "Name" required
    field email: Email "Email" required
    field password: Password "Password"
`;
  assert.ok(build(site).diagnostics.some((d) => d.message.includes('cannot send a password')), JSON.stringify(build(site).diagnostics));
});

test('one password input is stored by one add', () => {
  const add = '  add person: Person = {name: name, email: email, role: member, password: password}\n';
  assert.deepEqual(codes(swap(add, `${add}  add other: Person = {name: name, email: "x@y.co", role: member, password: password}\n`)), ['bad-password']);
});

test('explicit signIn after registration leaves credentials for the person to enter', () => {
  const result = build(swap('-> POST /register', '-> POST /register then signIn'));
  assert.deepEqual(result.diagnostics, []);
  const code = result.files.get('Register.tsx')!;
  assert.match(code, /navigation.popToTop/);
  assert.doesNotMatch(code, /signInWith/);
});

test('a registration form and input may spell out the password minimum without weakening it', () => {
  const text = APP.replace('input password: Password', 'input password: Password min 8')
    .replace('else "Use 8 characters or more."', 'else "Use 8 characters or more." required min 8');
  const result = build(text);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.files.get('Register.tsx')!, /rules.password\(\)/);
  assert.match(result.server.get('apis.ts')!, /password: t.password\(\)/);
  assert.ok(codes(text.replaceAll('min 8', 'min 4')).includes('bad-password'));
});

test('invitation links with a path parameter hand over only after successful registration', () => {
  const text = APP.replace('api POST /register', 'type Invite\n  id: Id\n  enabled: Bool\ntable invites: Invite\napi POST /register/{invite}')
    .replace('  require not any', '  load link: Invite = invite\n  require link.enabled else "Used"\n  set link.enabled = false\n  require not any')
    .replace('-> POST /register', '-> POST /register/{invite}\n    field invite: Id "Invite" required');
  const result = build(text);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.files.get('Register.tsx')!, /signInWith\(f.email, f.password\)/);
});

test('registration can strengthen the password minimum and confirm locally without sending a second secret', () => {
  const text = APP.replace('input password: Password', 'input password: Password min 12')
    .replace('else "Use 8 characters or more."', 'min 12 else "Too short." confirm "Repeat" else "Mismatch."');
  const result = build(text);
  assert.deepEqual(result.diagnostics, []);
  const form = result.files.get('Register.tsx')!;
  assert.match(form, /rules.password\(12, 'Too short.'\)/);
  assert.match(form, /label="Repeat"/);
  assert.match(form, /Mismatch\./);
  assert.match(form, /secret=\{\['password', '\$repeat_password'\]\}/);
  assert.doesNotMatch(form.split('await api').at(-1)!.split('signInWith')[0], /\$repeat_password/);
  assert.match(result.server.get('apis.ts')!, /t.password\(\{ minimum: 12 \}\)/);
  assert.doesNotMatch(result.server.get('apis.ts')!, /repeat_password/);
  for (const invalid of ['7', '8.5', '201', 'name']) assert.ok(codes(text.replaceAll('min 12', 'min ' + invalid)).includes('bad-password'));
  typecheck(new Map([['confirmation', result.files]]));
  writeServer(join(folder, 'stronger'), shared, result.server);
  typecheckServers(folder, ['stronger']);
});

test('secondary buttons that send the password check the confirmation too', () => {
  const result = build(APP.trimEnd() + ' confirm "Repeat"\n    button "Also join" -> POST /register {name: name, email: email, password: password}\n');
  assert.deepEqual(result.diagnostics, []);
  const code = result.files.get('Register.tsx')!;
  assert.match(code, /form.send\(\[[^\]]*'\$repeat_password'[^\]]*\], \[[^\]]*'\$repeat_password'/);
});

test('optional password errors show how to check blanks and repeats without reading the password', () => {
  const source = swap('input secret: Password', 'input secret: Password?');
  const issue = build(source).diagnostics.find(d => d.code === 'bad-password');
  assert.match(issue?.message ?? '', /field \w+: Password "Password" required else ".*" confirm ".*" else ".*"/);
});

test('registration announces success before returning to sign-in loses focus', () => {
  const result = build(swap('-> POST /register', '-> POST /register then signIn then toast "Created"'));
  assert.deepEqual(result.diagnostics, []);
  const code = result.files.get('Register.tsx')!;
  const toast = code.indexOf("toast('Created')");
  assert.ok(toast > code.indexOf('await api('));
  assert.ok(toast < code.indexOf('navigation.popToTop()'));
  assert.doesNotMatch(code, /signInWith/);
});

test('a public registration link reaches the member tab with the new account role', () => {
  const text = APP.replace('public Register', 'public Welcome, Register')
    .replace('home Home', 'tabs Welcome, Home when user.role == member, Manage when user.role == manager')
    .replace('allow signedIn', 'allow member')
    .replace('-> POST /register', '-> POST /register then go Home')
    + '\nscreen Welcome\n  button "Join" -> go Register\nscreen Manage\n  text "Manage"\n';
  const result = build(text);
  assert.deepEqual(result.diagnostics, []);
  assert.ok(codes(text.replace('role: member, password: password', 'role: manager, password: password')).includes('no-role'));
  assert.ok(codes(text.replace('  return {ok: true}', '  set person.role = manager\n  return {ok: true}')).includes('no-role'));
  const update = text.replace('  return {ok: true}', '  for slot in slots\n    set slot.revision = slot.revision + 1\n  return {ok: true}')
    + '\ntype Slot\n  id: Id\n  revision: Number\ntable slots: Slot\n';
  assert.deepEqual(codes(update), []);
  assert.ok(codes(update.replace('set slot.revision = slot.revision + 1', 'set person.role = manager')).includes('no-role'));
});

test('a repeated input presence check cannot skip account creation after an unconditional requirement', () => {
  const proof = 'require name != none and email != none else "Complete both."';
  const source = APP.replace('public Register', 'public Welcome, Register')
    .replace('home Home', 'tabs Welcome, Home when user.role == member, Manage when user.role == manager')
    .replace('allow signedIn', 'allow member')
    .replace('-> POST /register', '-> POST /register then go Home')
    .replace('input name: Text max', 'input name: Text? max')
    .replace('input email: Email', 'input email: Email?')
    .replace('  require not any', '  ' + proof + '\n  require not any')
    .replace('password: password}', 'password: password} when email != none and name != none')
    + '\nscreen Welcome\n  button "Join" -> go Register\nscreen Manage\n  text "Manage"\n';
  const result = build(source);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.files.get('Register.tsx')!, /signInWith\(f.email, f.password, .*Home/);
  for (const changed of [
    source.replace(proof, ''),
    source.replace(proof, proof.replace(' and ', ' or ')),
    source.replace(proof, proof + ' when name != none'),
    source.replace('when email != none', 'when name == "Ada" and email != none'),
    source.replace('role: member, password: password', 'role: manager, password: password'),
    source.replace('  add person:', '  return {ok: false} when name == "Ada"\n  add person:'),
  ]) assert.ok(codes(changed).includes('no-role'));
  typecheck(new Map([['checkedRegistration', result.files]]));
});
