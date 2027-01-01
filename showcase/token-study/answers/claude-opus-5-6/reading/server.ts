// server/server.ts
import { route, t, table, type Flow, type Route, type Row, type Table } from './runtime/index.ts';

export const books = table('books', {
  owner: t.id(),
  title: t.text(),
  pages: t.number().whole().min(1),
  readPages: t.number().whole().min(0),
});

export type Book = Row<typeof books>;

interface ReadingItem {
  id: string;
  title: string;
  left: number;
}

function toReadingItem(book: Book): ReadingItem {
  return { id: book.id, title: book.title, left: book.pages - book.readPages };
}

function byLeftThenTitle(a: ReadingItem, b: ReadingItem): number {
  if (a.left !== b.left) return a.left - b.left;
  const titleA = a.title.toLowerCase();
  const titleB = b.title.toLowerCase();
  if (titleA === titleB) return 0;
  return titleA < titleB ? -1 : 1;
}

export const tables: Table<any>[] = [books];

export const routes: Route[] = [
  route('GET', '/reading', { allow: 'signedIn' }, (ctx) =>
    ctx.list(books)
      .filter((book) => book.owner === ctx.user.id && book.readPages < book.pages)
      .map(toReadingItem)
      .sort(byLeftThenTitle)),
];

export const flows: Flow<any>[] = [];
