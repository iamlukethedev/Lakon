import { route, t, table, type Flow, type Route, type Row, type Table } from './runtime/index.ts';

export const books = table('books', {
  owner: t.id(),
  title: t.text(),
  pages: t.number().whole().min(1),
  readPages: t.number().whole().min(0),
});

export type Book = Row<typeof books>;

export const tables: Table<any>[] = [books];
export const flows: Flow<any>[] = [];

export const routes: Route[] = [
  route('GET', '/reading', { allow: 'signedIn' }, (ctx) => {
    const owner = ctx.user.id;

    return ctx.list(books)
      .filter((book) => book.owner === owner && book.readPages < book.pages)
      .map(({ id, title, pages, readPages }) => ({ id, title, left: pages - readPages }))
      .sort((a, b) => {
        if (a.left !== b.left) return a.left - b.left;

        const first = a.title.toLowerCase();
        const second = b.title.toLowerCase();
        if (first === second) return 0;
        return first < second ? -1 : 1;
      });
  }),
];
