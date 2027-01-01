import { route, t, table, type Route } from './runtime/index.ts';

export const books = table('books', {
  owner: t.id(),
  title: t.text(),
  pages: t.number().whole().min(1),
  readPages: t.number().whole().min(0),
});

export const tables = [books];

export const routes: Route[] = [
  route('GET', '/reading', { allow: 'signedIn' }, (ctx) => {
    const me = ctx.user.id;
    return ctx
      .list(books)
      .filter((b) => b.owner === me && b.readPages < b.pages)
      .map((b) => ({ id: b.id, title: b.title, left: b.pages - b.readPages }))
      .sort((a, b) => {
        if (a.left !== b.left) return a.left - b.left;
        const x = a.title.toLowerCase();
        const y = b.title.toLowerCase();
        return x < y ? -1 : x > y ? 1 : 0;
      });
  }),
];

export const flows = [];
