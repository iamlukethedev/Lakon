import { t, table } from './runtime/index.ts';
export const people = table('people', { email: t.email(), role: t.choice('member') });
