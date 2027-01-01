import { route, t, table, type Flow, type Route, type Table } from './runtime/index.ts';

export const books = table('books', {
  owner: t.id(),
  title: t.text(),
  pages: t.number().whole().min(1),
  readPages: t.number().whole().min(0),
});

export const tables: Table<any>[] = [books];

export const routes: Route[] = [
  route('GET', '/reading', { allow: 'signedIn' }, (ctx) =>
    ctx.list(books)
      .filter((book) => book.owner === ctx.user.id && book.readPages < book.pages)
      .map((book) => ({
        id: book.id,
        title: book.title,
        left: book.pages - book.readPages,
      }))
      .sort((a, b) => {
        const difference = a.left - b.left;
        if (difference !== 0) return difference;

        const aTitle = a.title.toLowerCase();
        const bTitle = b.title.toLowerCase();
        return aTitle < bTitle ? -1 : aTitle > bTitle ? 1 : 0;
      })),
];

export const flows: Flow<any>[] = [];
