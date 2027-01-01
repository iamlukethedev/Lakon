import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const items = `  list n in [1, 2] where n > 3
    text n
    empty "No matches" when enabled
  bars b in [1, 2]: "{b}", b
  empty "Nothing to plot" when not enabled
`;
const screen = `app "Results"
  home Home
screen Home
  state enabled: Bool = true
  toggle enabled "Show message"
` + items;

test('an empty message condition controls only the message for lists and bars', () => {
  const { files } = clean(screen);
  const home = files.get('Home.tsx')!;
  assert.match(home, /emptyMessage=\{enabled \? 'No matches' : undefined\}/);
  assert.match(home, /emptyMessage=\{!enabled \? 'Nothing to plot' : undefined\}/);
  typecheck(new Map([['conditionalEmpty', files]]));
});

test('an empty message has no row and needs a boolean condition', () => {
  assert.match(found(screen.replace('when enabled', 'when n > 2')).join(), /unknown-name/);
  assert.match(found(screen.replace('when enabled', 'when 1')).join(), /not-bool/);
  assert.match(found(screen + '  empty "Again" when enabled\n').join(), /duplicate-name/);
});
