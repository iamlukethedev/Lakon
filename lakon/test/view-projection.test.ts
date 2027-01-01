import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const books = `app "Library"
  home Shelf
type Book
  id: Id
  title: Text
table books: Book
api GET /books
  allow anyone
  return b in books: {id: b.id, title: b.title, detail: "More"}
view Cover(book: Book)
  text book.title
screen Shelf
  data rows = GET /books
  list item in rows
    use Cover(book: item)
`;

test('a view receiving an extended row gets only the declared fields', () => {
  const files = clean(books).files;
  const page = files.get('Shelf.tsx')!;
  assert.match(page, /book=\{\(\{ id: item.id, title: item.title \}\)\}/);
  typecheck(new Map([['viewRow', files]]));
  for (const invalid of ['label: b.title', 'title: 1', 'title: none']) {
    assert.match(found(books.replace('title: b.title', invalid)).join(), /wrong-arg-type/);
  }
});
