import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const app = `app "Reading"
  tabs Books, Loans when user.role != visitor, Desk "Staff" icon key when user.role == librarian
  users people: Person
type Person
  id: Id
  username: Text
  password: Password
  role: visitor | reader | librarian
screen Books
  text "Books"
screen Loans
  text "Loans"
screen Desk
  text "Desk"
`;

test('a role condition hides an individual tab, including in apps with no requests', () => {
  const files = clean(app).files;
  assert.match(files.get('_app.tsx')!, /Loans: \['reader', 'librarian'\], Desk: \['librarian'\]/);
  typecheck(new Map([['roleCondition', files]]));
});

test('tab conditions only narrow automatic visibility and must leave each role a starting tab', () => {
  const restricted = app.replace('  text "Loans"', '  data n = GET /count\n  text n') + 'api GET /count\n  allow reader\n  return 3\n';
  assert.match(clean(restricted).files.get('_app.tsx')!, /Loans: \['reader'\]/);
  assert.match(found(restricted.replace('!= visitor', '== librarian')).join('\n'), /no-role.*Loans/);
  assert.match(found(app.replace('Books,', 'Books when user.role != visitor,')).join('\n'), /no-role.*visitor/);
  assert.match(found(app.replace('== librarian', '== missing')).join('\n'), /bad-app.*missing/);
  assert.match(found(app.replace('  users people: Person\n', '')).join('\n'), /bad-app.*users/);
  assert.match(found(app.replace('user.role != visitor','true')).join('\n'), /syntax.*user.role/);
});

test('a tab can include or exclude a list of roles without widening read access', () => {
  const list = app.replace('!= visitor', 'in [librarian, reader]').replace('== librarian', 'not in [visitor, reader]');
  assert.equal(clean(list).files.get('_app.tsx'), clean(app).files.get('_app.tsx'));
  const restricted = list.replace('  text "Loans"', '  data n = GET /count\n  text n') + 'api GET /count\n  allow reader\n  return 3\n';
  assert.match(clean(restricted).files.get('_app.tsx')!, /Loans: \['reader'\]/);
  assert.match(found(restricted.replace('[librarian, reader]', '[librarian, visitor]')).join('\n'), /no-role.*Loans/);
  assert.match(found(list.replace('Books,', 'Books when user.role in [reader],')).join('\n'), /no-role.*visitor/);
});

test('every tab list must name known roles and have a user', () => {
  const list = app.replace('!= visitor', 'in [reader, librarian]');
  for (const roles of ['[]', 'reader', '[reader, "librarian"]', '[reader, 1]', '[reader', '[reader, user.role]']) {
    assert.match(found(list.replace('[reader, librarian]', roles)).join('\n'), /syntax.*user.role/);
  }
  assert.match(found(list.replace('reader, librarian', 'reader, missing')).join('\n'), /bad-app.*missing/);
  assert.match(found(list.replace('in [reader', 'not in [missing')).join('\n'), /bad-app.*missing/);
  assert.match(found(list.replace('  users people: Person\n', '')).join('\n'), /bad-app.*users/);
});

test('repeated role comparisons on a tab have the same visibility as role lists', () => {
  const long = app.replace('!= visitor', '== reader or user.role == librarian')
    .replace('== librarian\n  users', '!= visitor and user.role != reader\n  users');
  assert.equal(clean(long).files.get('_app.tsx'), clean(app).files.get('_app.tsx'));
  const restricted = long.replace('  text "Loans"', '  data n = GET /count\n  text n') + 'api GET /count\n  allow reader\n  return 3\n';
  assert.match(clean(restricted).files.get('_app.tsx')!, /Loans: \['reader'\]/);
  assert.match(found(long.replace('or user.role == librarian', 'or user.role == missing')).join('\n'), /bad-app.*missing/);
});

test('a mixed or incomplete tab condition cannot quietly grant a role access', () => {
  for (const expression of ['== reader or librarian', '== reader or user.role != visitor', '!= reader and user.role == librarian', '== reader and user.role == librarian', '!= reader or user.role != visitor']) {
    assert.match(found(app.replace('!= visitor', expression)).join('\n'), /syntax.*user.role/);
  }
});

test('different roles can share a menu with more than five entries if each sees at most five', () => {
  const larger = app.replace('== librarian\n', '== librarian, Help, News, Info when user.role != librarian\n')
    + 'screen Help\n  text "Help"\nscreen News\n  text "News"\nscreen Info\n  text "Info"\n';
  const files = clean(larger).files;
  assert.match(files.get('_app.tsx')!, /Info: \['visitor', 'reader'\]/);
  typecheck(new Map([['separateMenus', files]]));
  const crowded = larger.replace('Info when user.role != librarian', 'Info');
  assert.match(found(crowded).join('\n'), /bad-app.*librarian.*five/);
});

test('the same tab limit applies when requests determine the visible pages', () => {
  const menu = app.replace(/tabs .*/, 'tabs Books, Loans, Desk, Help, News, Info')
    .replace('  text "Loans"', '  data n = GET /loans\n  text n')
    .replace('  text "Desk"', '  data n = GET /desk\n  text n')
    + 'screen Help\n  text "Help"\nscreen News\n  text "News"\nscreen Info\n  text "Info"\n'
    + 'api GET /loans\n  allow reader\n  return 1\napi GET /desk\n  allow librarian\n  return 2\n';
  assert.match(clean(menu).files.get('_app.tsx')!, /Loans: \['reader'\], Desk: \['librarian'\]/);
  assert.match(found(menu.replace('allow reader', 'allow signedIn')).join('\n'), /bad-app.*librarian.*five/);
  assert.match(found(app.replace(/tabs .*/, 'tabs Books, Loans, Desk, Help, News, Info')
    + 'screen Help\n  text "Help"\nscreen News\n  text "News"\nscreen Info\n  text "Info"\n').join('\n'), /bad-app.*five/);
});

test('an explicit signed-in tab keeps the same automatic role restrictions', () => {
  const signed = app.replace('user.role != visitor', 'user.id != none');
  const automatic = app.replace(' when user.role != visitor', '');
  const restricted = (text: string) => text.replace('  text "Loans"', '  data n = GET /count\n  text n') + 'api GET /count\n  allow reader\n  return 3\n';
  for (const render of [(text: string) => text, restricted]) {
    assert.equal(clean(render(signed)).files.get('_app.tsx'), clean(render(automatic)).files.get('_app.tsx'));
  }
  assert.match(found(signed.replace('  users people: Person\n', '')).join('\n'), /bad-app.*users/);
  for (const guard of ['user.id == none', 'user.id != other', 'user.id != none or user.role == visitor']) {
    assert.match(found(signed.replace('user.id != none', guard)).join('\n'), /syntax/);
  }
});

test('requiring sign-in before a tab role test preserves every restriction', () => {
  const site = app.replace('tabs Books,', 'tabs Books, Join when user.id == none,')
    .replace('type Person', '  public Books, Join guest, Desk\ntype Person') + 'screen Join\n  text "Join"\n';
  const signed = site.replaceAll('when user.role', 'when user.id != none and user.role');
  const shell = clean(signed).files.get('_app.tsx')!;
  assert.equal(shell, clean(site).files.get('_app.tsx'));
  assert.match(shell, /visitorTabs=\{\['Books', 'Join'\]\}/);
  assert.match(shell, /Loans: \['reader', 'librarian'\], Desk: \['librarian'\]/);
  assert.equal(clean(signed.replace('!= visitor', 'in [reader, librarian]')).files.get('_app.tsx'), shell);
  assert.match(found(signed.replace('== librarian', '== missing')).join(), /bad-app.*missing/);
  for (const invalid of ['user.id == none and user.role', 'user.id != none or user.role', 'user.id != none and other.role']) {
    assert.match(found(signed.replace('user.id != none and user.role', invalid)).join(), /syntax/);
  }
});

test('missing role means a visitor only on a public tab', () => {
  const site = app.replace('tabs Books,', 'tabs Books, Join when user.id == none,')
    .replace('type Person', '  public Books, Join guest\ntype Person') + 'screen Join\n  text "Join"\n';
  const role = site.replace('user.id == none', 'user.role == none');
  assert.equal(clean(role).files.get('_app.tsx'), clean(site).files.get('_app.tsx'));
  const signed = role.replace('user.role != visitor', 'user.role != none and user.role != visitor');
  assert.equal(clean(signed).files.get('_app.tsx'), clean(site).files.get('_app.tsx'));
  assert.match(found(role.replace('Books, Join guest', 'Books')).join(), /public screen/);
  assert.match(found(role.replace('== none', '== none or user.role == reader')).join(), /syntax/);
});

test('visitor tabs require public screens and stay outside every signed-in role menu', () => {
  const site = app.replace('  tabs Books,', '  tabs Books, Join "Register" when user.id == none,')
    .replace('type Person', '  public Books, Join guest\ntype Person') + 'screen Join\n  text "Join"\n';
  const { files } = clean(site);
  const shell = files.get('_app.tsx')!;
  assert.match(shell, /visitorTabs=\{\['Books', 'Join'\]\}/);
  assert.match(shell, /tabs=\{\['Books', 'Loans', 'Desk'\]\}/);
  assert.match(shell, /Join: 'Register'/);
  assert.match(shell, /Desk: \['librarian'\]/);
  typecheck(new Map([['visitorMenu', files]]));
  const privatePage = site.replace('public Books, Join guest', 'public Books');
  assert.match(found(privatePage).join(), /public/);
  assert.match(found(site.replace('screen Join', 'screen Join(id: Id)')).join(), /opened with nothing/);
  assert.match(found(site.replace('type Person', '  home Join\ntype Person')).join(), /starting screen/);
  assert.match(found(site.replace('type Person', '  home Books, reader: Join\ntype Person')).join(), /tabs/);
  assert.match(found(site.replace('  tabs Books,', '  tabs Books, Join,')).join(), /duplicate-name/);
  const guarded = site.replace('tabs Books,', 'tabs Books when user.id != none,');
  assert.match(clean(guarded).files.get('_app.tsx')!, /visitorTabs=\{\['Join'\]\}/);
  const extra = ['One', 'Two', 'Three', 'Four'];
  const crowded = site.replace('tabs Books,', 'tabs Books, ' + extra.join(', ') + ',')
    .replace('public Books,', 'public Books, ' + extra.join(', ') + ',')
    + extra.map(name => 'screen ' + name + '\n  text "Public"\n').join('');
  assert.match(found(crowded).join(), /visitor.*five/i);
});

test('fresh resets only the requested tab, preserving its labels and access rules', () => {
  const source = app.replace('tabs Books,', 'tabs Books fresh,').replace('icon key when', 'icon key fresh when');
  const files = clean(source).files;
  const shell = files.get('_app.tsx')!;
  assert.match(shell, /freshTabs=\{\['Books', 'Desk'\]\}/);
  assert.match(shell, /Desk: \['librarian'\]/);
  assert.match(shell, /Desk: 'Staff'/);
  assert.match(shell, /Desk: 'key'/);
  assert.doesNotMatch(clean(app).files.get('_app.tsx')!, /freshTabs/);
  typecheck(new Map([['freshBooks', files]]));
  const visitor = source.replace('Books fresh,', 'Books fresh when user.id == none,').replace('  users', '  public Books\n  users');
  assert.match(found(visitor).join(), /Remove .*fresh/);
});
