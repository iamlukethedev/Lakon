import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `type Item
  id: Id
  title: Text
screen Main
  state slot: Id
  state result: Id? = none
  data options: [Item] = GET /options
  pick slot "Time" from x in options: x.title -> set result = none
  button "Run" -> set result = slot
  text "Ready" when result != none
`;

test('changing a picker can clear a previous result without making a request', () => {
  const required = clean(source);
  const optional = clean(source.replace('slot: Id', 'slot: Id? = none'));
  for (const app of [required, optional]) {
    const made = app.files.get('Main.tsx')!;
    assert.match(made, /onChange=\{[^\n]*setResult\(null\)/);
  }
  typecheck(new Map([['required_pick', required.files], ['optional_pick', optional.files]]));
});

test('picker changes only clear a separate optional state', () => {
  for (const action of ['POST /slots', 'set result = slot', 'set result = none then go Main', 'set slot = none']) {
    const program = source.replace('slot: Id', 'slot: Id? = none').replace('set result = none', action);
    assert.match(found(program).join(), /bad-action.*set result = none/);
  }
});
