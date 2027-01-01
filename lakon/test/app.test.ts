// `app`, sign-in roles, lengths of time, and where a failing server says it failed.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { shiftDays, shiftTime } from '../../app/src/lakon/pure.ts';
import { compile } from '../src/compile.ts';
import { sharedRuntime, writeServer } from './server-support.ts';

const scratch = mkdtempSync(join(tmpdir(), 'lakon-app-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const APP = 'app "Shop"\n  tabs A, B\n  users people: Person\n';
const BASE = `type Person
  id: Id
  email: Email
  role: admin | agent

type Job
  id: Id
  due: Date
  at: DateTime?
  size: Number

table people: Person
table jobs: Job

api GET /jobs
  allow signedIn
  return j in jobs

api GET /all
  allow admin

screen B
  text "b"
`.replace('  allow admin\n', '  allow admin\n  return j in jobs\n');

const codes = (text: string) => compile([{ file: 'a.lakon', text }]).diagnostics.map((found) => [found.code, found.message] as const);

/** One mistake, one diagnostic, naming what `part` says. */
function mistake(text: string, code: string, part: string) {
  const found = codes(text);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0]![0], code, found[0]![1]);
  assert.ok(found[0]![1].includes(part), found[0]![1]);
}

// Without `users` nothing can be kept to a role.
const project = (screen: string, app = APP, rest = BASE) =>
  `${app}\n${app.includes('users ') ? rest : rest.replace(/allow [\w, ]+/g, 'allow anyone')}\nscreen A\n  ${screen}\n`;

test('a project with `app` and `users` compiles and gets an entry', () => {
  const { diagnostics, files } = compile([{ file: 'a.lakon', text: project('text "a {user.role}"') }]);
  assert.deepEqual(diagnostics, []);
  assert.match(files.get('_app.tsx')!, /tabs=\{\['A', 'B'\]\}[\s\S]*roles=\{\['admin', 'agent'\]\}/);
});

test('`app` mistakes are one clear error each', () => {
  const A = 'text "a"';
  mistake(`${project(A)}\napp "Two"\n  home A\n`, 'duplicate-name', 'one `app`');
  mistake(project(A, 'app "S"\n  tabs A, C\n'), 'unknown-screen', '`C`');
  mistake(project(A, 'app "S"\n  tabs A\n'), 'bad-app', 'two to five');
  mistake(project(A, 'app "S"\n  tabs A, B, C, D, E, F\n', `${BASE}\n${['C', 'D', 'E', 'F'].map((name) => `screen ${name}\n  text "x"\n`).join('')}`), 'bad-app', 'two to five');
  mistake(project(A, 'app "S"\n  tabs A, B\n  home C\n'), 'bad-app', 'home A');
  mistake(project(A, 'app "S"\n'), 'bad-app', 'tabs A, B');
  mistake(`app "S"\n  home A\n\nscreen A(id: Id)\n  text "a"\n`, 'bad-app', 'id: Id?');
  mistake(`app "S"\n  home A\n  users people: Person\ntype Person\n  id: Id\n  role: a | b\ntable people: Person\nscreen A\n  text "{user.role}"\n`, 'bad-users', 'email: Email');
  mistake(`app "S"\n  home A\n  users people: Person\ntype Person\n  id: Id\n  email: Email\ntable people: Person\nscreen A\n  text "x" when user.role == a\n`, 'bad-users', 'role');
  mistake(`app "S"\n  home A\n  users people: Person\ntype Person\n  id: Id\n  email: Email\n  role: a | b\ntable persons: Person\nscreen A\n  text "x"\n`, 'bad-users', 'users persons: Person');
});

test('without `users` there is nobody to read or sign out', () => {
  mistake('screen A\n  text "{user.id}"\n', 'no-users', '`users table: Type`');
  mistake('screen A\n  button "Out" -> signOut\n', 'no-users', 'sign-in');
});

test('roles are the choices of the users type', () => {
  mistake(project('text "a" when user.role == admim'), 'bad-choice', 'admin');
  mistake(project('text "a"', APP, BASE.replace('allow admin', 'allow admn')), 'unknown-role', 'admin, agent');
});

test('a screen no role can load is an error', () => {
  const rest = `${BASE}\napi GET /mine\n  allow agent\n  return j in jobs\n`;
  mistake(project('data a: [Job] = GET /all\n  data b: [Job] = GET /mine\n  text "{count(a) + count(b)}"', APP, rest), 'no-role', '/mine');
  // With one role that can, the tab is hidden from the others; a screen opened from another says what to write.
  assert.deepEqual(codes(project('data a: [Job] = GET /all\n  data b: [Job] = GET /jobs\n  text "{count(a) + count(b)}"', APP, rest)), []);
  mistake(project('data a: [Job] = GET /all\n  text "{count(a)}"', 'app "S"\n  home B\n  users people: Person\n', rest.replace('screen B\n', 'screen B\n  button "Open" -> go A\n')), 'no-role', 'when user.role == admin');
  assert.deepEqual(codes(project('data a: [Job] = GET /all when user.role == admin\n  data b: [Job] = GET /jobs\n  text "{count(b)}"\n  text "{count(a)}" when user.role == admin', APP, rest)), []);
});

test('lengths of time', () => {
  const ok = 'data jobs: [Job] = GET /jobs\n  list j in jobs where j.due < today - 7d and j.due < now + 2h\n    text j.at - 30m as time when j.at != none\n    text j.due + 1d as date';
  assert.deepEqual(codes(project(ok)), []);
  const one = (value: string, code: string, part: string) => mistake(project(`data jobs: [Job] = GET /jobs\n  text ${value}`), code, part);
  one('today + 7 days as date', 'foreign-syntax', '`7d`');
  one('today + 7 * d as date', 'unknown-name', '7d');
  one('today - today', 'type-mismatch', '`days(today, today)`');
  // A date with hours added is a moment of it.
  assert.deepEqual(codes(project('data jobs: [Job] = GET /jobs\n  text today + 2h as time')), []);
  one('today + 7 as date', 'type-mismatch', '`7d`');
  one('today + 2months as date', 'foreign-syntax', '`2mo`');
  one('7d', 'type-mismatch', 'date');
  mistake(project('data jobs: [Job] = GET /jobs\n  list j in jobs\n    text "x" when j.at + 1h > now'), 'maybe-none', 'none');
});

test('days are of the calendar across a change of clocks, and hours are of the clock', () => {
  // The tests run in Auckland, where summer time ends at 3am on 4 April 2027.
  const before = new Date(2027, 3, 3, 9, 0).toISOString();
  assert.equal(new Date(shiftDays(before, 1)).getHours(), 9);
  assert.equal(new Date(shiftTime(before, 24 * 3_600_000)).getHours(), 8);
  assert.equal(shiftDays('2027-04-03', 2), '2027-04-05');
  assert.equal(shiftDays('2027-03-01', -1), '2027-02-28');
});

test('a server that fails says which line, in the log and not in the reply', async () => {
  const text = `type Job
  id: Id
  done: Number
  total: Number
table jobs: Job
api POST /jobs
  allow anyone
  input n: Number
  add job: Job = {done: n * n, total: 0}
  return job
`;
  const { diagnostics, server } = compile([{ file: 'shares.lakon', text }]);
  assert.deepEqual(diagnostics, []);
  const folder = join(scratch, 'server');
  writeServer(folder, sharedRuntime(scratch), server);
  const { config } = await import(join(folder, 'main.ts'));
  const runtime = await import(join(folder, 'runtime/index.ts'));
  const logged: string[] = [];
  const app = runtime.createApp({ ...config, db: join(folder, 'test.db'), auth: { secret: 'test-secret-test-secret-test-secret!' }, pollMs: 0, log: (line: string) => logged.push(line) });
  const { url } = await app.listen(0);
  try {
    const post = (n: number) => fetch(`${url}/_api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ n }) });
    assert.equal((await post(2)).status, 200);
    // A number too large to be one is the sender's fault.
    assert.equal((await post(1e200)).status, 400);
    // The table is gone from under the server: its own fault.
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(folder, 'test.db'));
    db.exec('DROP TABLE t_jobs');
    db.close();
    const reply = await post(2);
    assert.equal(reply.status, 500);
    assert.doesNotMatch(await reply.text(), /lakon/);
    assert.match(logged.join('\n'), /shares\.lakon:6/);
  } finally {
    await app.close();
  }
});

test('any flow step takes `when`, and what a conditional `add` did not add ends the flow when read', async () => {
  const text = `type Job
  id: Id
  name: Text
  done: Bool
table jobs: Job
api POST /jobs
  allow anyone
  input name: Text
  add job: Job = {name: name, done: false}
  run chase(job)
  return job when name == "quiet"
  return {id: job.id, name: job.name, done: job.done}
api GET /jobs
  allow anyone
  return j in jobs sort j.name
flow chase(job: Job)
  wait 1h when job.name == "slow"
  add next: Job = {name: "next of {job.name}", done: false} when job.name == "a"
  for j in jobs where j.name == job.name when job.name != "b"
    set j.done = true
  set next.done = true
  add last: Job = {name: "after {job.name}", done: false}
`;
  const { diagnostics, server } = compile([{ file: 'jobs.lakon', text }]);
  assert.deepEqual(diagnostics, []);
  const folder = join(scratch, 'flows');
  writeServer(folder, sharedRuntime(join(scratch, 'flows-shared')), server);
  const { config } = await import(join(folder, 'main.ts'));
  const runtime = await import(join(folder, 'runtime/index.ts'));
  const app = runtime.createApp({ ...config, db: join(folder, 'test.db'), auth: { secret: 'test-secret-test-secret-test-secret!' }, pollMs: 0, log: () => {} });
  const { url } = await app.listen(0);
  const post = (name: string) => fetch(`${url}/_api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
  try {
    await post('a');
    await post('b');
    await app.tick();
    const rows = (await (await fetch(`${url}/_api/jobs`)).json()) as { name: string; done: boolean }[];
    // `a` was followed up; `b` added nothing, so reading `next` stopped its flow.
    assert.deepEqual(rows.map((row) => [row.name, row.done]), [['a', true], ['after a', false], ['b', false], ['next of a', true]]);
  } finally {
    await app.close();
  }
});

test('a choice may be spelt like a unit of time or like `user`', () => {
  const rest = BASE.replace('role: admin | agent', 'role: admin | user').replace('  size: Number\n', '  size: s | m | d\n  per: day | week\n').replace(/allow admin\n/, 'allow user\n');
  const screen = 'data jobs: [Job] = GET /all\n  list j in jobs where j.size == m or j.per == day\n    text "a" when user.role == user';
  assert.deepEqual(codes(project(screen, APP, rest)), []);
  mistake(project('text "a"', APP, BASE.replace('  return j in jobs\n\napi', '  return j in jobs where user.role == agnt\n\napi')), 'bad-choice', 'agent');
});

const solo = `app "Desk"
  home Desk
  users people: Person
  public Info

type Person
  email: Email
  role: owner

api GET /desk
  allow owner
  return user.id

screen Desk
  text "{user.role}"

screen Info
  text "Hello"
`;

test('a single role is one choice on users only and still supplies the account id', () => {
  const result = compile([{ file: 'solo.lakon', text: solo }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.files.get('_app.tsx')!, /roles=\{\['owner'\]\}/);
  assert.ok(codes(solo + 'type Other\n  role: typo\n').some(([code]) => code === 'unknown-type'));
  assert.ok(codes(solo.replace('allow owner', 'allow visitor')).length);
  assert.ok(codes(solo.replace('role: owner', 'role: Text')).some(([code]) => code === 'bad-users'));
});

test('public signIn returns to the sign-in screen without opening private screens', () => {
  const src = solo.replace('role: owner', 'role: owner | helper');
  const open = src.replace('text "Hello"', 'button "Staff" -> signIn');
  const result = compile([{ file: 'public.lakon', text: open }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match([...result.files.values()].join('\n'), /navigation.popToTop\(\)/);
  mistake(open.replace('-> signIn', '-> go Desk'), 'no-role', '-> signIn');
  mistake(src.replace('text "{user.role}"', 'button "Staff" -> signIn'), 'no-users', 'public');
});

test('username accounts require Password and can set a sign-in failure message', () => {
  const src = solo.replace('people: Person', 'people: Person else "Wrong details."')
    .replace('email: Email', 'username: Text\n  password: Password').replace('{user.role}', '{user.username}');
  const result = compile([{ file: 'desk.lakon', text: src }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.files.get('_app.tsx')!, /usernames[\s\S]*Wrong details\./);
  assert.match(result.server.get('main.ts')!, /username: true/);
  assert.equal(result.emailSignIn, false);
  assert.equal(compile([{ file: "mail.lakon", text: solo }]).emailSignIn, true);
  assert.ok(codes(src.replace('  password: Password\n', '')).some(([, msg]) => msg.includes('password: Password')));
  assert.ok(codes(src.replace('username: Text', 'username: Text?')).length);
  assert.ok(codes(src.replace('user.username', 'user.email')).length);
});

test('username registration without roles always creates a member, never a caller-selected role', () => {
  const text = solo.replace('email: Email\n  role: owner', 'username: Text\n  password: Password')
    .replace('allow owner', 'allow signedIn') + `
api POST /join
  allow anyone
  input username: Text
  input password: Password
  add person: Person = {username: username, password: password}
  return person.id
`;
  const result = compile([{ file: 'member.lakon', text }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.server.get('tables.ts')!, /role: t.choice\('member'\)/);
  assert.match(result.server.get('apis.ts')!, /role: 'member'/);
  assert.match(result.files.get('_app.tsx')!, /roles=\{\['member'\]\}/);
  assert.ok(codes(text.replace('allow signedIn', 'allow owner')).some(([code]) => code === 'unknown-role'));
  assert.ok(codes(text.replace('password: password}', 'password: password, role: owner}')).length);
  assert.ok(codes(text.replace('  password: Password', '  password: Password\n  role: admin | viewer')).some(([code]) => code === 'missing-field'));
});

test('an email-shaped username stays separate from a verified email address', () => {
  const text = solo.replace('email: Email', 'username: Email\n  password: Password').replace('{user.role}', '{user.username}');
  const result = compile([{ file: 'club.lakon', text }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.files.get('_app.tsx')!, /usernames="email"/);
  assert.match(result.server.get('main.ts')!, /username: true/);
  assert.equal(result.emailSignIn, false);
  assert.ok(codes(text.replace('user.username', 'user.email')).length);
  assert.ok(codes(text.replace('username: Email', 'username: Email?')).length);
});

test('an offline notice travels with writes only', () => {
  const text = `app "Book"
  home Home
  offline "No connection. Nothing was saved."

screen Home
  data n = GET /count
  button "Save" -> POST /save

api GET /count
  allow anyone
  return 0

api POST /save
  allow anyone
  return true
`;
  const result = compile([{ file: 'book.lakon', text }]);
  assert.deepEqual(result.diagnostics, []);
  const source = result.files.get('Home.tsx')!;
  assert.equal(source.split('No connection. Nothing was saved.').length, 2);
  assert.match(source, /method: 'POST', offline:/);
  assert.ok(codes(text.replace('No connection. Nothing was saved.', '{n}')).length);
});

test('username sign-in can specify an account lock independently of the wrong password message', () => {
  const text = solo.replace('email: Email', 'username: Email\n  password: Password')
    .replace('users people: Person', 'users people: Person else "Wrong details." lock 10m "Wait ten minutes."');
  const result = compile([{ file: 'lock.lakon', text }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.server.get('main.ts')!, /lock: \{ minutes: 10, message: 'Wait ten minutes\.' \}/);
  assert.match(result.files.get('_app.tsx')!, /Wrong details/);
  for (const invalid of ['0m', '1.2m', '61m', '5s']) assert.ok(codes(text.replace('10m', invalid)).length);
  assert.ok(codes(text.replace('username: Email', 'email: Email')).length);
  assert.ok(codes(text.replace('Wait ten minutes.', ' ')).length);
});

test('an explicit home matching the first tab keeps the same navigation', () => {
  const made = (lines: string) => compile([{ file: 'a.lakon', text: project('text "a"', lines) }]);
  const base = made('app "Shop"\n  tabs A, B\n');
  assert.deepEqual(base.diagnostics, []);
  for (const lines of ['  home A\n  tabs A, B\n', '  tabs A, B\n  home A\n']) {
    const result = made('app "Shop"\n' + lines);
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.files, base.files);
  }
});

test('a later tab can be the initial screen without changing the bar', () => {
  const result = compile([{ file: 'a.lakon', text: project('text "a"', 'app "Shop"\n  tabs A, B\n  home B\n') }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.files.get('_app.tsx')!, /tabs=\{\['A', 'B'\]\}\s+home=\{'B'\}/);
});

test('exact username spelling is opt-in for text accounts only', () => {
  const program = solo.replace('email: Email', 'username: Text\n  password: Password')
    .replace('users people: Person', 'users people: Person exact else "Wrong details." lock 10m "Wait."');
  const result = compile([{ file: 'exact.lakon', text: program }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.server.get('main.ts')!, /exactUsername: true/);
  assert.match(result.files.get('_app.tsx')!, /usernames="exact"/);
  for (const field of ['username: Email', 'email: Email']) assert.ok(codes(program.replace('username: Text', field)).length);
});

test('username sign-in can distinguish blank fields from incorrect credentials', () => {
  const program = solo.replace('email: Email', 'username: Text\n  password: Password')
    .replace('users people: Person', 'users people: Person exact blank "Fill both." else "Try again."');
  const result = compile([{ file: 'login.lakon', text: program }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.files.get('_app.tsx')!, /signInBlank=\{'Fill both\.'\}/);
  assert.match(result.files.get('_app.tsx')!, /signInError=\{'Try again\.'\}/);
  assert.ok(codes(program.replace('blank "Fill both."', 'blank ""')).length);
  assert.ok(codes(program.replace('exact ', '').replace('username: Text', 'email: Email')).length);
});

test('spaces preserves username whitespace with case-insensitive lookup only on Text', () => {
  const program = solo.replace('email: Email', 'username: Text\n  password: Password')
    .replace('users people: Person', 'users people: Person spaces blank "Missing." else "Wrong."');
  const result = compile([{ file: 'accounts.lakon', text: program }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.server.get('main.ts')!, /exactUsername: 'spaces'/);
  assert.match(result.files.get('_app.tsx')!, /usernames="exact"/);
  for (const field of ['username: Email', 'email: Email']) assert.ok(codes(program.replace('username: Text', field)).length);
  assert.ok(codes(program.replace('Person spaces', 'Person exact spaces')).length);
  for (const flags of ['exact spaces', 'spaces exact']) {
    const text = program.replace('Person spaces', 'Person ' + flags);
    const [error] = compile([{ file: 'accounts.lakon', text }]).diagnostics;
    assert.match(error!.message, /users people: Person exact.*case and spaces.*users people: Person spaces.*ignore case/);
    assert.equal(error!.safe, undefined);
  }
});

test('username sign-in labels are client wording only, alongside the other login rules', () => {
  const source = solo.replace('email: Email', 'username: Text\n  password: Password');
  const build = (options: string) => compile([{ file: 'labels.lakon', text: source.replace('users people: Person', 'users people: Person ' + options) }]);
  for (const mode of ['', 'exact ', 'spaces ']) {
    const options = 'blank "Fill both." else "Try again." lock 10m "Wait."';
    const plain = build(mode + options);
    assert.deepEqual(plain.diagnostics, []);
    assert.doesNotMatch(plain.files.get('_app.tsx')!, /signInLabels/);
    const labeled = build(mode + 'labels "Handle" "Enter" ' + options);
    assert.deepEqual(labeled.diagnostics, []);
    assert.deepEqual(labeled.server, plain.server);
    assert.deepEqual(build(mode + options + ' labels "Handle" "Enter"').files, labeled.files);
    assert.match(labeled.files.get('_app.tsx')!, /signInLabels=\{\['Handle', 'Enter'\]\}/);
    assert.equal(labeled.files.get('_app.tsx')!.replace(/ +signInLabels=.*\n/, ''), plain.files.get('_app.tsx'));
  }
});

test('sign-in labels need two nonempty plain strings and username accounts', () => {
  const program = solo.replace('users people: Person', 'users people: Person labels "Handle" "Enter"');
  assert.ok(codes(program).some(([code]) => code === 'bad-users'));
  const byName = program.replace('email: Email', 'username: Email\n  password: Password');
  assert.deepEqual(codes(byName), []);
  for (const bad of ['"Handle"', '"" "Enter"', '"Handle" "  "', '"{user.username}" "Enter"', '"Handle" "{user.id}"', '"A" "B" labels "C" "D"']) {
    const result = compile([{ file: 'login.lakon', text: byName.replace('"Handle" "Enter"', bad) }]);
    assert.match(result.diagnostics.map(d => d.message).join(), /labels "Handle" "Enter"/);
  }
});

test('distinct usernames require an explicit opt-in and a Text account', () => {
  const program = solo.replace('email: Email', 'username: Text\n  password: Password')
    .replace('users people: Person', 'users people: Person distinct lock 10m "Wait."');
  const result = compile([{ file: 'distinct.lakon', text: program }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.server.get('main.ts')!, /exactUsername: 'distinct'/);
  assert.match(result.files.get('_app.tsx')!, /usernames="exact"/);
  for (const field of ['username: Email', 'email: Email']) assert.ok(codes(program.replace('username: Text', field)).length);
  for (const flags of ['exact distinct', 'distinct spaces', 'spaces distinct']) assert.ok(codes(program.replace('distinct', flags)).length);
});
