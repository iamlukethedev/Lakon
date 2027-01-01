// server/server.ts
import { route, t, table, type Flow, type Route, type Row, type Table } from './runtime/index.ts';

export const lockers = table('lockers', {
  label: t.text(),
  takenBy: t.id().optional(),
});

export type Locker = Row<typeof lockers>;

export const tables: Table<any>[] = [lockers];

export const routes: Route[] = [
  route('GET', '/lockers', { allow: 'signedIn' }, (ctx) =>
    ctx.list(lockers)
      .filter((locker) => locker.takenBy === null)
      .sort((a, b) => a.label.localeCompare(b.label))
      .map(({ id, label }) => ({ id, label }))
  ),

  route('POST', '/lockers/{id}/claim', { allow: 'signedIn', input: {} }, (ctx) => {
    const locker = ctx.load(lockers, ctx.params.id);
    ctx.require(locker.takenBy === null, 'Already taken');
    ctx.set(lockers, locker, { takenBy: ctx.user.id! });
    return { id: locker.id };
  }),
];

export const flows: Flow<any>[] = [];
