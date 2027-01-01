import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `app "Items"
  home Edit
screen Edit(id: Id?, other: Id?)
  data item = GET /items/{id} when id != none
  section "Change" when item != none and item.editable
    form "Save" -> POST /save
      field itemId: Id = id
      field title: Text "Title" required
api GET /items/{id}
  allow anyone
  return {editable: true, key: id}
api POST /save
  allow anyone
  input itemId: Id
  input title: Text
  return {}
`;

test('a loaded reply proves a required parameter in its load condition is present', () => {
  const result = clean(source);
  typecheck(new Map([['loadParam', result.files]]));
  assert.match(found(source.replace('Id = id', 'Id = other')).join('\n'), /other.*none/);
  assert.match(found(source.replace('item != none and item.editable', 'item == none')).join('\n'), /id.*none/);
  assert.match(found(source.replace('/{id} when id != none', '/fixed when id != none or other != none')).join('\n'), /id.*none/);
});

const optionalScreen = `app "Items"
  home Edit
type Entry
  editable: Bool
screen Edit(id: Id?, other: Id?)
  data item: Entry = GET /items/{id} when id != none
  text "Change" when id == none or item.editable
`;

test('the second half of an or can prove an optional screen parameter enabled the load', () => {
  const files = clean(optionalScreen).files;
  typecheck(new Map([['editOrCreate', files]]));
  for (const unsafe of [
    optionalScreen.replace('id == none', 'other == none'),
    optionalScreen.replace('when id != none', 'when id != none and other != none'),
    optionalScreen.replace('item: Entry', 'item: Entry?'),
    optionalScreen.replace('item: Entry', 'item: Entry?').replace('id == none or', 'id != none and'),
  ]) assert.match(found(unsafe).join(), /item.*none/);
});
