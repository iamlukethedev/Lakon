import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `app "Desk"
  home Home
  users people: Person
type Person
  id: Id
  email: Email
  role: admin | member
screen Home
  data prefs = GET /prefs
  state visible: Bool = prefs.visible
  toggle visible "Visible" -> POST /prefs {show: visible}
api GET /prefs
  allow signedIn
  return {visible: false}
api POST /prefs
  allow signedIn
  input show: Bool
  return show
`;

test('a switch sends the newly chosen value and updates only after saving', () => {
  const files = clean(source).files;
  const code = files.get('Home.tsx')!;
  assert.match(code, /run=\{async \((\w+)\) => \{[^]*body: \{ show: \1 \}[^]*setVisible\(\1\)/);
  typecheck(new Map([['toggle', files]]));
});

test('a switch request respects permissions, input types and the single write limit', () => {
  assert.match(found(source.replace('  home Home', '  home Desk\n  public Home').replace('screen Home', 'screen Desk\n  text "Desk"\nscreen Home').replace('allow signedIn', 'allow anyone')).join(), /no-role.*POST/);
  assert.match(found(source.replace('input show: Bool', 'input show: Number')).join(), /api-mismatch/);
  assert.match(found(source.replace('{show: visible}', '{show: visible} then back')).join(), /bad-action/);
});

test('switch writes recalculate indirect values before sending them', () => {
  const program = source.replace('  toggle', '  let hidden = not visible\n  let choice = not hidden\n  toggle')
    .replace('show: visible', 'show: choice');
  const files = clean(program).files;
  assert.match(files.get('Home.tsx')!, /run=\{async \((\w+)\) => \{[^]*const (\w+) = !\1;[^]*const (\w+) = !\2;[^]*body: \{ show: \3 \}/);
  typecheck(new Map([['indirect', files]]));
});
