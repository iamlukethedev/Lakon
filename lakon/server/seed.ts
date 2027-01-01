// `--seed rows.json`: made-up rows for a database on a developer's own machine.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Db } from './db.ts';
import type { Table } from './data.ts';
import { describe, toJson } from './errors.ts';
import { foldEmail, parseInputs, type Schema } from './schema.ts';
import { indexUsers, type Users } from './signin.ts';
import { dropRow } from './photos.ts';

type Config = { db: string; tables?: readonly Table<any>[]; users?: Users; busyMs?: number; clock?: () => number };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Kept in a database that has been served to others, which is what tells it from one to try things in. */
export function markLive(path: string): void {
  const db = new Db(path, []);
  try {
    db.tx(() => db.run('INSERT OR IGNORE INTO lk_live (id) VALUES (1)'));
  } finally {
    db.close();
  }
}

const RELATIVE = /^today(?:([+-]\d{1,5})d)?(?: ([01]\d|2[0-3]):([0-5]\d)(Z)?)?$/;

/** `today`, `today-3d` and `today+2d 07:30`, by this machine's clock, so that made-up rows do not go stale. */
function dated(schema: Schema<unknown>, value: unknown, now: number): unknown {
  const { kind, rules } = schema;
  if (kind === 'list' && Array.isArray(value)) return value.map((item) => dated(rules.item!, item, now));
  if (kind === 'object' && isRecord(value)) {
    const shape = rules.shape!;
    return Object.fromEntries(Object.entries(value).map(([key, field]) =>
      [key, Object.hasOwn(shape, key) ? dated(shape[key]!, field, now) : field]));
  }
  if (kind === 'dateTime' && value === 'now') return new Date(now).toISOString();
  const found = (kind === 'date' || kind === 'dateTime') && typeof value === 'string' ? RELATIVE.exec(value) : null;
  if (!found) return value;
  const [, days, hour, minute, utc] = found;
  const at = new Date(now);
  // A time ending in Z measures both the day and the hour in UTC.
  if (utc && kind === 'dateTime') {
    at.setUTCDate(at.getUTCDate() + Number(days ?? 0));
    at.setUTCHours(Number(hour), Number(minute), 0, 0);
    return at.toISOString();
  }
  at.setDate(at.getDate() + Number(days ?? 0));
  if (hour !== undefined) at.setHours(Number(hour), Number(minute), 0, 0);
  if (kind === 'dateTime') return at.toISOString();
  const pad = (n: number) => String(n).padStart(2, '0');
  return hour === undefined ? `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}` : value;
}

/**
 * Writes `{"table": [ {...} ]}` into the database: every row checked against its type, all or nothing. A row
 * may give its own `id`, for others to point at; a row with an `id` already there, or a person with an email
 * already there, is replaced. Returns how many rows each table took.
 */
export function seed(config: Config, rows: unknown): Map<string, number> {
  const tables = new Map((config.tables ?? []).map((table) => [table.name, table]));
  if (!isRecord(rows)) throw new Error('A seed file is {"table": [ {...} ]}');
  const start = (config.clock ?? Date.now)();
  const now = new Date(start).toISOString();
  const problems: string[] = [];
  const ready: { table: string; id?: string; values: Record<string, unknown> }[] = [];
  for (const [name, list] of Object.entries(rows)) {
    const table = tables.get(name);
    if (!table) {
      problems.push(`${name}: there is no such table. There are ${[...tables.keys()].join(', ')}`);
      continue;
    }
    if (!Array.isArray(list)) {
      problems.push(`${name}: a list of rows`);
      continue;
    }
    if (config.users?.username && config.users.table.name === name && list.length) {
      problems.push(`${name}: omit username accounts. Pipe each password to lakon add-user <username> <role> instead.`);
      continue;
    }
    list.forEach((row, index) => {
      const at = `${name}[${index}]`;
      if (!isRecord(row)) return void problems.push(`${at}: a row is {...}`);
      const { id, ...fields } = row;
      if (id !== undefined && (typeof id !== 'string' || !id || id.length > 200)) problems.push(`${at} id: text of 1 to 200 characters`);
      const source = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, Object.hasOwn(table.shape, key) ? dated(table.shape[key]!, value, start) : value]));
      const { values, problems: wrong } = parseInputs(table.limits ?? table.shape, source, now, false);
      const password = config.users?.table.name === name ? config.users.password : undefined;
      for (const [key, message] of wrong) problems.push(`${at} ${key}: ${key === password ? 'a password cannot be seeded: people make their own when they sign in' : message}`);
      ready.push({ table: name, id: id as string | undefined, values });
    });
  }
  if (problems.length) {
    throw new Error(`Nothing was written:\n  ${problems.slice(0, 20).join('\n  ')}${problems.length > 20 ? `\n  and ${problems.length - 20} more` : ''}`);
  }

  const db = new Db(config.db, [...tables.keys()], config.busyMs);
  try {
    const users = config.users;
    if (users) indexUsers(db, users);
    const written = new Map<string, number>();
    db.tx(() => {
      for (const { table, id, values } of ready) {
        const person = users?.table.name === table;
        const there = person
          ? db.get<{ id: string }>(`SELECT id FROM "t_${table}" WHERE lk_fold(json_extract(data, '$.${users!.email}')) = ?`, values[users!.email] as string)?.id
          : undefined;
        if (there && id && there !== id) throw new Error(`Nothing was written: ${String(values[users!.email])} is already in ${table} as ${there}`);
        const key = id ?? there ?? randomUUID();
        // A row that is replaced takes its pictures with it.
        db.secure();
        dropRow(db, table, key);
        // A password was confirmed for the address it goes with.
        if (person) {
          const was = db.get<{ email: string }>(`SELECT lk_fold(json_extract(data, '$.${users!.email}')) AS email FROM "t_${table}" WHERE id = ?`, key);
          if (was && was.email !== foldEmail(String(values[users!.email]))) {
            db.run('DELETE FROM lk_passwords WHERE user = ?', key);
            db.run('DELETE FROM lk_sessions WHERE user = ?', key);
            db.run('DELETE FROM lk_challenges WHERE user = ?', key);
          }
        }
        db.run(`INSERT INTO "t_${table}" (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`, key, toJson(values));
        written.set(table, (written.get(table) ?? 0) + 1);
      }
    });
    return written;
  } finally {
    db.close();
  }
}

const served = (path: string): boolean => {
  const db = new Db(path, []);
  try {
    return db.get('SELECT 1 FROM lk_live') !== undefined;
  } finally {
    db.close();
  }
};

/** Handles `--seed <file> [--anyway]`. True if the arguments asked for it; a failure sets the exit code. */
export function seedCommand(config: Config, argv: string[] = process.argv.slice(2)): boolean {
  const at = argv.indexOf('--seed');
  if (at < 0) return false;
  try {
    const file = argv[at + 1];
    if (!file || file.startsWith('--')) throw new Error('Use --seed <file.json>');
    if (!argv.includes('--anyway') && (process.env.NODE_ENV === 'production' || served(config.db))) {
      throw new Error(`${config.db} has served people (or NODE_ENV is production), so nothing was written. Add --anyway to seed it all the same`);
    }
    let rows: unknown;
    try {
      rows = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      throw new Error(`${file}: ${describe(error)}`);
    }
    const written = seed(config, rows);
    console.log(`Seeded ${[...written].map(([table, count]) => `${count} in ${table}`).join(', ') || 'nothing'}`);
  } catch (error) {
    console.error(describe(error));
    process.exitCode = 1;
  }
  return true;
}
