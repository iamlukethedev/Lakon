import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean } from './behaviour-support.ts';
import { typecheck } from './support.ts';

test('a form can ask for only the first field error', () => {
  const source = `app "Event"
  home Main
screen Main
  form "Save" first -> POST /event
    field title: Text "Title" required
    field seats: Number "Seats" min 1
api POST /event
  allow anyone
  input title: Text
  input seats: Number
  return true
`;
  const files = clean(source).files;
  assert.match(files.get('Main.tsx')!, /firstOnly/);
  assert.doesNotMatch(clean(source.replace('"Save" first', '"Save"')).files.get('Main.tsx')!, /firstOnly/);
  typecheck(new Map([['oneError', files]]));
});
