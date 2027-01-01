import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `app "Club"
  home Home
  users people: Person
  public Welcome
type Person
  id: Id
  email: Email
  role: member | manager
screen Welcome
  text "Welcome"
screen Home
  data detail = GET /detail
  text detail.name
  button "Leave" quiet -> signOut Welcome
api GET /detail
  allow signedIn
  require user.role == manager else 403 "Managers only."
  return {name: "Office"}
`;

test('a refused load keeps the unconditional sign-out action and its destination', () => {
  const files = clean(source).files;
  assert.match(files.get('Home.tsx')!, /errorAction=\{[^]*label="Leave"[^]*signOut\('Welcome'\)/);
  typecheck(new Map([['refusal', files]]));
  for (const line of ['  column when user.role == manager\n    button "Leave"', '  button "{detail.name}"']) {
    assert.doesNotMatch(clean(source.replace('  button "Leave"', line)).files.get('Home.tsx')!, /errorAction=/);
  }
});

test('a plain row keeps the same exit on a refused load', () => {
  const code = clean(source.replace('  button "Leave"', '  row spread\n    button "Leave"')).files.get('Home.tsx')!;
  assert.match(code, /errorAction=/);
});

test('the exit on a refusal never styles itself from the loaded page', () => {
  const program = source.replace('  button "Leave" quiet', '  button "Reload" -> refresh when detail.name != ""\n  button "Leave"');
  const files = clean(program).files;
  const exit = files.get('Home.tsx')!.split('errorAction={')[1]!.split('/>')[0]!;
  assert.doesNotMatch(exit, /detail/);
  typecheck(new Map([['exitOnly', files]]));
});

test('an unconditional exit in a shared view survives a refusal without exposing its siblings', () => {
  const shared = source.replace('screen Home', `view Session()
  text "Private information"
  row
    button "Leave" icon logout -> signOut Welcome
view Footer()
  use Session()
screen Home`).replace('  button "Leave" quiet -> signOut Welcome', '  use Footer()');
  const files = clean(shared).files;
  const exit = files.get('Home.tsx')!.split('errorAction={')[1]?.split('/>')[0];
  assert.ok(exit);
  assert.match(exit, /label="Leave"[^]*signOut\('Welcome'\)/);
  assert.doesNotMatch(exit, /Footer|Session|Private information/);
  for (const guarded of [
    shared.replace('  use Footer()', '  use Footer() when detail.name != ""'),
    shared.replace('  row\n', '  row when false\n'),
  ]) assert.doesNotMatch(clean(guarded).files.get('Home.tsx')!, /errorAction=/);
  typecheck(new Map([['sharedExit', files]]));
});

test('a standalone refusal can go back even when a direct link left no history', () => {
  const app = source.replace('public Welcome', 'public Welcome, Denied else Denied') + `
screen Denied standalone
  let useRefusalExit = "Access denied."
  text useRefusalExit
  button "Back" -> back
`;
  const { files } = clean(app);
  assert.match(files.get('Denied.tsx')!, /useRefusalExit\(\)/);
  typecheck(new Map([['refusalBack', files]]));
});

test('a shared refusal can reopen a public tab without an existing tab navigator', () => {
  const app = source.replace('  home Home', '  tabs Home, Welcome').replace('public Welcome', 'public Welcome, Denied else Denied') + `
screen Denied standalone
  text "Access denied."
  button "Return" -> go Welcome
`;
  const { files } = clean(app);
  assert.match(files.get('Denied.tsx')!, /exit\$\('Welcome'\)/);
  typecheck(new Map([['refusalTab', files]]));
});
