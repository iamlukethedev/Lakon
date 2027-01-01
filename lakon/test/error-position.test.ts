import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';

test('errors above is an app setting and field errors remain the default', () => {
  const base = 'app "Books"\n  home Books\nscreen Books\n  text "Books"\n';
  const above = base.replace('  home', '  errors above\n  home');
  assert.match(clean(above).files.get('_app.tsx')!, /errorsAbove/);
  assert.doesNotMatch(clean(base).files.get('_app.tsx')!, /errorsAbove/);
  assert.match(found(above.replace('above', 'sideways')).join('\n'), /errors above/);
  assert.match(found(above.replace('above', 'above\n  errors above')).join('\n'), /already/);
});

test('errors above asks for the failing cell message when a form contains rows', () => {
  const source = `app "Books"
  errors above
  home Books
screen Books
  form "Save" -> POST /books
    rows books "Book" min 1 max 5
      field title: Text "Title" required else "Title missing"
type Book
  title: Text
api POST /books
  allow anyone
  input books: [Book] max 5
  return true
`;
  assert.match(clean(source).files.get('Books.tsx')!, /rowRules\(.*1, 5, true\)/);
});
