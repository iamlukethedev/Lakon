// Tables: JSON rows with a uuid id.
import { randomUUID } from 'node:crypto';
import type { Db } from './db.ts';
import { HttpError, describe, toJson } from './errors.ts';
import type { Password } from './password.ts';
import { ALL_BYTES, dropPhoto, dropRow, GonePhoto, keepPhoto, PERSON_BYTES, PHOTO_ID, StoredPhoto, Upload, type Caps } from './photos.ts';
import { Schema, assertFits, fill, foldEmail, holdsPassword, holdsPhoto, localDay, normalize, parseInputs, t, type Env, type Shape, type Values } from './schema.ts';
import type { Args, Flow } from './flows.ts';

export type Table<R extends { id: string } = { id: string }> = {
  readonly name: string;
  readonly shape: Shape;
  /** The shape with the type's `min`, `max` and `whole`, for rows written from outside: see `--seed`. */
  readonly limits?: Shape;
  readonly row?: R;
};

type Stored<S extends Shape> = { id: string } & Values<S>;
export type Row<T> = T extends Table<infer R> ? R : never;

type Nullable<R> = { [K in keyof R]-?: null extends R[K] ? K : never }[keyof R];
// fill supplies null for omitted nullable fields, including those inside lists.
// Keep the complete stored type for reads and leave non-records such as photos intact.
type WriteValue<T> = T extends (infer Item)[] ? WriteValue<Item>[]
  : T extends Record<string, unknown> ? WriteFields<T>
  : T;
type WriteFields<R> = {
  [K in keyof R as K extends Nullable<R> ? never : K]: WriteValue<R[K]>;
} & {
  [K in Nullable<R>]?: WriteValue<R[K]>;
};
export type NewRow<R> = WriteFields<Omit<R, 'id'>>;

export function table<S extends Shape>(name: string, shape: S, limits?: Shape): Table<Stored<S>> {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) throw new Error(`Bad table name: ${name}`);
  if (Object.hasOwn(shape, 'id')) throw new Error(`Table ${name}: id is added for you`);
  for (const [key, field] of Object.entries(shape)) {
    if (holdsPassword(field)) throw new Error(`Table ${name}: ${key} is a password, which no row holds`);
    if (field.kind !== 'photo' && holdsPhoto(field)) throw new Error(`Table ${name}: ${key} holds a picture inside a list or an object, which cannot be stored`);
  }
  return { name, shape, limits };
}

export type Ref = string | { id: string };

/** What handlers and flow steps can do with data. Every call is part of the surrounding transaction. */
export type Data = {
  /** ISO date-time, the same for the whole request or step. */
  now: string;
  /** The server's local day. */
  today: string;
  list<R extends { id: string }>(table: Table<R>): R[];
  get<R extends { id: string }>(table: Table<R>, id: string): R | null;
  /** `get`, or 404. */
  load<R extends { id: string }>(table: Table<R>, id: string): R;
  /**
   * `password`, for who signs in: kept apart from the row, which never holds it. A `starting` one was set by
   * someone else, and has to be replaced.
   */
  add<R extends { id: string }>(table: Table<R>, fields: NewRow<R>, password?: Password, starting?: boolean): R;
  /** Writes `patch` to the stored row and to `item`. */
  set<R extends { id: string }>(table: Table<R>, item: R, patch: Partial<NewRow<R>>): R;
  remove(table: Table<any>, item: Ref): void;
  run<F extends Flow<any>>(flow: F, args: Args<F>): void;
};

const envAt = (now: string): Env => ({ values: {}, now, today: localDay(now) });

/** A stored row holds a picture's id: read back, it is that row's picture and no other text. */
function revive(table: Table<any>, raw: Record<string, unknown>, id: string): Record<string, unknown> {
  let out = raw;
  for (const [key, field] of Object.entries(table.shape)) {
    const value = field.kind === 'photo' && Object.hasOwn(raw, key) ? raw[key] : undefined;
    if (typeof value === 'string' && PHOTO_ID.test(value)) out = { ...out, [key]: new StoredPhoto(value, table.name, key, id) };
  }
  return out;
}

/** The only unique index besides ids is the one on a users table's email. */
function unique<T>(write: () => T, username = false): T {
  try {
    return write();
  } catch (error) {
    if ((error as { errcode?: number }).errcode === 2067) throw new HttpError(409, username ? 'That username is already in use' : 'That email is already in use');
    throw error;
  }
}

export class Store {
  db: Db;
  private tables: Map<string, Table<any>>;

  private log: (line: string) => void;
  /** Rows already said to be unreadable. */
  private told = new Set<string>();

  constructor(db: Db, tables: Map<string, Table<any>>, log: (line: string) => void = (line) => console.error(line)) {
    this.db = db;
    this.tables = tables;
    this.log = log;
  }

  /** The users table and its email field. */
  people?: { table: string; email: string; passwords: boolean; username?: boolean };

  private signsIn(table: Table<any>): Store['people'] {
    return this.people?.table === table.name ? this.people : undefined;
  }

  /**
   * Ends a person's sessions, the one that is asking too, their codes on the way and the confirmation of their
   * password. A starting password stays one.
   */
  addressChanged(user: string): void {
    this.db.run('DELETE FROM lk_sessions WHERE user = ?', user);
    this.db.run('DELETE FROM lk_challenges WHERE user = ?', user);
    this.db.run(`UPDATE lk_passwords SET confirmed = NULL WHERE user = ? AND confirmed IS NOT 'starting'`, user);
  }

  /** Told the old address of a person whose address changed, once that has committed. */
  moved?: (from: string) => void;

  /** The most pictures may take. */
  caps: Caps = { person: PERSON_BYTES, all: ALL_BYTES };

  /** Whether `table.field` holds pictures, and if so whether they are public. */
  pictureField(table: string, field: string): boolean | undefined {
    const shape = this.tables.get(table)?.shape;
    const found = shape && Object.hasOwn(shape, field) ? shape[field] : undefined;
    return found?.kind === 'photo' ? found.rules.public === true : undefined;
  }

  private sql(table: Table<any>): string {
    if (this.tables.get(table.name) !== table) throw new Error(`Table ${table.name} is not registered in "tables"`);
    return `"t_${table.name}"`;
  }

  /** `null` for a row that something else wrote and the types cannot read: it is left out, and said once. */
  private read<R extends { id: string }>(table: Table<R>, id: string, json: string, env: Env): R | null {
    try {
      const raw = JSON.parse(json) as unknown;
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new TypeError('not an object');
      const row = fill(new Schema('object', { shape: table.shape }), revive(table, raw as Record<string, unknown>, id), env) as Record<string, unknown>;
      for (const [key, field] of Object.entries(table.shape)) assertFits(field, row[key], key);
      return { id, ...row } as R;
    } catch (error) {
      const line = `A row of ${table.name} ${id} is left out: ${describe(error)}`;
      if (this.told.size < 100 && !this.told.has(line)) this.told.add(line), this.log(line);
      return null;
    }
  }

  private raw(table: Table<any>, id: string): string | undefined {
    return this.db.get<{ data: string }>(`SELECT data FROM ${this.sql(table)} WHERE id = ?`, id)?.data;
  }

  get<R extends { id: string }>(table: Table<R>, id: string, now: string): R | null {
    const data = typeof id === 'string' ? this.raw(table, id) : undefined;
    return data === undefined ? null : this.read(table, id, data, envAt(now));
  }

  /** One per request or step: the same row read twice is the same object. */
  data(now: string, run: Data['run']): Data {
    const env = envAt(now);
    const seen = new Map<string, { id: string }>();
    /** A table read once until something is written to it: a list inside a list reads it over and over. */
    const lists = new Map<Table<any>, { id: string }[]>();
    const keep = <R extends { id: string }>(table: Table<R>, id: string, json: string): R | null => {
      const key = `${table.name}/${id}`;
      let row = seen.get(key) as R | undefined;
      if (!row) {
        const read = this.read(table, id, json, env);
        if (read) seen.set(key, (row = read));
      }
      return row ?? null;
    };
    const wrote = () => {
      const WRITES = Symbol.for('lakon.writes');
      const counted = globalThis as { [WRITES]?: number };
      counted[WRITES] = (counted[WRITES] ?? 0) + 1;
    };
    const get = <R extends { id: string }>(table: Table<R>, id: string): R | null => {
      const json = typeof id === 'string' ? this.raw(table, id) : undefined;
      return json === undefined ? null : keep(table, id, json);
    };
    /** What gets stored for one field: the default where it applies, then checked. */
    const stored = (table: Table<any>, key: string, value: unknown): unknown => {
      const field = table.shape[key]!;
      const filled = normalize(field, fill(field, value, env) ?? null);
      try {
        assertFits(field, filled, `${table.name}.${key}`);
      } catch (error) {
        // Arithmetic on a date can leave the years that can be written: that is the caller's number at fault.
        if ((field.kind === 'date' || field.kind === 'dateTime') && typeof filled === 'string') throw new HttpError(400, 'That date is out of range');
        // As do sums past what a number can hold.
        if (typeof filled === 'number' && !Number.isFinite(filled)) throw new HttpError(400, 'That number is too large');
        throw error;
      }
      return filled;
    };
    /** What is written for a picture field: the id of the row's own copy, or nothing. */
    const picture = (table: Table<any>, key: string, row: string, value: unknown, current: unknown): string | null => {
      let id: string | null = null;
      if (value instanceof GonePhoto) throw new Error(`${table.name}.${key}: this picture went with the item that was removed, so there is none to keep. Copy it before removing the item`);
      if (value instanceof StoredPhoto && value.id === current) return value.id;
      if (value instanceof StoredPhoto || value instanceof Upload) {
        const open = this.pictureField(table.name, key);
        id = keepPhoto(this.db, value, { table: table.name, field: key, row }, Date.parse(now), this.caps, (from) => !open || this.pictureField(from.table, from.field) === true);
      }
      if (typeof current === 'string') dropPhoto(this.db, current);
      return id;
    };
    return {
      now,
      today: env.today,
      run,
      get,
      list: <R extends { id: string }>(table: Table<R>): R[] => {
        let rows = lists.get(table) as R[] | undefined;
        if (!rows) {
          const read = this.db.all<{ id: string; data: string }>(`SELECT id, data FROM ${this.sql(table)} ORDER BY rowid`);
          lists.set(table, (rows = read.flatMap((row) => keep(table, row.id, row.data) ?? [])));
        }
        return rows;
      },
      load: (table, id) => {
        const found = get(table, id);
        if (!found) throw new HttpError(404, 'Not found');
        return found;
      },
      add: (table, fields, password, starting) => {
        this.db.mustBeWritable();
        const source = fields as Record<string, unknown>;
        const row: Record<string, unknown> = {};
        for (const key of Object.keys(table.shape)) row[key] = stored(table, key, source[key]);
        const account = this.signsIn(table);
        if (account?.username) {
          const username = row[account.email];
          const { values, problems } = parseInputs({ username: t.text().max(100) }, { username }, now, false);
          if (problems.size || values.username !== username || /[\u0000-\u001f\u007f]/.test(String(username))) {
            throw new HttpError(400, 'Use a username of 1 to 100 characters without surrounding spaces or control characters');
          }
          if (!password) throw new HttpError(400, 'Supply a password for this username');
        }
        const secret = password && account;
        if (password && !secret?.passwords) throw new Error(`${table.name} keeps no passwords`);
        if (secret && password.is(String(row[secret.email]))) {
          throw new HttpError(400, 'Invalid input', Object.fromEntries([[password.at, secret.username ? 'Use something other than your username' : 'Use something other than your email']]));
        }
        const id = randomUUID();
        for (const [key, field] of Object.entries(table.shape)) if (field.kind === 'photo') row[key] = picture(table, key, id, row[key], null);
        const json = toJson(row);
        unique(() => this.db.run(`INSERT INTO ${this.sql(table)} (id, data) VALUES (?, ?)`, id, json), account?.username);
        if (this.moved && this.signsIn(table)) this.db.touchedAccounts.add(id);
        // Confirmed by nobody yet: see `Accounts.verify`.
        if (password) this.db.run('INSERT INTO lk_passwords (user, id, hash, confirmed) VALUES (?, ?, ?, ?)', id, randomUUID(), password.stored, secret?.username ? 'username' : starting ? 'starting' : null);
        lists.delete(table);
        wrote();
        return keep(table, id, json)!;
      },
      set: (table, item, patch) => {
        this.db.mustBeWritable();
        const data = this.raw(table, item.id);
        if (data === undefined) throw new HttpError(404, 'Not found');
        const changes: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
          if (!Object.hasOwn(table.shape, key)) throw new TypeError(`${table.name} has no field ${key}`);
          changes[key] = stored(table, key, value ?? null);
        }
        // Merge into the stored JSON, so fields this version does not know survive.
        const before = JSON.parse(data) as Record<string, unknown>;
        const written = { ...changes };
        for (const [key, value] of Object.entries(changes)) {
          if (table.shape[key]!.kind !== 'photo') continue;
          const kept = picture(table, key, item.id, value, before[key]);
          written[key] = kept;
          changes[key] = kept === null ? null : new StoredPhoto(kept, table.name, key, item.id);
        }
        const login = this.signsIn(table);
        if (login?.username && Object.hasOwn(changes, login.email) && changes[login.email] !== before[login.email]) {
          throw new HttpError(400, 'Keep the original username. Change the display name instead.');
        }
        const merged = { ...before, ...written };
        unique(() => this.db.run(`UPDATE ${this.sql(table)} SET data = ? WHERE id = ?`, toJson(merged), item.id));
        // Whoever had the old address, or gave themselves this one, must not stay signed in as this person.
        const mail = this.signsIn(table)?.email;
        if (mail && Object.hasOwn(changes, mail) && foldEmail(String(before[mail])) !== foldEmail(String(changes[mail]))) {
          this.addressChanged(item.id);
          // Only the address before the first edit belonged to the account. Check the
          // final stored row before commit, while a later transaction cannot change it.
          const id = item.id;
          const notify = this.moved;
          if (notify && !this.db.touchedAccounts.has(id)) {
            this.db.touchedAccounts.add(id);
            const from = String(before[mail]);
            this.db.beforeCommit(() => {
              const final = this.raw(table, id);
              if (final !== undefined && foldEmail(String(JSON.parse(final)[mail])) !== foldEmail(from)) {
                this.db.afterCommit(() => notify(from));
              }
            });
          }
        }
        Object.assign(item, changes);
        wrote();
        const known = seen.get(`${table.name}/${item.id}`);
        if (known) Object.assign(known, changes);
        return item;
      },
      remove: (table, item) => {
        this.db.mustBeWritable();
        const id = typeof item === 'string' ? item : item.id;
        const was = get(table, id);
        if (was) this.db.removed.set(`${table.name}/${id}`, { ...was });
        this.db.run(`DELETE FROM ${this.sql(table)} WHERE id = ?`, id);
        dropRow(this.db, table.name, id);
        if (this.signsIn(table)) this.db.run('DELETE FROM lk_passwords WHERE user = ?', id);
        lists.delete(table);
        seen.delete(`${table.name}/${id}`);
        wrote();
      },
    };
  }

  /** Refuses rows the current types cannot read, naming the first of them. */
  checkRows(): void {
    const env = envAt(new Date().toISOString());
    const problems: string[] = [];
    let more = 0;
    const report = (problem: string) => {
      if (problems.length < 10) problems.push(problem);
      else more++;
    };
    this.db.tx(
      () => {
        for (const table of this.tables.values()) {
          for (const { id, data } of this.db.each<{ id: string; data: string }>(`SELECT id, data FROM ${this.sql(table)}`)) {
            let raw: Record<string, unknown>;
            try {
              raw = JSON.parse(data) as Record<string, unknown>;
            } catch {
              report(`${table.name} ${id}: not JSON`);
              continue;
            }
            if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
              report(`${table.name} ${id}: not an object`);
              continue;
            }
            for (const [key, field] of Object.entries(table.shape)) {
              try {
                const read = revive(table, raw, id);
                assertFits(field, fill(field, Object.hasOwn(read, key) ? read[key] : undefined, env), key);
              } catch (error) {
                report(`${table.name} ${id} ${key}: ${raw[key] === undefined ? 'missing' : describe(error)}`);
              }
            }
          }
        }
      },
      { read: true },
    );
    if (problems.length) {
      throw new Error(`Stored rows do not match their types:\n  ${problems.join('\n  ')}${more ? `\n  and ${more} more` : ''}`);
    }
  }
}
