import { route, t, table, type Flow, type Route, type Row, type Table } from './runtime/index.ts';

export const books = table('books', {
  owner: t.id(),
  title: t.text(),
  pages: t.number().whole().min(1),
  readPages: t.number().whole().min(0),
});

export type Book = Row<typeof books>;

type ReadingItem = { id: string; title: string; left: number };

function toReadingItem(book: Book): ReadingItem {
  return { id: book.id, title: book.title, left: book.pages - book.readPages };
}

function compareReading(a: ReadingItem, b: ReadingItem): number {
  if (a.left !== b.left) return a.left - b.left;
  const titleA = a.title.toLowerCase();
  const titleB = b.title.toLowerCase();
  if (titleA < titleB) return -1;
  if (titleA > titleB) return 1;
  return 0;
}

export const tables: Table<any>[] = [books];

export const routes: Route[] = [
  route('GET', '/reading', { allow: 'signedIn' }, (ctx) => {
    const userId = ctx.user.id;
    return ctx
      .list(books)
      .filter((book) => book.owner === userId)
      .map(toReadingItem)
      .filter((item) => item.left > 0)
      .sort(compareReading);
  }),
];

export const flows: Flow<any>[] = [];
