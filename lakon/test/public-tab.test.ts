import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const app = `app "Club"
  tabs News, Desk
  users people: Person
  public News
type Person
  id: Id
  email: Email
  role: member
screen News
  text "Public notices"
  button "Sign in" -> signIn
screen Desk
  text "Members"
`;

test('a public page can also be a signed-in tab without giving it private access', () => {
  const files = clean(app).files;
  assert.match(files.get('_app.tsx')!, /open=\{\[['"]News/);
  assert.match(files.get('News.tsx')!, /SignedOutOnly/);
  typecheck(new Map([['publicTab', files]]));
  for (const view of ['text user.email', 'button "Go" -> go Desk', 'button "Leave" -> signOut']) {
    assert.match(found(app.replace('text "Public notices"',view)).join('\n'), /no-users|no-role/);
  }
  assert.match(found(app.replace('text "Public notices"', 'data notices = GET /private\n  text notices') + 'api GET /private\n  allow signedIn\n  return "private"\n').join('\n'), /no-role/);
});

test('a public fallback is never the starting screen when all roles have private homes', () => {
  const roles = app.replace('tabs News, Desk', 'home News, member: Desk');
  assert.match(clean(roles).files.get('_app.tsx')!, /roleHomes=.*member.*Desk/);
  assert.match(found(roles.replace('role: member', 'role: member | guest')).join('\n'), /keep it private/);
  assert.match(found(roles.replace('member: Desk', 'member: News')).join('\n'), /keep it private/);
  assert.match(found(roles.replace('text "Public notices"', 'text user.email')).join('\n'), /no-users/);
});

test('naming the first tab again as the default leaves the same access checks in place', () => {
  const explicit = app.replace('  tabs News, Desk', '  tabs News, Desk\n  home News');
  assert.equal(clean(explicit).files.get('_app.tsx'), clean(app).files.get('_app.tsx'));
  assert.match(found(explicit.replace('text "Public notices"', 'text user.email')).join('\n'), /no-users/);
});

test('an explicit public default with private homes for every role welcomes visitors', () => {
  const source = app.replace('tabs News, Desk', 'home News, member: Desk');
  const files = clean(source).files;
  assert.match(files.get('_app.tsx')!, /visitorStart=\{'News'\}/);
  assert.doesNotMatch(clean(app).files.get('_app.tsx')!, /visitorStart/);
  assert.doesNotMatch(clean(source.replace('public News', 'public News signIn')).files.get('_app.tsx')!, /visitorStart/);
  typecheck(new Map([['visitorStart', files]]));
});

test('a sign-in button works inside a nested public view and stays hidden after login', () => {
  const nested = app.replace('  button "Sign in" -> signIn', '  use Header()') + `view Header()
  use Access()
view Access()
  button "Sign in" -> signIn
`;
  const files = clean(nested).files;
  const access = [...files.values()].find(source => source.includes('navigation.popToTop()'))!;
  assert.match(access, /<SignedOutOnly>/);
  assert.match(access, /useNavigation</);
  typecheck(new Map([['publicAccess', files]]));
  const privateOnly = nested.replace('  use Header()', '  text "Welcome"').replace('  text "Members"', '  use Header()');
  assert.match(found(privateOnly).join(), /no-users/);
  for (const invalid of ['text user.email', 'button "Desk" -> go Desk', 'button "Exit" -> signOut']) {
    assert.match(found(nested.replace('button "Sign in" -> signIn', invalid)).join(), /no-users|no-role/);
  }
});

test('a guest home tab stays visitor-only when every role has its own signed-in home', () => {
  const source = app.replace('tabs News, Desk', 'tabs News, Desk, Archive\n  home News, member: Desk')
    .replace('public News', 'public News guest') + 'screen Archive\n  text "Archive"\n';
  const explicit = clean(source.replace('tabs News,', 'tabs News when user.id == none,')).files.get('_app.tsx')!;
  assert.match(explicit, /visitorTabs=\{\['News'\]\}/);
  assert.match(explicit, /tabs=\{\['Desk', 'Archive'\]\}/);
  assert.equal(clean(source).files.get('_app.tsx'), explicit);
  for (const invalid of [
    source.replace('role: member', 'role: member | staff'),
    source.replace('member: Desk', 'member: News'),
    source.replace('tabs News,', 'tabs News when user.id != none,'),
    source.replace('tabs News,', 'tabs News when user.role == member,'),
    source.replace('text "Public notices"', 'text user.email'),
    source.replace('Desk, Archive', 'Desk'),
  ]) assert.ok(found(invalid).length, invalid);
});

test('a role can start on a shared tab without turning it into a private screen', () => {
  const shared = app.replace('role: member', 'role: member | editor')
    .replace('tabs News, Desk', 'tabs Desk, News\n  home Desk, member: News');
  const files = clean(shared).files;
  const entry = files.get('_app.tsx')!;
  assert.match(entry, /roleHomes=.*member.*News/);
  assert.match(entry, /open=\{\['News'\]\}/);
  assert.doesNotMatch(entry, /visitorStart/);
  const explicit = shared.replace('home Desk, member: News', 'home News, member: News, editor: Desk');
  assert.match(clean(explicit).files.get('_app.tsx')!, /visitorStart=\{'News'\}/);
  assert.doesNotMatch(clean(explicit.replace('home News, member:', 'home member:')).files.get('_app.tsx')!, /visitorStart/);
  for (const invalid of [
    shared.replace('tabs Desk, News', 'tabs Desk, News when user.role == editor'),
    shared.replace('tabs Desk, News', 'tabs Desk, News when user.id == none'),
    shared.replace('public News', 'public News guest'),
    shared.replace('screen News', 'screen News(id: Id)'),
    shared.replace('text "Public notices"', 'text user.email'),
    shared.replace('text "Public notices"', 'button "Go" -> go Desk'),
    shared.replace('text "Public notices"', 'data notes = GET /private\n  text notes') + 'api GET /private\n  allow signedIn\n  return "Secrets"\n',
  ]) assert.match(found(invalid).join(), /bad-app|no-role|no-users/);
  typecheck(new Map([['sharedHome', files]]));
});
