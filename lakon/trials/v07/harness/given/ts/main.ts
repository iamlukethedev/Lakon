// Starts the server. Given; do not write.
import type { Config } from './runtime/index.ts';
import { people } from './people.ts';
import { flows, routes, tables } from './server.ts';

export const config: Config = {
  db: 'app.db',
  tables: [people, ...tables],
  routes,
  flows,
  users: { table: people, email: 'email', role: 'role' },
};
