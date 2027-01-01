import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found, serving } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const start = `app "Lists"
  home Main
screen Main
  text "Ready"
`;

test('quoted expressions allow escaped delimiters, braces and multiple substitutions', async () => {
  const source = start + String.raw`api GET /labels
  allow anyone
  return "A {plural(2, \"unit\")} {upper(\"x}y\")} {upper("plain")}"
`;
  await serving('quotes', source, async call => {
    assert.equal((await call('GET','/labels')).body, 'A 2 units X}Y PLAIN');
  });
});

test('missing lists are empty in filtered calculations and absent numbers contribute nothing', async () => {
  const source = start + `type Reading
  amount: Number?
api POST /stats
  allow anyone
  input rows: [Reading]?
  return {total: sum(r in rows: r.amount), n: count(r in rows where r.amount != none), mean: avg(r in rows: r.amount), top: first(r in rows where r.amount != none sort r.amount desc).amount}
`;
  await serving('missing', source, async call => {
    for (const data of [{}, {rows: [{}]}]) assert.deepEqual((await call('POST','/stats',data)).body,{total:0,n:0,mean:null,top:null});
    assert.deepEqual((await call('POST','/stats',{rows:[{}, {amount:0},{amount:8}]})).body,{total:8,n:2,mean:4,top:8});
  });
});

const club = `app "Club"
  users people: Person
  public Join
  home Main
type Person
  id: Id
  username: Text
  role: member
  password: Password
api POST /join
  allow anyone
  input username: Text
  input code: Text
  input password: Password min 10
  let valid = code == "open"
  require valid else "Invitation already used."
  require not any(p in people where p.username == username) else "Taken."
  add p: Person = {username: username, password: password, role: member}
  return {id: p.id}
screen Main
  text "Home"
screen Account(id: Id)
  text id
screen Join
  form "Join" -> POST /join
    field code: Text "Code" required
    field username: Text "Username" required
    field password: Password "Password" required else "Complete every field." min 10 else "Short" confirm "Repeat" else "Mismatch"
`;

test('registration checks invitations before password length without admitting a weak password', async () => {
  await serving('join',club,async call => {
    const join = (code:string,password:string) => call('POST','/join',{username:'river',code,password});
    for (const weak of ['', 'short', 'ninechars']) {
      assert.match(JSON.stringify((await join('used',weak)).body),/Invitation already used/);
      assert.equal((await join('open',weak)).status,400);
    }
    assert.equal((await join('open','TenLetters')).status,200);
    assert.match(JSON.stringify((await join('open','ninechars')).body),/Taken/);
  });
});

test('a registration can hand a private destination to login, ordinary links cannot', () => {
  const result=clean(club.replace('-> POST /join','-> POST /join as account then go Account(account.id)'));
  const page=result.files.get('Join.tsx')!;
  assert.match(page,/if \(navigation.isFocused\(\)\) signInWith\(f.username, f.password, .*Account.*account.id/);
  assert.doesNotMatch(page,/navigation.navigate\('Account'/);
  assert.ok(found(club+'  button "Skip" -> go Main\n').some(line=>line.includes('no-role')));
  typecheck(new Map([['destination',result.files]]));
});

test('registration waits for sign-in even when the destination is public', () => {
  const shared = club.replace('public Join', 'public Join, Board').replace('-> POST /join', '-> POST /join then go Board')
    + 'screen Board\n  text "News"\n';
  for (const program of [shared, shared.replace('home Main', 'tabs Main, Board')]) {
    const page = clean(program).files.get('Join.tsx')!;
    assert.match(page, /if \(navigation.isFocused\(\)\) signInWith\(f.username, f.password, \{ name: 'Board' \}\)/);
    assert.doesNotMatch(page, /navigation.navigate\('Board'/);
  }
  const manual = clean(shared.replace('go Board', 'signIn')).files.get('Join.tsx')!;
  assert.doesNotMatch(manual, /signInWith/);
});

test('calendar calculations preserve missing dates rather than substituting today', async () => {
  await serving('calendar', start + `api POST /dates
  allow anyone
  input begin: Date?
  input end: Date?
  return {week: weekday(begin), duration: days(begin, end), yyyy: year(end)}
`, async call => {
    assert.deepEqual((await call('POST','/dates',{})).body,{week:null,duration:null,yyyy:null});
    assert.deepEqual((await call('POST','/dates',{begin:'2026-01-05',end:'2026-01-08'})).body,{week:1,duration:3,yyyy:2026});
  });
});

test('username registration follows case normalization and empty defaults but never another identity', () => {
  for (const identity of ['lower(username)', 'username ?? ""', 'login']) {
    const source = club.replace('input username: Text', 'input username: Text?')
      .replace('  add p:', (identity === 'login' ? '  let login = username ?? ""\n' : '') + '  require username != none else "Required"\n  add p:')
      .replace('username: username,', 'username: ' + identity + ',');
    const result = clean(source);
    assert.match(result.files.get('Join.tsx')!, /signInWith\(f.username, f.password/);
    assert.match(result.server.get('apis.ts')!, /beforePassword/);
  }
  assert.doesNotMatch(clean(club.replace('username: username,', 'username: code ?? "other",').replace('input code: Text', 'input code: Text?')).files.get('Join.tsx')!, /signInWith/);
});

test('exact username registration needs the stored spelling for automatic login', () => {
  const exact = club.replace('users people: Person', 'users people: Person exact');
  for (const expression of ['lower(username)', 'alias']) {
    const result = clean(exact.replace('  add p:', '  let alias = lower(username)\n  add p:')
      .replace('username: username,', 'username: ' + expression + ','));
    assert.doesNotMatch(result.files.get('Join.tsx')!, /signInWith/);
    assert.match(result.server.get('apis.ts')!, /beforePassword/);
  }
  assert.match(clean(exact).files.get('Join.tsx')!, /signInWith/);
  const email = exact.replace('input username: Text', 'input username: Email').replace('field username: Text', 'field username: Email');
  assert.doesNotMatch(clean(email).files.get('Join.tsx')!, /signInWith/);
});

test('first checks a registration password locally before invitation guards', () => {
  const source = club.trimEnd() + ' first\n';
  const normal = clean(club);
  const early = clean(source);
  assert.doesNotMatch(normal.files.get('Join.tsx')!, /passwordFirst/);
  assert.match(early.files.get('Join.tsx')!, /registration="password"\s+passwordFirst/);
  assert.equal(early.server.get('apis.ts'), normal.server.get('apis.ts'));
  assert.ok(found(source.replace('"Code" required', '"Code" required first')).some(line => line.includes('Password')));
  assert.ok(found(source.trimEnd() + ' first\n').some(line => line.includes('Password')));
  typecheck(new Map([['early', early.files]]));
});

test('first on a Password input is inherited by forms only, even with a different field name', async () => {
  const source = club.replace('input password: Password min 10', 'input password: Password min 10 first');
  const result = clean(source);
  const field = clean(club.trimEnd() + ' first\n');
  assert.equal(result.files.get('Join.tsx'), field.files.get('Join.tsx'));
  assert.deepEqual(result.server, clean(club).server);
  const renamed = source.replace('-> POST /join', '-> POST /join {username: username, code: code, password: secret}')
    .replace('field password:', 'field secret:').replace(' min 10 else "Short"', '');
  const page = clean(renamed).files.get('Join.tsx')!;
  assert.match(page, /registration="secret"\s+passwordFirst/);
  assert.match(page, /rules.password\(10/);
  assert.equal(clean(source.trimEnd() + ' first\n').files.get('Join.tsx'), field.files.get('Join.tsx'));
  await serving('password-order', source, async call => {
    const join = (code: string, password: string) => call('POST', '/join', { username: 'river', code, password });
    assert.match(JSON.stringify((await join('used', 'ninechars')).body), /Invitation already used/);
    assert.equal((await join('open', 'ninechars')).status, 400);
    assert.equal((await join('open', 'TenLetters')).status, 200);
  });
});

test('first belongs only on Password inputs and preserves password restrictions', () => {
  const source = club.replace('input password: Password min 10', 'input password: Password min 10 first');
  for (const bad of [source.replace('input code: Text', 'input code: Text first'), source.replace('10 first', '10 first first')]) {
    assert.match(found(bad).join('\n'), /input password: Password min 10 first/);
  }
  assert.match(clean(source.replace('min 10 first', 'first max 10')).files.get('Join.tsx')!, /rules.password\(10, 'Short', undefined, 10\)/);
  for (const change of ['min 7', 'min 201', 'min 8.5', 'max 7', 'max 201', 'max 10.5', 'whole', '= "secret"']) {
    assert.match(found(source.replace('min 10 first', 'first ' + change)).join('\n'), /bad-password/, change);
  }
  assert.match(found(source.replace('return {id: p.id}', 'return {secret: password}')).join('\n'), /bad-password/);
  assert.match(found(source.replace('api POST /join', 'api GET /join')).join('\n'), /bad-password/);
});

test('password last includes blank passwords and never overrides a declared first', () => {
  const last = club.replace('required else "Complete every field." min 10 else "Short"', 'required min 10 else "Short" last');
  const form = clean(last).files.get('Join.tsx')!;
  typecheck(new Map([['latePassword', clean(last).files]]));
  assert.match(form, /passwordLast/);
  assert.match(form, /rules.required\(['"]Short['"]\)/);
  for (const bad of [last.replace(' last',' last first'),last.replace(' last',' last last'),last.replace('input password: Password min 10','input password: Password min 10 first'),last.replace('"Code" required','"Code" required last')]) {
    assert.match(found(bad).join('\n'), /Password.*last/);
  }
});

test('placing password validation between two registration checks keeps both checks and all writes atomic', async () => {
  const source = club.replace('  input password: Password min 10', `  require alphanumeric(username) else "Bad name."
  input password: Password min 10 here`);
  await serving('ordered',source,async call => {
    const join = (username:string, code:string, password:string) => call('POST','/join',{username,code,password});
    assert.match(JSON.stringify((await join('bad!','used','short')).body),/Bad name/);
    assert.equal((await join('river','used','short')).status,400);
    assert.equal((await join('river','open','short')).status,400);
    assert.match(JSON.stringify((await join('river','used','LongEnough')).body),/Invitation already used/);
    assert.equal((await join('river','open','LongEnough')).status,200);
    assert.match(JSON.stringify((await join('river','open','LongEnough')).body),/Taken/);
  });
  for (const bad of [source.replace('10 here','10 here first'), source.replace('10 here','10 here here'),source.replace('input code: Text','input code: Text here')]) {
    assert.match(found(bad).join('\n'), /Password.*here/);
  }
});

test('a separate here places one previously declared password between registration checks', async () => {
  const source = club.replace('  let valid', `  require alphanumeric(username) else "Bad name."
  here
  let valid`);
  await serving('separate-order', source, async call => {
    const join = (username: string, password: string, code = 'used') =>
      call('POST', '/join', { username, password, code });
    assert.match(JSON.stringify((await join('bad!', 'short')).body), /Bad name/);
    for (const password of ['', 'short']) {
      const reply = await join('river', password);
      assert.equal(reply.status, 400);
      assert.doesNotMatch(JSON.stringify(reply.body), /Invitation already used/);
    }
    assert.match(JSON.stringify((await join('river', 'LongEnough')).body), /Invitation already used/);
    assert.equal((await join('river', 'LongEnough', 'open')).status, 200);
  });
  for (const bad of [
    source.replace('  here', '  here\n  here'),
    source.replace('10', '10 first'),
    source.replace('10', '10 here'),
    source.replace('  input password: Password min 10\n', ''),
    source.replace('  here', '  here\n    return 0'),
    club.replace('  return', '  here\n  return'),
  ]) assert.match(found(bad).join('\n'), /Password.*here/);
});

const checkName = 'POST /check {name: username}';
const register = 'POST /join {username: username, code: code, password: secret} as account';
const checkedJoin = club.replace('field password:', 'field secret:')
  .replace('-> POST /join', `-> ${checkName} then ${register} then go Account(account.id)`) + `api POST /check
  allow anyone
  input name: Text
  let key = lower(name)
  require alphanumeric(key) else "Use letters and digits."
  return {valid: true}
`;

test('public checks precede registration and only login can open the private destination', () => {
  const files = clean(checkedJoin.replace(checkName, checkName + ' then ' + checkName)).files;
  const page = files.get('Join.tsx')!;
  const checks = page.split('\n').filter(line => line.includes('/check'));
  assert.equal(checks.length, 2);
  for (const line of checks) {
    assert.match(line, /await api.*name: f.username/);
    assert.doesNotMatch(line, /secret|password/);
  }
  assert.match(page, /\/check[\s\S]*\/check[\s\S]*await api.*\/join.*password: f.secret[\s\S]*if \(navigation.isFocused\(\)\) signInWith\(f.username, f.secret, .*Account.*account.id/);
  assert.doesNotMatch(page, /navigation.navigate/);
  assert.match(page, /registration="secret"/);
  assert.match(clean(checkedJoin.replace('input password: Password min 10', 'input password: Password min 10 first')).files.get('Join.tsx')!, /registration="secret"\s+passwordFirst/);
  assert.match(clean(checkedJoin.replace('else "Mismatch"', 'else "Mismatch" last')).files.get('Join.tsx')!, /registration="secret"\s+passwordLast/);
  typecheck(new Map([['checkedJoin', files]]));
});

test('only public password-free checks may precede registration for a private destination', () => {
  for (const bad of [
    checkedJoin.replace('  allow anyone\n  input name:', '  allow member\n  input name:'),
    checkedJoin.replace('  return {valid:', '  add record: Log = {name: name}\n  return {valid:') + 'type Log\n  id: Id\n  name: Text\ntable logs: Log\n',
    checkedJoin.replace('  require alphanumeric(key) else "Use letters and digits."\n', ''),
    checkedJoin.replace(checkName, checkName + ' then toast "Hello"'),
    checkedJoin.replace(checkName, register.replace(' as account', '')),
    checkedJoin.replace(register, register + ' then ' + checkName),
    checkedJoin.replace(checkName, 'POST /check {name: secret}'),
    checkedJoin.replace(checkName, checkName + ' as result'),
  ]) assert.match(found(bad).join('\n'), /no-role.*public.*public screens/);
});

test('password ordering cannot be silently dropped by an indirect username or unrelated action', () => {
  const ordered = club.replace('input password: Password min 10','input password: Password min 10 here');
  assert.match(found(ordered.replace('username: username','username: upper(username)')).join('\n'),/bad-password.*here/);
  const late = club.replace('min 10 else "Short"', 'min 10 else "Short" last');
  assert.match(found(late.replace('-> POST /join','-> toast "Now" then POST /join')).join('\n'),/bad-field-rule.*last/);
});

test('simplifying a nonempty username fallback cannot enable automatic login', () => {
  const guarded = club.replace('  add p:', '  require username != none else "Required"\n  add p:')
    .replace('input username: Text', 'input username: Text?')
    .replace('username: username,', 'username: username ?? "another",');
  assert.doesNotMatch(clean(guarded).files.get('Join.tsx')!, /signInWith/);
  assert.match(clean(guarded.replace('?? "another"', '?? ""')).files.get('Join.tsx')!, /signInWith/);
});

test('a checked invitation address can stand for the submitted login only until a write', async () => {
  const guard = '  require invite.email == lower(username) else "Check address."';
  const source = club.replace('api POST /join', `type Invitation
  id: Id
  code: Text
  email: Text
table invitations: Invitation
api POST /join`).replace('  add p:', `  let invite = first(i in invitations where i.code == code)
  require invite != none else "Unknown."
${guard}
  add p:`).replace('username: username,', 'username: invite.email,');
  const page = (text: string) => clean(text).files.get('Join.tsx')!;
  assert.match(page(source), /signInWith\(f.username, f.password/);
  assert.match(page(source.replace('invite.email == lower(username)', 'username == invite.email')), /signInWith\(f.username, f.password/);
  for (const other of [
    '', guard + ' when valid', guard.replace(' == ', ' != '),
    guard.replace('lower(username)', '"other"'),
    guard.replace(' else ', ' or valid else '),
    guard + '\n  set invite.email = "changed"',
  ]) assert.doesNotMatch(page(source.replace(guard, other)), /signInWith/, other);
  const joined = source.replace('POST /join\n    field', 'POST /join then go Main\n    field') + `api POST /invite
  allow member
  add entry: Invitation = {code: "open", email: "river"}
  return {id: entry.id}
`;
  await serving('inviteLogin', joined, async call => {
    assert.equal((await call('POST', '/invite', {}, 'member')).status, 200);
    const join = (username: string, password: string) => call('POST', '/join', { username, password, code: 'open' });
    assert.match(JSON.stringify((await join('different', 'short')).body), /Check address/);
    assert.equal((await join('River', 'short')).status, 400);
    assert.equal((await join('River', 'TenLetters')).status, 200);
    assert.equal((await call('POST', '/_signin/password', { username: 'River', password: 'TenLetters' })).status, 200);
  });
});

test('automatic sign-in needs the created account and unchanged login at return', () => {
  const email = club.replaceAll('username','email').replaceAll('email: Text','email: Email');
  for (const source of [
    club.replace('  return {id: p.id}', '  return {ok: true}').replace('role: member}', 'role: member} when code == "open"'),
    club.replace('  return {id: p.id}', '  return {ok: true}').replace('  add p:', '  return {ok: false} when code == "closed"\n  add p:'),
    club.replace('  return {id: p.id}', '  remove p\n  return {ok: true}'),
    club.replace('  return {id: p.id}', '  remove other in people where other.username == username\n  return {ok: true}'),
    email.replace('  return {id: p.id}', '  set p.email = "other@example.test"\n  return {ok: true}'),
  ]) {
    const result = clean(source);
    assert.doesNotMatch(result.files.get('Join.tsx')!, /signInWith/);
    assert.match(result.server.get('apis.ts')!, /beforePassword/);
  }
});

test('a required case-insensitive invitation match can identify the login inside a conjunction', async () => {
  const match = 'lower(invite.address) == lower(username)';
  const source = club.replace('api POST /join', `type Invitation
  id: Id
  code: Text
  address: Text
table invitations: Invitation
api POST /join`).replace('  input password: Password min 10\n', '').replace('  add p:', `  let invite = first(i in invitations where i.code == code)
  require invite != none else "Unknown."
  require validEmail(username) and ${match} else "Check address."
  input password: Password min 10 here
  add p:`).replace('username: username,', 'username: invite.address,');
  const exact = source.replace('users people: Person', 'users people: Person exact');
  assert.match(clean(exact.replace(match, 'invite.address == username')).files.get('Join.tsx')!, /signInWith/);
  for (const proof of [match, 'lower(username) == lower(invite.address)', 'username == lower(invite.address)']) {
    assert.doesNotMatch(clean(exact.replace(match, proof)).files.get('Join.tsx')!, /signInWith/);
    assert.match(clean(source.replace(match, proof)).files.get('Join.tsx')!, /signInWith\(f.username, f.password/);
  }
  for (const other of [
    source.replace(' and lower', ' or lower'),
    source.replace(match, '(' + match + ' or valid)'),
    source.replace(match, 'lower(invite.code) == lower(username)'),
    source.replace(match, 'upper(invite.address) == upper(username)'),
    source.replace('  add p:', '  set invite.address = "elsewhere@example.test"\n  add p:'),
  ]) assert.match(found(other).join(), /Remove .*here/);
  const joined = source.replace('POST /join\n    field', 'POST /join then go Main\n    field') + `api POST /invite
  allow member
  add entry: Invitation = {code: "open", address: "River@example.test"}
  return {id: entry.id}
`;
  await serving('matchedAddress', joined, async call => {
    assert.equal((await call('POST', '/invite', {}, 'member')).status, 200);
    const join = (username: string, password: string) => call('POST', '/join', { username, password, code: 'open' });
    assert.match(JSON.stringify((await join('another@example.test', 'short')).body), /Check address/);
    assert.equal((await join('another@example.test', 'TenLetters')).status, 409);
    assert.equal((await join('river@example.test', 'short')).status, 400);
    assert.equal((await join('river@example.test', 'TenLetters')).status, 200);
    assert.equal((await call('POST', '/_signin/password', { username: 'RIVER@example.test', password: 'TenLetters' })).status, 200);
  });
});

test('an optional field cannot automatically sign in as a server-supplied default', () => {
  const required = club.replace('input username: Text', 'input username: Text = "guest"');
  const optional = required.replace('"Username" required', '"Username"');
  const field = '    field username: Text "Username" required';
  for (const omitted of [
    optional,
    required.replace(field, field + ' when code != "open"'),
    required.replace(field, '    card when code != "open"\n  ' + field),
  ]) assert.doesNotMatch(clean(omitted).files.get('Join.tsx')!, /signInWith/);
  assert.match(clean(required).files.get('Join.tsx')!, /signInWith/);
  assert.ok(found(optional.replace('POST /join\n    field', 'POST /join then go Main\n    field')).length);
});

test('a welcome toast after registration keeps the private destination behind sign-in', () => {
  const welcome = checkedJoin.replace('then go Account', 'then toast "Welcome" then go Account');
  const files = clean(welcome).files;
  const page = files.get('Join.tsx')!;
  assert.match(page, /await api.*\/join[\s\S]*toast\('Welcome'\)[\s\S]*signInWith\(f.username, f.secret, .*Account.*account.id/);
  assert.doesNotMatch(page, /navigation.navigate/);
  assert.match(found(welcome.replace('then go Account', 'then ' + checkName + ' then go Account')).join(), /no-role/);
  typecheck(new Map([['welcomeAfterRegistration', files]]));
});

test('a lookup filtered by the submitted login proves which account was created', async () => {
  const lookup = 'i.code == code and lower(i.address) == lower(username)';
  const source = club.replace('api POST /join', `type Invitation
  id: Id
  code: Text
  address: Text
table invitations: Invitation
api POST /join`).replace('  input password: Password min 10\n', '').replace('  add p:', `  let invite = first(i in invitations where ${lookup})
  require invite != none else "Unknown."
  input password: Password min 10 here
  add p:`).replace('username: username,', 'username: invite.address,') + `api POST /invite
  allow member
  add entry: Invitation = {code: "open", address: "River@example.test"}
  return {id: entry.id}
`;
  assert.match(clean(source).files.get('Join.tsx')!, /signInWith\(f.username, f.password/);
  for (const other of [
    source.replace(lookup, lookup.replace(' and ', ' or ')),
    source.replace(lookup, lookup.replace('i.address', 'i.code')),
    source.replace(lookup, lookup + ': {address: i.code}'),
    source.replace('  add p:', '  set invite.address = "changed"\n  add p:'),
  ]) assert.match(found(other).join(), /Remove .*here/);
  await serving('matchedLookup', source, async call => {
    assert.equal((await call('POST', '/invite', {}, 'member')).status, 200);
    const join = (username: string) => call('POST', '/join', {username, password: 'TenLetters', code: 'open'});
    assert.equal((await join('someone@example.test')).status, 409);
    assert.equal((await join('river@example.test')).status, 200);
    assert.equal((await call('POST', '/_signin/password', {username: 'RIVER@example.test', password: 'TenLetters'})).status, 200);
  });
});

test('a deferred blank confirmation reports mismatch after the password itself passes', () => {
  const late = clean(club.trimEnd() + ' last\n').files.get('Join.tsx')!;
  const normal = clean(club).files.get('Join.tsx')!;
  assert.match(late, /\$repeat_password: \[.*value === '' \? 'Mismatch'/);
  assert.match(normal, /\$repeat_password: \[.*value === '' \? 'Complete every field\.'/);
  assert.match(late, /password: \[sayInstead\('Complete every field\.', rules\.required\(\)\)/);
});

test('consuming an invitation preserves a proven login without permitting a changed address', async () => {
  const source = club.replace('api POST /join', `type Invitation
  id: Id
  code: Text
  address: Text
  used: Bool
table invitations: Invitation
api POST /join`).replace('  add p:', `  let invite = first(i in invitations where i.code == code and i.address == lower(username))
  require invite != none else "Unknown."
  require not invite.used else "Used."
  set invite.used = true
  add p:`).replace('username: username,', 'username: invite.address,')
    .replace('POST /join\n    field', 'POST /join then go Main\n    field') + `api POST /invite
  allow member
  add entry: Invitation = {code: "open", address: "river", used: false}
  return {id: entry.id}
`;
  const files = clean(source).files;
  assert.match(files.get('Join.tsx')!, /signInWith\(f.username, f.password/);
  typecheck(new Map([['used_invitation', files]]));
  for (const other of [
    source.replace('set invite.used = true', 'set invite.address = "changed"'),
    source.replace('set invite.used = true', `let another = first(i in invitations where i.id == invite.id)
  require another != none else "Unknown."
  set another.address = "changed"`),
    source.replace('and i.address', 'or i.address'),
    source.replace('i.address == lower(username)', 'i.code == lower(username)'),
  ]) assert.match(found(other).join(), /no-role/);
  await serving('used-invitation', source, async call => {
    assert.equal((await call('POST', '/invite', {}, 'member')).status, 200);
    const join = (username: string, password: string) => call('POST', '/join', { username, password, code: 'open' });
    assert.equal((await join('someone', 'TenLetters')).status, 409);
    assert.equal((await join('River', 'short')).status, 400);
    const attempts = await Promise.all([join('River', 'TenLetters'), join('River', 'TenLetters')]);
    assert.deepEqual(attempts.map(a => a.status).sort(), [200, 409]);
    assert.equal((await call('POST', '/_signin/password', {username: 'RIVER', password: 'TenLetters'})).status, 200);
  });
});

test('a trailing welcome message cannot bypass the registration sign-in handoff', () => {
  const source = checkedJoin.replace('then go Account(account.id)', 'then go Account(account.id) then toast "Welcome"');
  const files = clean(source).files;
  const page = files.get('Join.tsx')!;
  assert.match(page, /toast\('Welcome'\)[\s\S]*signInWith\(f.username, f.secret, .*Account.*account.id/);
  assert.doesNotMatch(page, /navigation.navigate/);
  assert.match(found(source.replace('then toast', 'then ' + checkName + ' then toast')).join(), /no-role/);
  assert.match(found(source.replace('then toast', 'then go Main then toast')).join(), /no-role/);
  typecheck(new Map([['trailingWelcome', files]]));
});

test('registration caps count normalized characters on the server and carry into the form', async () => {
  const source = club.replace('Password min 10', 'Password min 10 max 12');
  assert.match(clean(source).files.get('Join.tsx')!, /rules.password\(10, 'Short', undefined, 12\)/);
  const worded = source.replace('confirm "Repeat"', 'max 12 else "Long" confirm "Repeat"');
  assert.match(clean(worded).files.get('Join.tsx')!, /rules.password\(10, 'Short', undefined, 12, 'Long'\)/);
  for (const limit of ['9', '10.5', '201']) {
    assert.ok(found(source.replace('max 12', 'max ' + limit)).length);
    assert.ok(found(worded.replace('max 12 else', 'max ' + limit + ' else').replace('min 10 max 12', 'min 10')).length);
  }
  for (const cap of [201, 12.5, 15]) {
    assert.ok(found(worded.replace('max 12 else', 'max ' + cap + ' else')).some(msg => msg.includes('max 12')));
  }
  for (const floor of [7, 8.5, 9]) {
    assert.ok(found(worded.replace('min 10 else', 'min ' + floor + ' else')).some(msg => msg.includes('min 10')));
  }
  await serving('bounded-registration', source, async call => {
    const join = (password: string) => call('POST', '/join', {username: 'river', code: 'open', password});
    const over = await join('ab😀'.repeat(4) + 'x');
    assert.equal(over.status, 400);
    assert.match(JSON.stringify(over.body), /Use 12 characters or fewer/);
    assert.equal((await join('ae\u0301😀'.repeat(4))).status, 200);
  });
});

test('a registration form inherits last from the Password input without moving guards or writes', async () => {
  const later = club.replace('input password: Password min 10', 'input password: Password min 10 last');
  const explicit = club.trimEnd() + ' last\n';
  assert.equal(clean(later).files.get('Join.tsx'), clean(explicit).files.get('Join.tsx'));
  assert.deepEqual(clean(later).server, clean(club).server);
  for (const bad of [later.replace(' last', ' last first'), later.replace(' last', ' first last'),
    later.replace(' last', ' last last'), later.replace('input code: Text', 'input code: Text last'),
    later.trimEnd() + ' first\n']) assert.match(found(bad).join('\n'), /Password/);
  await serving('late-blanks', later, async call => {
    const join = (code: string) => call('POST', '/join', { username: 'river', code, password: '' });
    assert.match(JSON.stringify((await join('used')).body), /Invitation already used/);
    assert.equal((await join('open')).status, 400);
  });
});

test('noSpaces refuses whitespace only for opted-in passwords, in the declared order', async () => {
  const input = club.replace('input password: Password min 10', 'input password: Password min 10 noSpaces');
  const source = input.replace('else "Short" confirm', 'else "Short" noSpaces else "Remove spaces." confirm');
  const page = clean(source).files.get('Join.tsx')!;
  assert.match(page, /rules\.noSpaces\('Remove spaces\.'\)/);
  assert.match(clean(input).files.get('Join.tsx')!, /rules\.noSpaces\(\)/);
  assert.doesNotMatch(clean(club).files.get('Join.tsx')!, /rules\.noSpaces/);
  for (const bad of [source.replace('10 noSpaces','10'), input.replace('10 noSpaces','10 noSpaces noSpaces'),
    club.replace('input code: Text','input code: Text noSpaces'),club.replace('"Username" required','"Username" noSpaces')]) {
    assert.match(found(bad).join('\n'), /noSpaces/);
  }
  await serving('withoutSpaces',source,async call => {
    const join = (code: string,password: string) => call('POST','/join',{username:'river',code,password});
    assert.match(JSON.stringify((await join('used','Map 22#Wave')).body), /Invitation already used/);
    for (const value of ['Map 22#Wave',' Map22#Wave','Map22#Wave ','Map\t22#Wave','Map\u00a022#Wave']) {
      const result = await join('open',value);
      assert.equal(result.status,400);
      assert.match(JSON.stringify(result.body),/without spaces/);
      assert.ok(!JSON.stringify(result.body).includes('Map'));
    }
    assert.equal((await join('open','Map22#Wave')).status,200);
  });
  await serving('withSpaces',club,async call => {
    assert.equal((await call('POST','/join',{username:'river',code:'open',password:'Map 22#Wave'})).status,200);
  });
});

test('default length limits precede the optional whitespace rule', async () => {
  const source = club.replace('input password: Password min 10', 'input password: Password min 8 noSpaces').replace('min 10 else "Short"', 'min 8 else "Short"');
  await serving('lengthBeforeSpaces', source, async call => {
    const reply = async (password: string) => (await call('POST','/join',{code:'open',username:'river',password})).body;
    assert.match(JSON.stringify(await reply('Xy 4!Pq')), /8 characters or more/);
    assert.match(JSON.stringify(await reply('Xy 4!Pqz')), /without spaces/);
    assert.match(JSON.stringify(await reply('Xy 4!Pqz'.padEnd(200,'a'))), /without spaces/);
    assert.match(JSON.stringify(await reply('Xy 4!Pqz'.padEnd(201,'a'))), /200 characters or fewer/);
  });
});

test('password alphabets apply to raw registration values on the form and server', async () => {
  const restrict = (rule: string) => club.replace('input password: Password min 10', 'input password: Password min 10 ' + rule);
  for (const [name, rule, valid, invalid] of [
    ['printable', 'ascii', 'Map22~Wave!', ['Map22 Wave', 'Map22\x7fWave']],
    ['lettersDigits', 'alnum', 'Map22aWave', ['Map22!Wave', 'Map22-Wave']],
    ['punctuation', 'alnum "!?"', 'Map22!?Wave', ['Map22.Wave', 'Map22[Wave']],
  ] as const) {
    const input = restrict(rule);
    const source = input.replace('else "Short" confirm', 'else "Short" ' + rule + ' else "Invalid password." confirm');
    assert.match(clean(input).files.get('Join.tsx')!, /rules\.passwordChars/);
    assert.match(clean(source).files.get('Join.tsx')!, /rules\.passwordChars\(.*'Invalid password\.'/);
    assert.match(clean(input).files.get('Join.tsx')!, /value === f\.password /);
    if (name === 'punctuation') clean(source.replace('alnum "!?" else', 'alnum "?!?" else'));
    await serving(name, source, async call => {
      const join = (code: string, password: string) => call('POST','/join',{username:'river',code,password});
      assert.match(JSON.stringify((await join('used','Map22éWave')).body), /Invitation already used/);
      for (const value of [...invalid,'Map22éWave','Map22KWave','Map22\nWave']) {
        const result = await join('open', value);
        assert.equal(result.status, 400, value);
        assert.ok(!JSON.stringify(result.body).includes('Map'));
      }
      assert.equal((await join('open', valid)).status, 200);
    });
  }
  for (const bad of [restrict('ascii alnum'), restrict('alnum " a"'), restrict('alnum "é"'),
    club.replace('input code: Text', 'input code: Text ascii'),
    restrict('alnum').replace('else "Short" confirm','else "Short" alnum "!" confirm')]) {
    assert.match(found(bad).join('\n'), /ascii|alnum/);
  }
});

test('Password input messages reach both the server and the form without moving guards', async () => {
  const input = 'input password: Password';
  const example = club.replace(input + ' min 10',
    input + ' else "Choose another." min 10 else "Too short." max 15 else "Too long." alnum "!?" else "Letters and digits or !?" last');
  const bare = example.replace(' required else "Complete every field." min 10 else "Short"', '');
  const page = clean(bare).files.get('Join.tsx')!;
  assert.match(page, /rules\.password\(10, 'Too short\.', 'Choose another\.', 15, 'Too long\.'\)/);
  assert.match(page, /rules\.passwordChars\('!\?', 'Letters and digits or !\?'\)/);
  assert.match(clean(example).files.get('Join.tsx')!, /rules\.password\(10, 'Short'/);
  await serving('passwordMessages', bare, async call => {
    const join = (code: string, password: string) => call('POST', '/join', {username:'river', code, password});
    assert.match(JSON.stringify((await join('used','a')).body), /Invitation already used/);
    for (const [secret, reason] of [['','Choose another.'], ['abcdefghi','Too short.'],
      ['MeldBright12!?xy','Too long.'], ['MeldBright#','Letters and digits or !?']] as const) {
      const response = await join('open', secret);
      assert.equal(response.status, 400);
      assert.ok(JSON.stringify(response.body).includes(reason), JSON.stringify(response.body));
      if (secret) assert.ok(!JSON.stringify(response.body).includes(secret));
    }
    assert.equal((await join('open','MeldBright12!')).status, 200);
  });
  for (const invalid of ['min 10 else ""', 'else "{password}"', 'min 10 else "A" else "B"', 'last else "A"']) {
    assert.ok(found(club.replace(input + ' min 10', input + ' ' + invalid)).length);
  }
});

test('only a last Password uses the minimum message for blanks without a required message', async () => {
  for (const order of [' last', '']) {
    const source = club.replace('input password: Password min 10', 'input password: Password min 10 else "Too short."' + order)
      .replace(' required else "Complete every field." min 10 else "Short"', '');
    const page = clean(source).files.get('Join.tsx')!;
    assert.equal(page.includes("rules.required('Too short.')"), !!order);
    await serving(order ? 'lateBlank' : 'earlyBlank', source, async call => {
      const result = await call('POST','/join',{username:'river',code:'open',password:''});
      assert.equal(result.status, 400);
      assert.match(JSON.stringify(result.body), order ? /Too short\./ : /Required/);
    });
  }
});

test('here preserves the preceding Password rule for a trailing message', async () => {
  const source = club.replace('  input password: Password min 10', `  require alphanumeric(username) else "Bad name."
  input password: Password min 10 here else "Too short."`)
    .replace(' required else "Complete every field." min 10 else "Short"', '');
  assert.match(clean(source).files.get('Join.tsx')!, /rules\.password\(10, 'Too short\.'/);
  await serving('hereMessage', source, async call => {
    const submit = (username: string, password: string) => call('POST', '/join', { username, code: 'used', password });
    assert.match(JSON.stringify((await submit('bad!', 'short')).body), /Bad name/);
    assert.match(JSON.stringify((await submit('river', 'short')).body), /Too short/);
    assert.match(JSON.stringify((await submit('river', 'LongEnough')).body), /Invitation already used/);
  });
  const ascii = source.replace('min 10 here', 'min 10 max 40 ascii here');
  assert.deepEqual(clean(ascii).files, clean(ascii.replace('here else "Too short."', 'else "Too short." here')).files);
  for (const bad of ['here', 'min 10 else "Other" here', 'min 10 here here']) {
    assert.ok(found(source.replace('min 10 here', bad)).length);
  }
});

test('a private destination after manual registration gets a sign-in action for the form', () => {
  const folded = club.replace('username: username,', 'username: lower(username),')
    .replace('-> POST /join', '-> POST /join then go Main');
  for (const mode of ['exact', 'distinct']) {
    const source = folded.replace('users people: Person', 'users people: Person ' + mode);
    const errors = found(source);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /no-role.*automatic sign-in.*then signIn/);
    assert.doesNotMatch(clean(source.replace('then go Main', 'then signIn')).files.get('Join.tsx')!, /signInWith/);
    assert.match(clean(source.replace('lower(username)', 'username')).files.get('Join.tsx')!, /signInWith/);
  }
  for (const mode of ['', ' spaces']) {
    const source = folded.replace('users people: Person', 'users people: Person' + mode);
    assert.match(clean(source).files.get('Join.tsx')!, /signInWith/);
    assert.match(found(source + '  button "Skip" -> go Main\n').join(), /only go to other public/);
  }
});

test('password ordering keeps a trailing message with its field label or preceding rule', () => {
  const base = club.replace(' required else "Complete every field." min 10 else "Short" confirm "Repeat" else "Mismatch"', '');
  for (const order of ['first', 'last']) {
    for (const field of ['"Password"', '"Password" min 10', '"Password" confirm "Repeat"']) {
      const source = base.replace('"Password"', field + ' ' + order + ' else "Invalid."');
      const usual = base.replace('"Password"', field + ' else "Invalid." ' + order);
      assert.deepEqual(clean(source).files, clean(usual).files);
      assert.ok(found(source.replace(order + ' else', 'else "Duplicate" ' + order + ' else')).length);
    }
    const source = base.replace('min 10', 'min 10 ' + order + ' else "Too short."');
    const usual = base.replace('min 10', 'min 10 else "Too short." ' + order);
    assert.deepEqual(clean(source).files, clean(usual).files);
    assert.deepEqual(clean(source).server, clean(usual).server);
    assert.ok(found(base.replace('min 10', order + ' else "No rule."')).length);
  }
});
