import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found, serving } from './behaviour-support.ts';
import { typecheck } from './support.ts';

test('an early reply excludes missing values only on paths that continue', async () => {
  const program = `api POST /total
  allow anyone
  input small: Number?
  input large: Number?
  return 0 when small == none or large == none
  require small >= 0 and large >= 0 else "Use positive amounts"
  return small + large
`;
  const { files } = clean(program);
  assert.match(found(program.replace(' or ', ' and ')).join(), /maybe-none/);
  assert.match(found(program.replace('small == none', 'small != none')).join(), /maybe-none/);
  await serving('early', program, async call => {
    for (const [body, expected] of [[{}, 0], [{ small: 1 }, 0], [{ small: 1, large: 6 }, 7]] as const) {
      const result = await call('POST', '/total', body);
      assert.equal(result.body, expected);
    }
  });
  typecheck(new Map([['early', files]]));
});

test('an empty list in the first reply gets its item type from the populated reply', () => {
  const program = `app "Shelf"
  home Home
screen Home
  data shelf = GET /shelf
  list book in shelf.books
    text book.title
api GET /shelf
  allow anyone
  input closed: Bool?
  return {books: []} when closed == true
  return {books: [{title: "June"}]}
`;
  const different = program.replace('  return {books: [{title:', '  return {books: [42]} when closed == false\n  return {books: [{title:');
  assert.match(found(different).join(), /type-mismatch/);
  const mixed = program.replace('books: []', 'books: [], counts: [1]').replace('books: [{title:', 'counts: [], books: [{title:');
  typecheck(new Map([['shelf', clean(program).files], ['mixed', clean(mixed).files]]));
});

test('a missing first reply field keeps later optional values in text and form defaults', async () => {
  const program = `app "Stock"
  home Home
screen Home
  data stock = GET /stock
  text "Count {stock.amount}"
  form "Save" -> POST /save
    field selected: Id? = stock.selected
    field note: Text "Note"
api GET /stock
  allow anyone
  input closed: Bool?
  input amount: Number?
  input selected: Id?
  return {amount: none, selected: none} when closed == true
  return {amount: amount, selected: selected}
api POST /save
  allow anyone
  input selected: Id?
  input note: Text
  return {note: note, selected: selected}
`;
  const { files } = clean(program);
  const home = files.get('Home.tsx')!;
  assert.match(home, /stock\.amount/);
  assert.match(home, /selected: stock\.selected/);
  await serving('stock', program, async call => {
    const query = '/stock?amount=0&selected=oak';
    assert.deepEqual((await call('GET', query)).body, { amount: 0, selected: 'oak' });
    assert.deepEqual((await call('GET', query + '&closed=true')).body, { amount: null, selected: null });
  });
  typecheck(new Map([['stock', files]]));
});

test('reply fields keep their optionality in either order and reject incompatible later values', () => {
  const program = `app "Stock"
  home Home
screen Home
  data stock = GET /stock
  text "Positive" when stock.item.amount + 1 > 0
api GET /stock
  allow anyone
  input amount: Number?
  input closed: Bool?
  return {item: {amount: 3}} when closed == true
  return {item: {amount: amount}}
`;
  const reverse = program.replace('amount: amount', 'amount: 3').replace('amount: 3', 'amount: amount');
  for (const source of [program, reverse]) {
    assert.match(found(source).join(), /maybe-none/);
    const guarded = source.replace('stock.item.amount + 1', '(stock.item.amount ?? 0) + 1');
    clean(guarded);
    assert.match(found(guarded.replace('amount: 3', 'amount: "three"')).join(), /type-mismatch/);
  }
});

test('an explicitly typed empty reply keeps its row type even without another reply', async () => {
  const program = `app "Shelf"
  home Home
type Book
  title: Text
screen Home
  data books = GET /books
  list book in books sort book.title
    text book.title
api GET /books
  allow anyone
  return [] as [Book]
`;
  const {files} = clean(program);
  assert.doesNotMatch(files.get('Home.tsx')!, /useQuery<null>/);
  assert.match(found(program.replace('text book.title', 'text book.author')).join(), /unknown-field/);
  assert.match(found(program.replace('[Book]', '[Unknown]')).join(), /unknown-type/);
  assert.match(found(program.replace('[] as', '[1] as')).join(), /type-mismatch/);
  await serving('emptyBooks', program, async call => {
    assert.deepEqual((await call('GET', '/books')).body, []);
  });
  typecheck(new Map([['emptyBooks', files]]));
});
