import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `app "Library"
  home Books
  users people: Person
  public Shelf, Join inline else "Please sign in."
type Person
  id: Id
  username: Text
  password: Password
  role: member
screen Books
  text "My books"
screen Shelf
  text "Public shelf"
screen Join
  form "Register" -> POST /join then go Books
    field username: Text "Username" required
    field password: Password "Password" min 10 last
api POST /join
  allow anyone
  input username: Text
  input password: Password min 10
  add account: Person = {username: username, password: password, role: member}
  return {id: account.id}
`;

test('one public form can appear below sign-in with custom text for private links', () => {
  const files = clean(source).files;
  assert.match(files.get('_app.tsx')!, /inlineJoin=\{['"]Join['"]\}/);
  assert.match(files.get('_app.tsx')!, /privateNotice=\{['"]Please sign in\.['"]\}/);
  typecheck(new Map([['inlineJoin',files]]));
});

test('inline sign-up never renders private or parameterised screens or dynamic notices', () => {
  for (const sourceText of [
    source.replace('Shelf, Join inline', 'Shelf inline, Join inline'),
    source.replace('Join inline', 'Books inline'),
    source.replace('screen Join','screen Join(id: Id)'),
    source.replace('screen Join','screen Join\n  data jobs = GET /jobs'),
    source.replace('Please sign in.', '{user.username}'),
    source.replace('Please sign in.', '  '),
  ]) assert.match(found(sourceText).join('\n'), /inline|public|plain text/);
});

test('a public registration cannot spend an invitation from an existing session', () => {
  for (const program of [source, source.replace('go Books', 'signIn')]) {
    const page = clean(program).files.get('Join.tsx')!;
    assert.match(page, /<RegistrationGate>[\s\S]*<FormBlock[\s\S]*<\/RegistrationGate>/);
  }
});

test('else signIn discards private links so the normal role home opens after login', () => {
  for (const target of ['signIn', 'signIn "Please sign in."']) {
    const page = clean(source.replace('"Please sign in."', target)).files.get('_app.tsx')!;
    assert.match(page, /homeAfterLogin/);
    assert.equal(page.includes('privateNotice'), target.includes('"'));
  }
  assert.doesNotMatch(clean(source).files.get('_app.tsx')!, /homeAfterLogin/);
});

test('a public destination may explain a private link without changing the destination', () => {
  const redirect = source.replace('else "Please', 'else Shelf "Please');
  const app = clean(redirect).files.get('_app.tsx')!;
  assert.match(app, /visitorHome=\{'Shelf'\}/);
  assert.match(app, /privateNotice=\{'Please sign in\.'\}/);
  assert.match(found(redirect.replace('Please sign in.', '{user.username}')).join(), /plain text/);
  assert.match(found(redirect.replace('else Shelf', 'else Books')).join(), /public/);
});

test('a public screen can share sign-in with an inline registration form', () => {
  const welcome = source.replace('Shelf, Join inline', 'Shelf signIn, Join inline')
    .replace('  text "Public shelf"', '  data count = GET /total\n  text "{count} books"')
    + 'api GET /total\n  allow anyone\n  return 5\n';
  const app = clean(welcome).files.get('_app.tsx')!;
  assert.match(app, /signInPage=\{'Shelf'\}/);
  assert.match(app, /inlineJoin=\{'Join'\}/);
  assert.match(found(welcome.replace('allow anyone\n  return 5', 'allow signedIn\n  return 5')).join(), /public|anyone/);
  assert.match(found(welcome.replace('screen Shelf', 'screen Shelf(id: Id)')).join(), /parameter/);
  assert.match(found(welcome.replace('Join inline', 'Join signIn')).join(), /signIn/);
});

test('reopening a page embedded in sign-in keeps the credential form mounted', () => {
  const shelf = source.replace('screen Shelf', 'screen Shelf standalone\n  button "Shelf" -> go Shelf');
  const files = clean(shelf.replace('public Shelf,', 'public Shelf signIn,')).files;
  const page = files.get('Shelf.tsx')!;
  assert.doesNotMatch(page, /navigation\.replace/);
  assert.match(page, /reopen\$\(\);/);
  assert.match(clean(shelf).files.get('Shelf.tsx')!, /navigation\.replace\('Shelf'\)/);
  typecheck(new Map([['reopenSignIn', files]]));
});

test('an inline registration can link to another public screen without opening a private one', () => {
  const link = source.replace('api POST /join', '  button "Back to shelf" -> go Shelf\napi POST /join');
  const files = clean(link).files;
  assert.match(files.get('Join.tsx')!, /Back to shelf/);
  typecheck(new Map([['inlineLink', files]]));
  assert.match(found(link.replace('go Shelf', 'go Books')).join(), /no-role/);
  assert.match(found(link.replace('go Shelf', 'POST \/join')).join(), /bad-app/);
  assert.match(found(link.replace('go Shelf', 'go Join')).join(), /bad-app/);
});

test('only an unconditional inline exit replaces the automatic link to the same page', () => {
  const app = (guard: string) => clean(source.replace('api POST /join',
    '  button "Browse"' + guard + ' -> go Shelf\napi POST /join')).files.get('_app.tsx')!;
  assert.match(app(''), /inlineLinks=\{\['Shelf'\]\}/);
  assert.doesNotMatch(app(' when false'), /inlineLinks/);
  assert.doesNotMatch(app(' disabled if true'), /inlineLinks/);
});

test('an inline form may explain how to obtain an invitation in plain text', () => {
  const withText = (line: string) => source.replace('  form "Register"', '  ' + line + '\n  form "Register"');
  const built = clean(withText('text "Ask a librarian for a code." muted'));
  assert.match(built.files.get('Join.tsx')!, /Ask a librarian for a code/);
  assert.match(built.files.get('_app.tsx')!, /inlineJoin=/);
  for (const line of ['text "{user.username}"', 'text "Help" when true', 'text "Help" -> signIn']) {
    assert.ok(found(withText(line)).length);
  }
});

test('a separate invitation page may link back to sign-in without nesting a second sign-in button', () => {
  const link = source.replace('api POST /join', '  button "Back to sign in" -> signIn\napi POST /join');
  const files = clean(link).files;
  assert.match(files.get('Join.tsx')!, /<SignedOutOnly>[\s\S]*Back to sign in[\s\S]*<\/SignedOutOnly>/);
  assert.match(found(link.replace('-> signIn', '-> toast "Wait" then signIn')).join(), /bad-app/);
  typecheck(new Map([['inlineBack', files]]));
});

test('a guest link can open registration only for visitors, outside the signed-in tabs', () => {
  const link = source.replace('Join inline', 'Join guest');
  const files = clean(link).files;
  assert.match(files.get('_app.tsx')!, /guest=\{\['Join'\]\}/);
  assert.match(found(link.replace('home Books', 'tabs Books, Join')).join(), /guest/);
  typecheck(new Map([['guestLink', files]]));
});

test('guest pages can share sign-in without becoming signed-in destinations', () => {
  for (const pages of ['Shelf signIn guest, Join guest inline', 'Shelf guest signIn, Join inline guest']) {
    const example = source.replace('Shelf, Join inline', pages);
    const app = clean(example).files.get('_app.tsx')!;
    assert.match(app, /guest=\{\['Shelf', 'Join'\]\}/);
    assert.match(app, /signInPage=\{'Shelf'\}/);
    assert.match(app, /inlineJoin=\{'Join'\}/);
    assert.match(found(example.replace('home Books', 'tabs Books, Join')).join(), /guest/);
    assert.match(found(example.replace('screen Shelf', 'screen Shelf(id: Id)')).join(), /parameter/);
  }
  for (const tags of ['guest guest', 'signIn inline', 'inline signIn', 'inline guest inline', 'guest signIn guest']) {
    assert.ok(found(source.replace('Join inline', 'Join ' + tags)).length);
  }
});

test('sign-in uses the public registration email label without changing a text username', () => {
  const email = source.replace('"Username"', '"Email"');
  const result = clean(email);
  assert.match(result.files.get('_app.tsx')!, /\bemailLabel\b/);
  assert.doesNotMatch(result.files.get('_app.tsx')!, /usernames="email"/);
  assert.deepEqual(result.server, clean(source).server);
  assert.doesNotMatch(clean(source).files.get('_app.tsx')!, /\bemailLabel\b/);
  const mixed = email.replace('Shelf, Join inline', 'Shelf, Join inline, Other') +
    source.slice(source.indexOf('screen Join'), source.indexOf('api POST')).replace('screen Join', 'screen Other');
  assert.doesNotMatch(clean(mixed).files.get('_app.tsx')!, /\bemailLabel\b/);
  typecheck(new Map([['email_label', result.files]]));
});

test('a guest route may send signed-in visitors to a public refusal without supplying parameters', () => {
  const program = source.replace('Shelf, Join inline', 'Shelf, Join guest(Denied), Denied')
    + 'screen Denied standalone\n  text "No access"\n  button "Shelf" -> go Shelf\n';
  const files = clean(program).files;
  assert.match(files.get('_app.tsx')!, /guestRedirects=\{\[\['Join', 'Denied'\]\]\}/);
  for (const bad of [
    program.replace('guest(Denied)', 'guest(Books)'),
    program.replace('guest(Denied)', 'guest(Join)'),
    program.replace('guest(Denied), Denied', 'guest(Denied), Denied guest'),
    program.replace('Denied standalone', 'Denied(reason: Text) standalone'),
    program.replace('guest(Denied)', 'guest(Unknown)'),
  ]) assert.match(found(bad).join(), /guest/);
  typecheck(new Map([['guestRedirect', files]]));
});

test('a guest modifier on a declared public screen cannot expose a private route', () => {
  for (const rule of ['guest', 'guest(Shelf)']) {
    const app = source.replace('Join inline', 'Join inline ' + rule).replace('screen Join', 'screen Join standalone');
    for (const header of [rule + ' standalone', 'standalone ' + rule]) {
      const local = source.replace('screen Join', 'screen Join ' + header);
      assert.deepEqual(clean(local).files, clean(app).files);
      assert.deepEqual(clean(local).server, clean(app).server);
    }
  }
  for (const bad of [
    source.replace('screen Books', 'screen Books guest'),
    source.replace('screen Join', 'screen Join guest(Books)'),
    source.replace('screen Join', 'screen Join guest(Join)'),
    source.replace('screen Join', 'screen Join guest guest'),
    source.replace('Join inline', 'Join inline guest').replace('screen Join', 'screen Join guest(Shelf)'),
    source.replace('screen Join', 'screen Join guest(Shelf)').replace('screen Shelf', 'screen Shelf guest'),
  ]) assert.match(found(bad).join(), /guest/);
});

test('a fixed heading can introduce one inline form without hiding more actions', () => {
  const grouped = source.replace(/  form "Register"[\s\S]*?(?=api POST)/, body =>
    '  hero "Library" "Read together"\n  section "Membership"\n' + body.replace(/^  /gm, '    '));
  const files = clean(grouped).files;
  assert.match(files.get('Join.tsx')!, /Membership/);
  assert.match(files.get('Join.tsx')!, /<RegistrationGate>[\s\S]*<FormBlock/);
  typecheck(new Map([['groupedJoin', files]]));
  for (const bad of [
    grouped.replace('Read together', '{now}'),
    grouped.replace('"Membership"', '"Membership" when true'),
    grouped.replace('api POST', '    button "Private" -> go Books\napi POST'),
    grouped.replace('api POST', '    form "Again" -> POST /join\n      field name: Text "Name"\napi POST'),
  ]) assert.match(found(bad).join('\n'), /inline/);
});

test('inline public navigation permits static layout and shared links, checking every exit', () => {
  const row = '  row\n    button "Browse" -> go Shelf\n    button "Login" -> signIn';
  const direct = source.replace('screen Join\n', 'screen Join\n' + row + '\n');
  const shared = direct.replace(row, '  use Menu()') + '\nview Menu()\n' + row + '\n';
  const nested = direct.replace('  row\n', '  column\n    card\n      row\n').replaceAll('\n    button', '\n        button');
  const apps = new Map<string, Map<string, string>>();
  for (const [key, program] of Object.entries({direct, shared, nested})) {
    const files = clean(program).files;
    assert.match(files.get('_app.tsx')!, /inlineLinks=\{\['Shelf'\]\}/);
    assert.match(files.get('Join.tsx')!, /<RegistrationGate>/);
    apps.set(key, files);
    assert.doesNotMatch(clean(program.replace('"Browse" ->', '"Browse" disabled if true ->')).files.get('_app.tsx')!, /inlineLinks/);
    assert.match(found(program.replace('go Shelf', 'go Books')).join('\n'), /inline/);
  }
  typecheck(apps);
  for (const bad of [direct.replace('  row', '  row when true'), shared.replace('use Menu()', 'use Menu() when true'),
    shared.replace('-> go Shelf', '-> signOut'), nested.replace('card', 'card -> go Books')]) {
    assert.match(found(bad).join('\n'), /inline/);
  }
});

test('a trailing first on a form still shows only the first error and keeps the full action', () => {
  for (const end of ['POST /join', 'POST /join then go Books']) {
    const base = source.replace('POST /join then go Books', end);
    const before = base.replace('"Register" ->', '"Register" first ->');
    const after = base.replace('-> ' + end, '-> ' + end + ' first');
    const files = clean(after).files;
    assert.equal(files.get('Join.tsx'), clean(before).files.get('Join.tsx'));
    assert.match(files.get('Join.tsx')!, /firstOnly/);
    assert.ok(found(before.replace('-> ' + end, '-> ' + end + ' first')).length);
  }
});

test('a consistent registration name, handle or alias carries through to sign-in unless explicitly labelled', () => {
  for (const label of ['Handle', 'Alias', 'Name']) {
    const named = source.replace('"Username"', '"' + label + '"');
    const result = clean(named);
    assert.ok(result.files.get('_app.tsx')!.includes("signInLabels={['" + label + "', 'Sign in']}"));
    assert.deepEqual(result.server, clean(source).server);
    const explicit = named.replace('users people: Person', 'users people: Person labels "Member ID" "Enter"');
    assert.match(clean(explicit).files.get('_app.tsx')!, /signInLabels=\{\['Member ID', 'Enter'\]\}/);
    const mixed = named.replace('Shelf, Join inline', 'Shelf, Join inline, Other') +
      source.slice(source.indexOf('screen Join'), source.indexOf('api POST')).replace('screen Join', 'screen Other');
    assert.doesNotMatch(clean(mixed).files.get('_app.tsx')!, /signInLabels=/);
  }
  assert.doesNotMatch(clean(source.replace('"Username"', '"Choose username"')).files.get('_app.tsx')!, /signInLabels=/);
});

test('the sign-in label follows the stored username rather than a separate display name', () => {
  const distinct = source.replace('    field username:', '    field name: Text "Name" required\n    field username:')
    .replace('  input username:', '  input name: Text\n  input username:');
  assert.doesNotMatch(clean(distinct).files.get('_app.tsx')!, /signInLabels=/);
  const folded = source.replace('"Username"', '"Name"').replace('username: username,', 'username: lower(username),');
  assert.match(clean(folded).files.get('_app.tsx')!, /signInLabels=\{\['Name', 'Sign in'\]\}/);
});

test('an inline menu can include the current registration page alongside a public exit', () => {
  const menu = '  row\n    button "Browse" -> go Shelf\n    button "Register" -> go Join';
  const direct = source.replace('screen Join\n', 'screen Join\n' + menu + '\n');
  const shared = direct.replace(menu, '  use VisitorMenu()') + '\nview VisitorMenu()\n' + menu + '\n';
  const apps = new Map<string, Map<string, string>>();
  for (const [name, program] of Object.entries({ direct, shared })) {
    const files = clean(program).files;
    assert.match(files.get('_app.tsx')!, /inlineLinks=\{\['Shelf'\]\}/);
    const menuFile = files.get(name === 'direct' ? 'Join.tsx' : 'VisitorMenu.tsx')!;
    assert.match(menuFile, /<OutsideInline>[^]*?navigation\.(?:navigate|replace)\('Join'\)[^]*?<\/OutsideInline>/);
    assert.match(found(program.replace('Shelf, Join inline', 'Shelf signIn, Join inline')).join(), /bad-app/);
    assert.match(found(program.replace('go Shelf', 'go Books')).join(), /no-role/);
    assert.match(found(program.replace('"Browse" ->', '"Browse" disabled if true ->')).join(), /bad-app/);
    apps.set(name, files);
  }
  typecheck(apps);
});

test('a sign-in menu identifies only direct public exits for the surrounding page', () => {
  const menu = source.replace('Shelf, Join inline', 'Shelf, Welcome signIn, Join') + `
screen Welcome
  use Menu(active: "Welcome")
  button "Message" -> toast "Hello" then go Join
view Menu(active: Text)
  button "Browse" disabled if active == "Shelf" -> go Shelf
  button "Register" -> go Join
`;
  const files = clean(menu).files;
  const links = [...files.values()].join('\n').match(/opens=\{?['"](?:Shelf|Join)['"]\}?/g) ?? [];
  assert.equal(links.length, 2);
  assert.ok(links.some(link => link.includes('Shelf')));
  assert.ok(links.some(link => link.includes('Join')));
  typecheck(new Map([['signInMenu', files]]));
});

test('shared sign-in requires one always visible username registration form', () => {
  const shared = source.replace('Join inline', 'Join inline shared guest');
  const files = clean(shared).files;
  assert.match(files.get('_app.tsx')!, /sharedLogin/);
  const page = files.get('Join.tsx')!;
  assert.match(page, /sharedUsername="username"/);
  assert.match(page, /<TextField[^>]+autoCapitalize="none"[^>]+autoComplete="username"/);
  assert.doesNotMatch(clean(source).files.get('Join.tsx')!, /sharedUsername/);
  for (const bad of [
    shared.replace('then go Books','then go Books when true'),
    shared.replace('"Username" required', '"Username" required = "other"'),
    shared.replaceAll('username', 'email').replace('email: Text\n  password', 'email: Email\n  password'),
    shared.replace('POST /join then go Books', 'go Books'),
  ]) assert.match(found(bad).join('\n'), /Remove .shared./);
  typecheck(new Map([['shared', files]]));
});

test('shared credentials need a free username box and no other actions in the form', () => {
  const shared = source.replace('Join inline', 'Join inline shared');
  for (const bad of [
    shared.replace('field username: Text', 'field username: bob | sue'),
    shared.replace('api POST /join', '    button "Other" -> POST /join {username: username, password: password}\napi POST /join'),
  ]) assert.match(found(bad).join('\n'), /Remove .shared./);
});

test('switching registration shows only the two login boxes until requested', () => {
  const switching = source.replace('Join inline', 'Join inline switch guest')
    .replace('min 10 last', 'min 10 last confirm "Again"\n    field invitation: Text? "Invitation"')
    .replace('  input username:', '  input invitation: Text?\n  input username:');
  const files = clean(switching).files;
  const page = files.get('Join.tsx')!;
  assert.match(page, /switchLabels=\{\['Register', 'Back'\]\}/);
  assert.match(page, /form.registering && \(\s*<TextField\s+label="Invitation"/);
  assert.match(page, /form.registering && \(\s*<PasswordField\s+label="Again"/);
  assert.match(page, /autoComplete=\{form.registering \? 'new-password' : 'current-password'\}/);
  assert.match(clean(switching.replace('switch guest','switch "Join" "Cancel" guest')).files.get('Join.tsx')!, /switchLabels=\{\['Join', 'Cancel'\]\}/);
  assert.match(found(switching.replace('switch guest','switch "Join" guest')).join('\n'), /switch/);
  assert.match(found(switching.replace('field username: Text','field username: bob | sue')).join('\n'), /Remove .switch./);
  typecheck(new Map([['switching', files]]));
});

test('switching registration cannot show a hidden invitation in either login label', () => {
  for (const label of ['Username', 'Password']) {
    const program = source.replace('Join inline', 'Join inline switch')
      .replace('    field username:', '    field invite: Text "Invitation" required\n    field username:')
      .replace('  input username:', '  input invite: Text\n  input username:')
      .replace('"' + label + '"', '"' + label + ' {invite}"');
    assert.match(found(program).join('\n'), /fixed labels/);
  }
});

test('registration can clear an invitation on failure without treating it as a password', () => {
  const join = source.replace('Join inline', 'Join inline shared')
    .replace('    field password:', '    field invitation: Text? "Invitation" clear\n    field password:')
    .replace('  input password:', '  input invitation: Text? exact\n  input password:');
  const files = clean(join).files;
  const form = files.get('Join.tsx')!;
  assert.match(form, /clearOnFailure=\{\[['"]invitation['"]\]\}/);
  assert.match(form, /secret=\{\[['"]password['"]\]\}/);
  assert.match(form, /exact=\{\[['"]invitation['"]\]\}/);
  typecheck(new Map([['clearInvitation', files]]));
  for (const invalid of [
    join.replace('Invitation" clear', 'Invitation" clear clear'),
    join.replace('Invitation" clear', 'Invitation" clear = "code"'),
    join.replace('Username" required', 'Username" clear required'),
    join.replace('Password" min', 'Password" clear min'),
    'screen Main\n  form "Send" -> POST /send\n    field note: Text "Note" clear\napi POST /send\n  allow anyone\n  input note: Text\n  return note\n',
  ]) assert.match(found(invalid).join(), /clear/);
});

test('a guest landing can redirect signed-in users to a tab available to every role', () => {
  const landing = source.replace('home Books', 'tabs Books, MemberShelf\n  home Shelf, member: Books, staff: Books')
    .replace('public Shelf,', 'public Shelf guest(MemberShelf),')
    .replace('role: member\nscreen', 'role: member | staff\nscreen')
    + 'screen MemberShelf\n  text "Member shelf"\n';
  const files = clean(landing).files;
  assert.match(files.get('_app.tsx')!, /guestRedirects=\{\[\['Shelf', 'MemberShelf'\]\]\}/);
  assert.doesNotMatch(files.get('_app.tsx')!, /open=\{[^}]*MemberShelf/);
  for (const restricted of [
    landing.replace('tabs Books, MemberShelf', 'tabs Books, MemberShelf when user.role == staff'),
    landing.replace('screen MemberShelf', 'screen MemberShelf(id: Id?)'),
    landing.replace('screen MemberShelf', 'screen MemberShelf\n  data privateList = GET /staff') + 'api GET /staff\n  allow staff\n  return 42\n',
  ]) assert.match(found(restricted).join(), /guest/);
});
