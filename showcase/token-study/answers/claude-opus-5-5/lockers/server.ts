import { route, t, table, type Flow, type Route, type Row, type Table } from './runtime/index.ts';

export const lockers = table('lockers', {
  label: t.text(),
  takenBy: t.id().optional(),
});

export type Locker = Row<typeof lockers>;

export const tables: Table<any>[] = [lockers];

export const routes: Route[] = [
  route('GET', '/lockers', { allow: 'signedIn' }, (ctx) =>
    ctx
      .list(lockers)
      .filter((locker) => locker.takenBy === null)
      .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
      .map((locker) => ({ id: locker.id, label: locker.label }))),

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
      if (locker.takenBy !== null) {
        return ctx.fail('Already taken');
      }
      ctx.set(lockers, locker, { takenBy: ctx.user.id! });
      return { id: locker.id };
    },
  ),
];

export const flows: Flow<any>[] = [];
