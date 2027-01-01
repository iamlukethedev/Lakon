// `users people: Person`: people sign in with a code sent to their email.
import { addUserCommand, route, serve, t, table, type Config } from '../index.ts';

export const people = table('people', {
  name: t.text(),
  email: t.email(),
  role: t.choice('admin', 'driver'),
  phone: t.text().optional(),
});

export const routes = [
  // `load person: Person = user.id`
  route('GET', '/profile', { allow: 'signedIn' }, (ctx) => ctx.load(people, ctx.user.id)),

  route('GET', '/people', { allow: ['admin'] }, (ctx) => ctx.list(people)),

  route('POST', '/people', { allow: ['admin'], input: { name: t.text(), email: t.email(), role: t.choice('admin', 'driver') } }, (ctx) => {
    const { name, email, role } = ctx.inputs;
    return ctx.add(people, { name, email, role });
  }),

  route('DELETE', '/people/{id}', { allow: ['admin'] }, (ctx) => ctx.remove(people, ctx.load(people, ctx.params.id))),
];

export const config: Config = {
  db: process.env.DB ?? 'people.db',
  tables: [people],
  routes,
  users: { table: people, email: 'email', role: 'role' },
};

if (process.argv[1] === import.meta.filename) {
  // First person:  LAKON_SECRET=... node example/signin.ts --add-user you@example.com admin --field name=You
  // Then:          LAKON_SECRET=... node example/signin.ts --dev   (the sign-in code is printed here)
  if (!addUserCommand(config)) {
    await serve({ ...config, ...(process.argv.includes('--dev') ? { auth: { dev: true as const } } : {}) });
  }
}
