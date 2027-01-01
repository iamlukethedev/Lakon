import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const editor = `type Sample
  shade: warm | cool?
  size: Number?
api POST /preview
  allow anyone
  input samples: [Sample]
  return count(samples)
screen Editor
  state extra: Bool = false
  button "More" -> set extra = true
  form "Save" -> set extra = false
    field base: warm | cool "Base" = warm
    field other: warm | cool "Other" = cool when extra
    field size: Number? "Size" when extra
    button "Preview" -> POST /preview {samples: [{shade: base, size: 1}, {shade: other, size: size}]}
`;

test('a preview button sends an absent choice in a literal list when its form field is hidden', () => {
  const files = clean(editor).files;
  typecheck(new Map([['previewChoices', files]]));
  assert.match(files.get('Editor.tsx')!, /\? f.other : null/);
  assert.match(found(editor.replace('shade: warm | cool?', 'shade: warm | cool')).join(), /api-mismatch.*shade.*may be empty/);
  assert.match(found(editor.replace('size: Number?', 'size: Number')).join(), /api-mismatch.*size.*may be empty/);
  clean(editor.replace('shade: warm | cool?', 'shade: warm | cool').replace(' = cool when extra', ' = cool'));
});
