import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

test('a nested selection follows visible rows, preserving the outer item and its conditions', () => {
  const source = `app "A"
  home Main
screen Main
  state selected: [Text] = []
  list group in [{label: "Red", size: 3}, {label: "Blue", size: 0}]
    section group.label when group.size > 0
      list n in range(1, group.size) where "{group.label}/{n}" not in selected
        tick selected "{group.label}/{n}" "Seat {n}"
`;
  const result = clean(source);
  const shown = result.files.get('Main.tsx')!.split('<Ticked')[1]!.split('onChange')[0]!;
  assert.match(shown, /\.flatMap\(/);
  assert.match(shown, /\.size > 0/);
  assert.match(shown, /\.label/);
  assert.doesNotMatch(shown, /\.includes\(/);
  typecheck(new Map([['nested', result.files]]));
  assert.match(found('app "A"\n  home Main\nscreen Main\n  state chosen: [Number] = []\n  tick chosen 1 "Seat"\n').join('\n'), /list/);
});

test('a nested guard depending on loaded data keeps the parent variable in scope', () => {
  const result = clean(`app "A"
  home Main
screen Main
  state active: Bool = true
  data ready = GET /ready when active
  state picked: [Number] = []
  list n in [1, 2]
    list j in range(1, n) when n > 1 and ready == true
      tick picked j "Number {j}"
api GET /ready
  allow anyone
  return true
`);
  const shown = result.files.get('Main.tsx')!.split('<Ticked')[1]!.split('onChange')[0]!;
  assert.doesNotMatch(shown.split('.flatMap')[0]!, /> 1/);
  assert.match(shown, /ready !== undefined/);
  typecheck(new Map([['waiting', result.files]]));
});
