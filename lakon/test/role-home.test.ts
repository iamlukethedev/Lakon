import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `app "Library"
  users people: Person
  home Books, agent: Desk, manager: Desk
type Person
  id: Id
  username: Text
  password: Password
  role: agent | reader | manager
screen Desk
  data queue = GET /queue
  text queue
screen Books
  data loans = GET /loans
  text loans
api GET /queue
  allow agent, manager
  return "Waiting"
api GET /loans
  allow reader
  return "Mine"
`;

test('roles can start on separate screens that only load their permitted data', () => {
  const files = clean(source).files;
  assert.match(files.get('_app.tsx')!, /roleHomes=.*agent.*Desk.*manager.*Desk/);
  typecheck(new Map([['roleHomes',files]]));
  assert.match(found(source.replace('allow agent, manager','allow manager')).join('\n'), /no-role.*agent/);
});

test('role homes must be private screens without required arguments for known, distinct roles', () => {
  for (const [input, message] of [
    ['agent: Unknown', /unknown-screen/],
    ['absent: Desk', /bad-app.*absent/],
    ['manager: Books', /bad-app.*manager/],
    ['agent: Desk\n  tabs Books', /bad-app/],
  ] as const) assert.match(found(source.replace('agent: Desk',input)).join('\n'),message,input);
  assert.match(found(source.replace('screen Desk','screen Desk(id: Id)')).join('\n'),/bad-app.*Desk/);
  assert.match(found(source.replace('type Person','  public Desk\ntype Person')).join('\n'),/bad-app.*Desk/);
  assert.match(found(source.replace('  users people: Person\n','')).join('\n'),/bad-app.*users/);
});

test('a private link can send a visitor to a public screen without arguments', () => {
  const app = source.replace('type Person','  public Shelf, Join else Shelf\ntype Person') + `screen Shelf
  button "Sign in" -> signIn
screen Join
  button "Back" -> go Shelf
`;
  const files = clean(app).files;
  assert.match(files.get('_app.tsx')!, /visitorHome=\{['"]Shelf['"]\}/);
  for (const bad of [app.replace('else Shelf','else Books'),app.replace('else Shelf','else Missing'),app.replace('screen Shelf','screen Shelf(id: Id)')]) {
    assert.match(found(bad).join('\n'), /bad-app.*public/);
  }
});

test('a role may start on a visible tab without changing the tab order', () => {
  const joined = source.replace('  home Books', '  tabs Books, Desk\n  home Books');
  const files = clean(joined).files;
  assert.match(files.get('_app.tsx')!, /tabs=.*Books.*Desk/);
  assert.match(files.get('_app.tsx')!, /roleHomes=.*agent.*Desk/);
  assert.match(found(joined.replace('agent: Desk', 'agent: Other')).join('\n'), /bad-app.*tab/);
  assert.match(found(joined.replace('agent: Desk', 'agent: Books')).join('\n'), /no-role.*agent/);
  typecheck(new Map([['roleTabs',files]]));
});

test('a private default tab after a public tab must be visible to every role that starts there', () => {
  const app = source.replace('  home Books', '  public News\n  tabs News, Books, Desk\n  home Books') + 'screen News\n  text "Open"\n';
  const files = clean(app).files;
  const entry = files.get('_app.tsx')!;
  assert.match(entry, /tabs=\{\['News', 'Books', 'Desk'\]\}\s+home=\{'Books'\}/);
  assert.match(entry, /roleHomes=.*agent.*Desk/);
  assert.match(found(app.replace(', agent: Desk', '')).join('\n'), /no-role.*Books.*hidden.*agent/);
  assert.match(found(app.replace('agent: Desk', 'agent: Books')).join('\n'), /no-role.*hidden.*agent/);
  typecheck(new Map([['defaultTab',files]]));
});

test('when every role has a starting tab the unused default can be a public screen', () => {
  const app = source.replace('  home Books', '  public Shelf\n  tabs Books, Desk\n  home Shelf, reader: Books') + 'screen Shelf\n  text "Open"\n';
  const entry = clean(app).files.get('_app.tsx')!;
  assert.match(entry, /roleHomes=.*reader.*Books.*agent.*Desk.*manager.*Desk/);
  assert.doesNotMatch(entry, /home=\{'Shelf'\}/);
  assert.match(found(app.replace(', reader: Books', '')).join(), /bad-app.*tab/);
  assert.match(found(app.replace('  public Shelf\n', '')).join(), /bad-app.*tab/);
  assert.match(found(app.replace('reader: Books', 'reader: Desk')).join(), /no-role/);
  assert.match(found(app.replace('text "Open"', 'text user.id')).join(), /no-role|no-users/);
});

test('a fallback may be omitted only when every role has a permitted home', () => {
  const complete = source.replace('home Books,', 'home reader: Books,');
  for (const tabs of ['', '  tabs Books, Desk\n']) {
    const app = complete.replace('  home', tabs + '  home');
    assert.deepEqual(clean(app).files, clean(app.replace('home reader:', 'home Books, reader:')).files);
    assert.match(found(app.replace('reader: Books, ', '')).join('\n'), /bad-app.*reader/);
    assert.match(found(app.replace('reader: Books', 'reader: Desk')).join('\n'), /no-role.*reader/);
    assert.match(found(app.replace('reader: Books', 'manager: Desk')).join('\n'), /bad-app.*manager/);
    const shared = app.replace('type Person', '  public Books\ntype Person');
    assert.match(found(shared).join(), /no-role.*Books.*allow anyone/);
    if (!tabs) assert.match(found(shared).join(), /bad-app.*Books/);
  }
});
