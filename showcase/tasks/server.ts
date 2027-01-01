import { route, t, table, type Route } from './runtime/index.ts';
import { sortBy } from './pure.ts';

export const tasks = table('tasks', { title: t.text(), done: t.bool() });

export const routes: Route[] = [
  route('GET', '/tasks', { allow: 'signedIn' }, ctx =>
    sortBy(ctx.list(tasks), [task => Number(task.done), task => task.title])),
  route('POST', '/tasks', { allow: 'signedIn', input: { title: t.text().max(100) } }, ctx =>
    ctx.add(tasks, { title: ctx.inputs.title, done: false })),
];
