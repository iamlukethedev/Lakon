// server/server.ts
import { route, t, table, type Flow, type Route, type Row, type Table } from './runtime/index.ts';

export const books = table('books', {
  owner: t.id(),
  title: t.text(),
  pages: t.number().whole().min(1),
  readPages: t.number().whole().min(0),
});

export type Book = Row<typeof books>;

export const tables: Table<any>[] = [books];

export const routes: Route[] = [
  route('GET', '/reading', { allow: 'signedIn' }, (ctx) =>
    ctx
      .list(books)
      .filter((book) => book.owner === ctx.user.id && book.readPages < book.pages)
      .map((book) => ({
        id: book.id,
        title: book.title,
        left: book.pages - book.readPages,
      }))
      .sort(
        (a, b) =>
          a.left - b.left ||
          a.title.toLowerCase().localeCompare(b.title.toLowerCase()),
      ),
  ),
];

export const flows: Flow<any>[] = [];
