// The only place that loads SQLite.
import { chmodSync, closeSync, openSync, statSync } from 'node:fs';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { foldEmail } from './schema.ts';

/** Loads `node:sqlite` with its own experimental warning silenced; every other warning is left alone. */
function loadSqlite(): typeof import('node:sqlite') {
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (String(warning instanceof Error ? warning.message : warning).startsWith('SQLite is an experimental')) return;
    (emit as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return process.getBuiltinModule('node:sqlite');
  } finally {
    process.emitWarning = emit;
  }
}

export const sqlite = loadSqlite();

const SYSTEM = `
CREATE TABLE IF NOT EXISTS lk_runs (
  id TEXT PRIMARY KEY, flow TEXT NOT NULL, args TEXT NOT NULL, signature TEXT NOT NULL,
  status TEXT NOT NULL, due INTEGER NOT NULL, owner TEXT, lease INTEGER NOT NULL DEFAULT 0,
  error TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS lk_runs_due ON lk_runs (status, due);
CREATE INDEX IF NOT EXISTS lk_runs_old ON lk_runs (status, updated);
CREATE TABLE IF NOT EXISTS lk_steps (
  run TEXT NOT NULL, step TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, due INTEGER, position INTEGER NOT NULL DEFAULT 0, result TEXT, error TEXT,
  started INTEGER NOT NULL, finished INTEGER, PRIMARY KEY (run, step));
CREATE TABLE IF NOT EXISTS lk_items (
  run TEXT NOT NULL, step TEXT NOT NULL, position INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY (run, step, position));
CREATE TABLE IF NOT EXISTS lk_asks (
  id TEXT PRIMARY KEY, run TEXT NOT NULL, step TEXT NOT NULL, role TEXT NOT NULL, question TEXT NOT NULL,
  answer TEXT, answeredBy TEXT, created INTEGER NOT NULL, answered INTEGER, UNIQUE (run, step));
CREATE TABLE IF NOT EXISTS lk_outbox (
  key TEXT PRIMARY KEY, recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS lk_outbox_old ON lk_outbox (created);
CREATE TABLE IF NOT EXISTS lk_every (flow TEXT PRIMARY KEY, next INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lk_challenges (
  hash TEXT PRIMARY KEY, email TEXT NOT NULL, user TEXT, code TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS lk_challenges_old ON lk_challenges (expires);
CREATE TABLE IF NOT EXISTS lk_sessions (
  hash TEXT PRIMARY KEY, family TEXT NOT NULL, user TEXT NOT NULL, expires INTEGER NOT NULL, renewed INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS lk_sessions_family ON lk_sessions (family);
CREATE INDEX IF NOT EXISTS lk_sessions_user ON lk_sessions (user);
CREATE TABLE IF NOT EXISTS lk_known (
  email TEXT NOT NULL, address TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (email, address));
CREATE TABLE IF NOT EXISTS lk_passwords (user TEXT PRIMARY KEY, id TEXT NOT NULL, hash TEXT NOT NULL, confirmed TEXT);
CREATE TABLE IF NOT EXISTS lk_challenge_passwords (challenge TEXT PRIMARY KEY, password TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lk_limits (key TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS lk_limits_key ON lk_limits (key, at);
CREATE INDEX IF NOT EXISTS lk_limits_at ON lk_limits (at);
CREATE TABLE IF NOT EXISTS lk_live (id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS lk_photos (
  id TEXT PRIMARY KEY, tbl TEXT NOT NULL, field TEXT NOT NULL, row TEXT NOT NULL, uploader TEXT NOT NULL,
  size INTEGER NOT NULL, created INTEGER NOT NULL, bytes BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS lk_photos_row ON lk_photos (tbl, row);
CREATE INDEX IF NOT EXISTS lk_photos_uploader ON lk_photos (uploader, size);
CREATE TABLE IF NOT EXISTS lk_uploads (user TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS lk_uploads_user ON lk_uploads (user, at);
CREATE TABLE IF NOT EXISTS lk_visitor (id INTEGER PRIMARY KEY CHECK (id = 1), salt TEXT NOT NULL, since INTEGER NOT NULL);
`;

export const isBusy = (error: unknown): boolean => {
  const code = (error as { errcode?: number } | null)?.errcode;
  return code !== undefined && ((code & 0xff) === 5 || (code & 0xff) === 6);
};

/**
 * A database holds addresses, emails and whatever an app keeps: its owner's alone. Made so before SQLite
 * opens it, and closed to others if it was open to them. Windows has no such bits to set.
 */
function ownerOnly(file: string, make = false): void {
  if (file === '' || file.startsWith(':') || process.platform === 'win32') return;
  try {
    if (make) closeSync(openSync(file, 'wx', 0o600));
  } catch (error) {
    // It is there already; anything else wrong with the path, SQLite says better.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return;
  }
  try {
    if (statSync(file).mode & 0o077) chmodSync(file, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`${file} can be read by others on this computer, and could not be closed to them: run chmod 600 on it`);
  }
}

/** Bumped when the layout of the `lk_` tables changes. */
const LAYOUT = 1;

export type TxOptions = {
  /** Reads a snapshot without taking the write lock. */
  read?: boolean;
  /** How long to wait for another writer. */
  busyMs?: number;
};

export class Db {
  private raw: DatabaseSync;
  private statements = new Map<string, StatementSync>();
  private open: 'read' | 'write' | null = null;
  private busyMs: number;

  constructor(path: string, tables: string[], busyMs = 5000) {
    this.busyMs = busyMs;
    ownerOnly(path, true);
    this.raw = new sqlite.DatabaseSync(path);
    this.raw.exec('PRAGMA busy_timeout = 5000');
    // The index on users' emails calls this, so it must be there before anything touches that table.
    this.raw.function('lk_fold', { deterministic: true }, (value) => (typeof value === 'string' ? foldEmail(value) : value));
    // Switching to WAL can report busy without waiting when two processes start together.
    for (let attempt = 0; ; attempt++) {
      try {
        this.raw.exec('PRAGMA journal_mode = WAL');
        break;
      } catch (error) {
        if (!isBusy(error) || attempt > 200) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    this.raw.exec('PRAGMA synchronous = FULL');
    this.tx(() => {
      const layout = this.get<{ user_version: number }>('PRAGMA user_version')!.user_version;
      const used = this.get("SELECT 1 FROM sqlite_master WHERE name = 'lk_runs'");
      if (used && layout !== LAYOUT) throw new Error(`${path} was made by another version of the Lakon runtime`);
      this.raw.exec(`PRAGMA user_version = ${LAYOUT}`);
      this.raw.exec(SYSTEM);
      for (const name of tables) this.raw.exec(`CREATE TABLE IF NOT EXISTS "t_${name}" (id TEXT PRIMARY KEY, data TEXT NOT NULL)`);
    });
    // SQLite gives these the mode of the database; ones left by an earlier run keep theirs.
    ownerOnly(`${path}-wal`);
    ownerOnly(`${path}-shm`);
  }

  private statement(sql: string): StatementSync {
    let found = this.statements.get(sql);
    if (!found) this.statements.set(sql, (found = this.raw.prepare(sql)));
    return found;
  }

  run(sql: string, ...args: (string | number | Uint8Array | null)[]): number {
    return Number(this.statement(sql).run(...args).changes);
  }

  get<T>(sql: string, ...args: (string | number | null)[]): T | undefined {
    return this.statement(sql).get(...args) as T | undefined;
  }

  all<T>(sql: string, ...args: (string | number | null)[]): T[] {
    return this.statement(sql).all(...args) as T[];
  }

  /** One row at a time, for scans that should not hold a whole table. */
  each<T>(sql: string): IterableIterator<T> {
    return this.statement(sql).iterate() as IterableIterator<T>;
  }

  /** Writes belong to a write transaction; this also catches code still running after its transaction ended. */
  mustBeWritable(): void {
    if (this.open === 'read') throw new Error('GET handlers cannot change data');
    if (!this.open) throw new Error('Data can only be changed inside a request or a flow step');
  }

  /** Accounts created or already considered for an address notice in this transaction. */
  readonly touchedAccounts = new Set<string>();
  /** The rows this transaction has removed, as they were, by `table/id`. */
  readonly removed = new Map<string, unknown>();
  /** What is still to be done before this transaction commits. */
  private closing: (() => void)[] = [];

  beforeCommit(work: () => void): void {
    this.closing.push(work);
  }

  private committed: (() => void)[] = [];

  /** Runs `work` soon after this transaction, and only if it commits. It must not throw. */
  afterCommit(work: () => void): void {
    this.committed.push(work);
  }

  /** The pictures this transaction is to delete. */
  readonly dropped = new Set<string>();
  /** Deleted bytes are still in the write-ahead log. */
  private shredding = false;

  /** Who asked for what this transaction does: `''` if nobody known, unset in a flow. */
  asker: string | undefined;
  /** This transaction has written the bytes of a picture, so its log holds them even if it is undone. */
  private wrote = false;

  holds(): void {
    this.wrote = true;
  }

  /** Overwrite what is deleted from now on. */
  secure(): void {
    this.raw.exec('PRAGMA secure_delete = ON');
  }

  /** Bytes deleted in this transaction are to be gone from the files too. */
  shred(): void {
    this.shredding = true;
  }

  /** Empties the log once nobody is reading it: at once if it can, else after a later transaction. */
  private empty(): void {
    try {
      if (this.checkpoint(50)) this.shredding = false;
    } catch (error) {
      // Already committed: what is left is to try again.
      if (!isBusy(error)) throw error;
    }
  }

  /** Runs `work` in one transaction. `work` must be synchronous. */
  tx<T>(work: () => T, options: TxOptions = {}): T {
    if (this.open) throw new Error('Transactions do not nest');
    const wait = options.busyMs ?? this.busyMs;
    this.raw.exec(`PRAGMA busy_timeout = ${Math.round(wait)}`);
    try {
      this.raw.exec(options.read ? 'BEGIN' : 'BEGIN IMMEDIATE');
      this.open = options.read ? 'read' : 'write';
      const result = work();
      if (typeof (result as { then?: unknown } | null | undefined)?.then === 'function') {
        (result as unknown as Promise<unknown>).then(undefined, () => {});
        throw new Error('Handlers and database steps must be synchronous');
      }
      for (const last of this.closing) last();
      this.raw.exec('COMMIT');
      // Queued: nothing of it runs inside this call.
      this.committed.forEach(queueMicrotask);
      if (this.shredding) {
        this.open = null;
        this.empty();
      }
      return result;
    } catch (error) {
      try {
        this.raw.exec('ROLLBACK');
      } catch {
        // Never began, or SQLite already rolled back.
      }
      if (this.wrote) {
        this.open = null;
        this.shred();
        try {
          this.empty();
        } catch {
          // What went wrong first is what is said; the log is emptied after a later transaction.
        }
      }
      throw error;
    } finally {
      this.open = null;
      this.wrote = false;
      this.asker = undefined;
      this.removed.clear();
      this.touchedAccounts.clear();
      this.dropped.clear();
      this.closing = [];
      this.committed = [];
      this.raw.exec(`PRAGMA busy_timeout = ${Math.round(this.busyMs)}`);
    }
  }

  /** Copies the write-ahead log into the database and empties it; false if someone was still reading it. */
  checkpoint(busyMs: number): boolean {
    this.raw.exec(`PRAGMA busy_timeout = ${Math.round(busyMs)}`);
    try {
      return !this.get<{ busy: number }>('PRAGMA wal_checkpoint(TRUNCATE)')!.busy;
    } finally {
      this.raw.exec(`PRAGMA busy_timeout = ${Math.round(this.busyMs)}`);
    }
  }

  close(): void {
    this.statements.clear();
    this.raw.close();
  }
}
