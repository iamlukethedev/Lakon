import { route, t, table, type Flow, type Route, type Table } from './runtime/index.ts';

export const lockers = table('lockers', {
  label: t.text(),
  takenBy: t.id().optional(),
});

export const tables: Table<any>[] = [lockers];

export const routes: Route[] = [
  route('GET', '/lockers', { allow: 'signedIn' }, (ctx) =>
    ctx.list(lockers)
      .filter((locker) => locker.takenBy === null)
      .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
      .map(({ id, label }) => ({ id, label })),
  ),

  route(
    'POST',
    '/lockers/{id}/claim',
    {
      allow: 'signedIn',
      input: {},
      before: (ctx) => {
        ctx.load(lockers, ctx.params.id);
      },
    },
    (ctx) => {
      const locker = ctx.load(lockers, ctx.params.id);
      ctx.require(locker.takenBy === null, 'Already taken');
      ctx.set(lockers, locker, { takenBy: ctx.user.id! });
      return { id: locker.id };
    },
  ),
];

export const flows: Flow<any>[] = [];
