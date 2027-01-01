// Sign-in by emailed code, for a `users` table. All state is in the database, so any number of processes agree.
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Db } from './db.ts';
import { Store, type Table } from './data.ts';
import { HttpError, describe } from './errors.ts';
import { Busy, type Password } from './password.ts';
import { foldEmail, parseInputs, t, type Shape } from './schema.ts';
import type { Config } from './index.ts';

export type Users = {
  table: Table<any>;
  /** With username sign-in the indexed account key is an identifier, never a verified mail destination. */
  username?: boolean;
  /** Preserve spaces at sign-in. True also requires the stored case. Only 'distinct' separates case variants for registration and limits. */
  exactUsername?: boolean | 'spaces' | 'distinct';
  /** Optional account-wide wait after five consecutive wrong passwords. */
  lock?: { minutes: number; message: string };
  email: string;
  role: string;
  /** A `name` field of text, when there is one. */
  name?: string;
  /** The `Password` field, which turns sign-in by password on. It is no part of the table's shape. */
  password?: string;
};

/** What a person is told of themselves. Nothing else of their row leaves with sign-in. */
export function who(users: Users, id: string, row: Record<string, unknown>) {
  return { id, role: String(row[users.role]), ...(users.username ? { username: String(row[users.email]) } : { email: String(row[users.email]) }), ...(users.name ? { name: (row[users.name] as string | null) ?? null } : {}) };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const CODE_LIFE = 10 * MINUTE;
const CODE_TRIES = 5;
/** Wrong guesses in a day, at one account or at all of them, after which each code gets a single try. */
const WRONG_CAP = 20;
const APP_WRONG_CAP = 200;
const DAY = 24 * HOUR;
export const TOKEN_LIFE = 30 * 24 * HOUR;
/** How long a network someone signed in from is spared the per-email limit. */
const KNOWN_LIFE = 90 * 24 * HOUR;
/** [how many, within how long]. Requests over a limit are not counted, so hammering does not extend it. */
const LIMITS = {
  sendPerAddress: [20, 10 * MINUTE],
  sendPerPair: [4, HOUR],
  sendPerEmail: [12, HOUR],
  /** More codes for an email, for networks that have asked for none today. */
  reservePerEmail: [4, HOUR],
  /** The two above while the whole app is past its cap of wrong guesses. */
  sendPerEmailGuessed: [3, HOUR],
  reservePerEmailGuessed: [2, HOUR],
  tryPerAddress: [30, 10 * MINUTE],
  // Sign-ins by password from a network, right ones too: each costs a hash and may open a session.
  signInPerAddress: [100, 10 * MINUTE],
  signInPerAddressDay: [1000, DAY],
  // Wrong passwords, counted apart from codes. A right one is taken off again.
  passwordPerAddress: [20, 10 * MINUTE],
  passwordPerAddressDay: [200, DAY],
  passwordPerPair: [5, 15 * MINUTE],
  passwordPerEmail: [10, HOUR],
  passwordPerEmailDay: [30, DAY],
  /** Instead of the two above, on a network its owner has signed in from, which strangers cannot fill. */
  passwordPerKnown: [5, HOUR],
  /** More guesses at an email, for networks that have tried none today, once strangers have filled its limits. */
  passwordReservePerEmail: [3, HOUR],
  passwordReservePerEmailDay: [10, DAY],
  /** Notices of a changed address to one address, however many rows have left it. */
  movedPerEmail: [3, DAY],
} as const;
/** In `lk_passwords.confirmed`: set for them by someone signed in, so it signs nobody in until it is replaced. */
const STARTING = 'starting';
/** Wrong passwords in a day, at all accounts, past which the log says so. Nothing is switched off. */
const APP_PASSWORD_ALARM = 500;

export type Session = {
  id: string;
  role: string;
  family: string;
  hash: string;
  state: number;
  /** Past half its life and not replaced by a token that has been used. */
  renewable: boolean;
  /** The token that replaces this one: the same every time, so it can be offered until it arrives. */
  next: string;
};
/**
 * `lk_sessions.renewed`. A replaced token stops offering once its replacement is used; rows from before
 * this was tracked are `REPLACED`.
 */
const [CURRENT, REPLACED, OFFERED, UNUSED] = [0, 1, 2, 3];
export type SignedIn = { token: string; user: ReturnType<typeof who> };

export function checkUsers(users: Users, tables: Map<string, Table<any>>): void {
  const { table, email, role } = users;
  if (tables.get(table.name) !== table) throw new Error(`users: table ${table.name} is not registered in "tables"`);
  const field = (name: string) => (Object.hasOwn(table.shape, name) && /^[A-Za-z_]\w*$/.test(name) ? table.shape[name] : undefined);
  const mail = field(email);
  if (users.exactUsername && (!users.username || mail?.kind !== 'text')) throw new Error('Use exactUsername only with a text username and password');
  const lock = users.lock;
  if (lock && (!users.username || !Number.isInteger(lock.minutes) || lock.minutes < 5 || lock.minutes > 60 || typeof lock.message !== 'string' || !lock.message.trim())) {
    throw new Error('Use username sign-in and lock: { minutes: 10, message: "Wait ten minutes." }');
  }
  if (users.username) {
    if (!users.password || (mail?.kind !== 'text' && mail?.kind !== 'email') || mail.rules.optional) throw new Error('Use username: Text or username: Email and password: Password for username sign-in');
  } else if (mail?.kind !== 'email' || mail.rules.optional) throw new Error(`users: ${table.name} needs ${email}: Email`);
  const part = field(role);
  if (!part || !['choice', 'text'].includes(part.kind) || part.rules.optional) throw new Error(`users: ${table.name} needs ${role}: a | b`);
  if (users.name !== undefined && field(users.name)?.kind !== 'text') throw new Error(`users: ${table.name} needs ${users.name}: Text`);
  // It goes into a path of the stored rows, see `dropLegacy`.
  if (users.password !== undefined && !/^[A-Za-z_]\w*$/.test(users.password)) throw new Error(`users: ${users.password} cannot name the password`);
}

/**
 * The address a password was confirmed for. Not keyed by the secret: a new secret, as at each start in dev mode,
 * would leave every password to be deleted by the next code.
 */
const confirmedFor = (email: string) => createHash('sha256').update(foldEmail(email)).digest('hex');

const accountKey = (users: Users, value: string) => users.exactUsername === 'distinct' ? value : foldEmail(value);
const emailOf = (users: Users) => {
  const field = `json_extract(data, '$.${users.email}')`;
  return users.exactUsername === 'distinct' ? field : `lk_fold(${field})`;
};

/** One email, one person: enforced by the database, for every process and every way of writing. */
export function indexUsers(db: Db, users: Users): void {
  const name = users.table.name;
  db.tx(() => {
    // Never reuse sessions or account data under a different identity rule.
    const distinct = users.exactUsername === 'distinct';
    const prefix = distinct ? 'lk_username_distinct.' : users.username ? 'lk_username_' : 'lk_email_';
    const index = `${prefix}${name}.${users.email}`;
    // Older servers refuse the other mode's index. Use the username prefix
    // for the real index and an empty email index to stop either downgrade.
    const marker = 'lk_email_block_distinct';
    const existing = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND (name GLOB 'lk_username_*' OR name GLOB 'lk_email_*')");
    if (existing.some(old => distinct ? old.name !== index && old.name !== marker : !old.name.startsWith(prefix)) ||
        (distinct && !existing.length && db.get(`SELECT 1 FROM "t_${name}" LIMIT 1`))) {
      throw new Error('This database uses a different sign-in mode. Keep its original users declaration or start with a new DB.');
    }
    const twice = db.all<{ ids: string }>(
      `SELECT group_concat(id, ' and ') AS ids FROM "t_${name}" GROUP BY ${emailOf(users)} HAVING count(*) > 1 LIMIT 5`);
    if (twice.length) {
      throw new Error(`Several rows have the same ${users.username ? 'username' : 'email'} in table ${name}: ${twice.map((row) => row.ids).join('; ')}`);
    }
    // Named after table and field, so a change of either replaces the index. Field and table names have no dots.
    for (const old of db.all<{ name: string; sql: string }>(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name GLOB ?", prefix + '*')) {
      if (old.name !== index || !old.sql.includes(emailOf(users))) db.run(`DROP INDEX "${old.name}"`);
    }
    db.run(`CREATE UNIQUE INDEX IF NOT EXISTS "${index}" ON "t_${name}" (${emailOf(users)})`);
    if (distinct) db.run(`CREATE INDEX IF NOT EXISTS "${marker}" ON lk_passwords (user) WHERE 0`);
    // Addresses were once stored as they are.
    db.run('DELETE FROM lk_known WHERE length(address) != 64');
  });
}

export type AccountOptions = { db: Db; store: Store; users: Users; secret: string; clock: () => number; log: (line: string) => void };

export class Accounts {
  private o: AccountOptions;

  constructor(options: AccountOptions) {
    this.o = options;
  }

  /** Password sign-ins still being worked on, for each network. */
  private pending = new Map<string, number>();

  /** Whether one more notice of a changed address may go to `email`; counts it. Call in a transaction. */
  mayTellOfMove(email: string): boolean {
    return this.allow([`moved ${this.hash('email', foldEmail(email))}`, LIMITS.movedPerEmail]);
  }

  private hash(...parts: string[]): string {
    return createHmac('sha256', this.o.secret).update(parts.join('\n')).digest('hex');
  }

  private person(email: string): { id: string; email: string } | undefined {
    const { db, users } = this.o;
    const row = db.get<{ id: string; data: string }>(
      `SELECT id, data FROM "t_${users.table.name}" WHERE ${emailOf(users)} = ?`, accountKey(users, email));
    return row && { id: row.id, email: String((JSON.parse(row.data) as Record<string, unknown>)[users.email]) };
  }

  private count(key: string, window: number): number {
    return this.o.db.get<{ n: number }>('SELECT count(*) AS n FROM lk_limits WHERE key = ? AND at > ?', key, this.o.clock() - window)!.n;
  }

  /** Counts one request against every limit, or none if one of them is full. */
  private allow(...limits: [string, readonly [number, number]][]): boolean {
    return this.allowAt(this.o.clock(), ...limits);
  }

  /** `allow`, with the time the requests are written down as, for one that may be taken off again. */
  private allowAt(now: number, ...limits: [string, readonly [number, number]][]): boolean {
    const { db } = this.o;
    db.run('DELETE FROM lk_limits WHERE at <= ?', now - DAY);
    for (const [key, [most, window]] of limits) {
      if (this.count(key, window) >= most) return false;
    }
    for (const [key] of limits) db.run('INSERT INTO lk_limits (key, at) VALUES (?, ?)', key, now);
    return true;
  }

  /**
   * Starts a sign-in and says what code to send; call in a transaction. `to` is null when there is no such
   * account: the caller does the same work either way. The challenge looks the same and the same is written
   * whether or not the account exists.
   */
  requestCode(email: string, address: string): { challenge: string; send?: { to: string | null; code: string } } {
    const { db, clock } = this.o;
    const challenge = randomBytes(32).toString('base64url');
    const key = this.hash('email', foldEmail(email));
    const from = this.hash('address', address);
    // Strangers can fill the limit for an email, so a network its owner has signed in from does not count there.
    const known = db.get('SELECT 1 FROM lk_known WHERE email = ? AND address = ? AND at > ?', key, from, clock() - KNOWN_LIFE);
    const guessed = this.count('wrong', DAY) >= APP_WRONG_CAP;
    const own: [string, readonly [number, number]][] = [
      [`send ${from}`, LIMITS.sendPerAddress],
      [`send ${key} ${from}`, LIMITS.sendPerPair],
    ];
    const shared: [string, readonly [number, number]] = [`send ${key}`, guessed ? LIMITS.sendPerEmailGuessed : LIMITS.sendPerEmail];
    const fresh = this.count(`send ${from}`, DAY) === 0;
    const allowed =
      this.allow(...own, ...(known ? [] : [shared])) ||
      // A flood from a few networks must not keep everyone else from ever signing in.
      (!known && fresh &&
        this.allow(...own, [`reserve ${key}`, guessed ? LIMITS.reservePerEmailGuessed : LIMITS.reservePerEmail]));
    // Over a limit the reply is still a challenge; it just belongs to no code.
    if (!allowed) return { challenge };
    const person = this.person(email);
    const code = String(randomInt(100_000_000)).padStart(8, '0');
    const hash = this.hash('challenge', challenge);
    db.run('DELETE FROM lk_challenges WHERE expires <= ?', clock());
    db.run(
      'INSERT INTO lk_challenges (hash, email, user, code, expires, tries) VALUES (?, ?, ?, ?, ?, 0)',
      hash, key, person?.id ?? null, this.hash('code', hash, code), clock() + CODE_LIFE,
    );
    return { challenge, send: { to: person?.email ?? null, code } };
  }

  /**
   * Signs in by email and password. Every way of not doing so answers alike, with a challenge: only a right
   * password that nobody has confirmed has a code behind it. Not inside a transaction: `tx` opens them.
   */
  async passwordSignIn(email: string, password: Password, address: string, tx: <T>(work: () => T) => T, gone?: AbortSignal): Promise<SignedIn | { challenge: string; send?: { to: string | null; code: string } }> {
    const { db, clock, store, users, log } = this.o;
    const key = this.hash('email', accountKey(users, email));
    const from = this.hash('address', address);
    const stored = () => {
      const person = this.person(email);
      const row = person && db.get<{ id: string; hash: string; confirmed: string | null }>('SELECT id, hash, confirmed FROM lk_passwords WHERE user = ?', person.id);
      return { person, row };
    };
    const lock = users.lock;
    const streak = `pw-streak ${key}`;
    const locked = `pw-locked ${key}`;
    const checking = `pw-checking ${key}`;
    // Counted before it is hashed, so that many at once get no more tries than one after another.
    const first = tx(() => {
      const known = db.get('SELECT 1 FROM lk_known WHERE email = ? AND address = ? AND at > ?', key, from, clock() - KNOWN_LIFE);
      // One reading of the clock: the refund finds its rows by it.
      const at = clock();
      if (lock && this.count(locked, lock.minutes * MINUTE)) throw new HttpError(429, lock.message);
      type Limit = [string, readonly [number, number]];
      const spent: Limit[] = [
        [`in ${from}`, LIMITS.signInPerAddress],
        [`in-day ${from}`, LIMITS.signInPerAddressDay],
      ];
      // These are of wrong passwords: a right one takes itself off.
      const own: Limit[] = [
        [`pw ${from}`, LIMITS.passwordPerAddress],
        [`pw-day ${from}`, LIMITS.passwordPerAddressDay],
        ['pw-all', [Number.MAX_SAFE_INTEGER, DAY]],
      ];
      if (lock) {
        // One budget across networks, including known ones. Reserve a place before hashing.
        // Stale reservations from an interrupted process expire without blocking the account for a day.
        const remaining = 5 - this.count(streak, DAY);
        const limits: Limit[] = [...own, [`pw ${key}`, LIMITS.passwordPerEmail], [`pw-day ${key}`, LIMITS.passwordPerEmailDay]];
        if (!this.allowAt(at, ...spent, ...limits, [checking, [remaining, 10 * MINUTE]])) return undefined;
        return { keys: limits.map(([name]) => name), at, ...stored() };
      }
      own.push([`pw ${key} ${from}`, LIMITS.passwordPerPair]);
      const shared: Limit[] = known
        ? [[`pw-known ${key} ${from}`, LIMITS.passwordPerKnown]]
        : [[`pw ${key}`, LIMITS.passwordPerEmail], [`pw-day ${key}`, LIMITS.passwordPerEmailDay]];
      const fresh = this.count(`pw-day ${from}`, DAY) === 0;
      let wrong = [...own, ...shared];
      if (!this.allowAt(at, ...spent, ...wrong)) {
        // Strangers can fill the limits for an email: a few tries stay for networks they have not used.
        if (known || !fresh) return undefined;
        wrong = [...own, [`pw-reserve ${key}`, LIMITS.passwordReservePerEmail], [`pw-reserve-day ${key}`, LIMITS.passwordReservePerEmailDay]];
        if (!this.allowAt(at, ...spent, ...wrong)) return undefined;
      }
      return { keys: wrong.map(([name]) => name), at, ...stored() };
    });
    // Tries of this network that are not done yet count against it, and a right one is given back.
    if (!first) throw new HttpError(429, `Too many tries. ${this.pending.has(from) ? 'Try again in a moment' : 'Wait a while'}${users.username ? '' : ', or have a code emailed instead'}`);
    const release = () => {
      if (lock) db.run('DELETE FROM lk_limits WHERE rowid = (SELECT rowid FROM lk_limits WHERE key = ? AND at = ? LIMIT 1)', checking, first.at);
    };
    const refund = () => {
      for (const name of first.keys) db.run('DELETE FROM lk_limits WHERE rowid = (SELECT rowid FROM lk_limits WHERE key = ? AND at = ? LIMIT 1)', name, first.at);
    };
    let right: boolean;
    this.pending.set(from, (this.pending.get(from) ?? 0) + 1);
    try {
      right = await password.matches(first.row?.hash ?? null, address, gone);
    } catch (error) {
      if (lock || error instanceof Busy) tx(() => {
        release();
        if (error instanceof Busy) refund();
      });
      throw error;
    } finally {
      const left = this.pending.get(from)! - 1;
      if (left) this.pending.set(from, left);
      else this.pending.delete(from);
    }
    const result = tx(() => {
      release();
      // A stalled check may have outlived its reservation. Commit the release even on refusal.
      if (lock && this.count(locked, lock.minutes * MINUTE)) {
        refund();
        return new HttpError(429, lock.message);
      }
      // The person, their address and their password are read again: any may have changed while it was hashed.
      const { person, row } = stored();
      const same = right && !!person && !!row && row.id === first.row?.id && person.id === first.person?.id
        && (!users.exactUsername || users.exactUsername === 'spaces' || person.email === email);
      if (same && row.confirmed === (users.username ? 'username' : confirmedFor(person.email))) {
        const found = store.get(users.table, person.id, new Date(clock()).toISOString()) as Record<string, unknown> | null;
        if (found) {
          refund();
          if (lock) db.run('DELETE FROM lk_limits WHERE key = ?', streak);
          return this.enter(person.id, key, from, found);
        }
      }
      const challenge = randomBytes(32).toString('base64url');
      if (same && !users.username) {
        // Right, and never confirmed: a code, which confirms it only from this sign-in.
        const sent = this.requestCode(email, address);
        if (sent.send) {
          db.run('DELETE FROM lk_challenge_passwords WHERE challenge NOT IN (SELECT hash FROM lk_challenges)');
          db.run('INSERT OR REPLACE INTO lk_challenge_passwords (challenge, password) VALUES (?, ?)', this.hash('challenge', sent.challenge), row.id);
        }
        return sent;
      }
      if (lock) {
        const now = clock();
        if (this.count(streak, DAY) >= 4) {
          db.run('DELETE FROM lk_limits WHERE key = ?', streak);
          db.run('INSERT INTO lk_limits (key, at) VALUES (?, ?)', locked, now);
        } else db.run('INSERT INTO lk_limits (key, at) VALUES (?, ?)', streak, now);
      }
      if (this.count('pw-all', DAY) >= APP_PASSWORD_ALARM && this.allow(['pw-alarm', [1, DAY]])) {
        log(`Over ${APP_PASSWORD_ALARM} wrong passwords in a day: someone may be guessing`);
      }
      return { challenge };
    });
    if (result instanceof HttpError) throw result;
    return result;
  }

  /** Opens a session for someone who has just proved who they are, and remembers the network. Call in a transaction. */
  private enter(user: string, email: string, from: string, row: Record<string, unknown>): SignedIn {
    const { db, clock, users } = this.o;
    db.run('DELETE FROM lk_sessions WHERE expires <= ?', clock());
    db.run('DELETE FROM lk_known WHERE at <= ?', clock() - KNOWN_LIFE);
    db.run(
      'INSERT INTO lk_known (email, address, at) VALUES (?, ?, ?) ON CONFLICT (email, address) DO UPDATE SET at = excluded.at',
      email, from, clock(),
    );
    return { token: this.open(user, randomUUID()), user: who(users, user, row) };
  }

  /**
   * Call in a transaction, and let it commit even when the answer is an error: the try must count. With
   * `fresh`, a new password, call it twice: the first call checks and spends nothing, and answers `ready`, so
   * that the password can be hashed outside a transaction before the second. `ready.not` is the hash of a
   * starting password, which the new one may not be.
   */
  verify(challenge: string, code: string, address: string, fresh?: Password, checked?: boolean): SignedIn & { changed?: string } | HttpError | { ready: true; not?: string } {
    const { db, clock, store, users, log } = this.o;
    const from = this.hash('address', address);
    if (!checked && !this.allow([`try ${from}`, LIMITS.tryPerAddress])) return new HttpError(429, 'Too many tries. Wait a few minutes');
    const wrong = new HttpError(400, 'That code is wrong or has expired');
    const hash = this.hash('challenge', challenge);
    const found = db.get<{ email: string; user: string | null; code: string; expires: number; tries: number }>(
      'SELECT email, user, code, expires, tries FROM lk_challenges WHERE hash = ?', hash);
    if (!found || found.expires <= clock()) return wrong;
    // Past the cap nobody is shut out: a code still works if the first try is right.
    const guessed = this.count(`wrong ${found.email}`, DAY) >= WRONG_CAP || this.count('wrong', DAY) >= APP_WRONG_CAP;
    const allowed = guessed ? 1 : CODE_TRIES;
    const spend = () => db.run('DELETE FROM lk_challenges WHERE hash = ?', hash);
    if (found.tries >= allowed) return wrong;
    if (!timingSafeEqual(Buffer.from(this.hash('code', hash, code)), Buffer.from(found.code))) {
      db.run('INSERT INTO lk_limits (key, at) VALUES (?, ?), (?, ?)', `wrong ${found.email}`, clock(), 'wrong', clock());
      if (this.count('wrong', DAY) >= APP_WRONG_CAP && this.allow(['alarm', [1, DAY]])) {
        log(`Over ${APP_WRONG_CAP} wrong sign-in codes in a day: someone may be guessing. Each code now gets one try and fewer are sent`);
      }
      if (found.tries + 1 >= CODE_TRIES) spend();
      else db.run('UPDATE lk_challenges SET tries = tries + 1 WHERE hash = ?', hash);
      return wrong;
    }
    const row = found.user ? (store.get(users.table, found.user, new Date(clock()).toISOString()) as Record<string, unknown> | null) : null;
    // A code sent to an address the person has since left signs nobody in.
    if (!row || this.hash('email', foldEmail(String(row[users.email]))) !== found.email) {
      spend();
      return wrong;
    }
    const user = found.user!;
    // Refused without spending the code, so that another can be chosen.
    if (fresh?.is(String(row[users.email]))) return new HttpError(400, 'Invalid input', Object.fromEntries([[fresh.at, 'Use something other than your email']]));
    const kept = users.password ? db.get<{ id: string; hash: string; confirmed: string | null }>('SELECT id, hash, confirmed FROM lk_passwords WHERE user = ?', user) : undefined;
    // Whoever set it for them must not be left knowing their password: no way in without a new one.
    const starting = kept?.confirmed === STARTING;
    if (starting && !fresh) return new HttpError(400, 'Choose your own password to finish signing in', { password: 'Choose your own password' });
    if (fresh && !checked) return { ready: true, ...(starting ? { not: kept!.hash } : {}) };
    spend();
    if (fresh) {
      db.run('INSERT OR REPLACE INTO lk_passwords (user, id, hash, confirmed) VALUES (?, ?, ?, ?)', user, randomUUID(), fresh.stored, confirmedFor(String(row[users.email])));
      // Whoever else is signed in, or has a code on its way, starts again.
      revokeTokens(db, user);
      return { ...this.enter(user, found.email, from, row), changed: String(row[users.email]) };
    }
    if (kept) {
      // A password nobody has confirmed was set by someone who may not read this address.
      const address = confirmedFor(String(row[users.email]));
      if (kept.confirmed !== address) {
        const bound = db.get<{ password: string }>('SELECT password FROM lk_challenge_passwords WHERE challenge = ?', hash);
        if (bound?.password === kept.id) db.run('UPDATE lk_passwords SET confirmed = ? WHERE user = ?', address, user);
        else db.run('DELETE FROM lk_passwords WHERE user = ?', user);
      }
    }
    return this.enter(user, found.email, from, row);
  }

  private open(user: string, family: string, token = `s1.${randomBytes(32).toString('base64url')}`, state = CURRENT): string {
    this.o.db.run(
      'INSERT OR IGNORE INTO lk_sessions (hash, family, user, expires, renewed) VALUES (?, ?, ?, ?, ?)',
      this.hash('token', token), family, user, this.o.clock() + TOKEN_LIFE, state,
    );
    return token;
  }

  /** The person behind a token, with the role their row has now. */
  resolve(token: string): Session | null {
    const { db, store, users, clock } = this.o;
    if (!/^s1\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const hash = this.hash('token', token);
    const found = db.get<{ user: string; family: string; expires: number; renewed: number }>(
      'SELECT user, family, expires, renewed FROM lk_sessions WHERE hash = ?', hash);
    if (!found || found.expires <= clock()) return null;
    const row = store.get(users.table, found.user, new Date(clock()).toISOString()) as Record<string, unknown> | null;
    if (!row) return null;
    const state = found.renewed;
    const renewable = (state === CURRENT || state === OFFERED) && found.expires - clock() < TOKEN_LIFE / 2;
    const next = `s1.${createHmac('sha256', this.o.secret).update(`renew\n${token}`).digest('base64url')}`;
    return { id: found.user, role: String(row[users.role]), family: found.family, hash, state, renewable, next };
  }

  /**
   * Records that a token was used, and returns the one to replace it with, if it is due. The old one keeps
   * working until it expires, for requests already on their way. Not inside a transaction.
   */
  renew(session: Session, offer: boolean): string | null {
    const { db } = this.o;
    const { hash, family, state } = session;
    if (state === UNUSED) {
      db.tx(() => {
        if (db.run('UPDATE lk_sessions SET renewed = ? WHERE hash = ? AND renewed = ?', CURRENT, hash, UNUSED) === 1) {
          db.run('UPDATE lk_sessions SET renewed = ? WHERE family = ? AND renewed = ?', REPLACED, family, OFFERED);
        }
      }, { busyMs: 100 });
    }
    if (!offer || !session.renewable) return null;
    // Offered before: the replacement is already there.
    if (state === OFFERED) return session.next;
    return db.tx(() => {
      // Signed out since it was looked up: nothing to replace.
      if (db.run('UPDATE lk_sessions SET renewed = ? WHERE hash = ? AND renewed IN (?, ?)', OFFERED, hash, CURRENT, OFFERED) !== 1) return null;
      this.open(session.id, family, session.next, UNUSED);
      return session.next;
    }, { busyMs: 100 });
  }

  /** Ends one sign-in, renewals included. */
  signOut(family: string): void {
    this.o.db.run('DELETE FROM lk_sessions WHERE family = ?', family);
  }
}

/** Turning the option off forgets every password, so that turning it on again does not bring old ones back. */
export function dropPasswords(db: Db, log: (line: string) => void): void {
  db.secure();
  const count = db.tx(() => db.run('DELETE FROM lk_passwords'));
  // The log beside the database still holds them until it is emptied: at every start, as a crash may have
  // come between the two.
  db.tx(() => db.shred());
  if (!count) return;
  log(`Sign-in by password is off: ${count} stored password${count === 1 ? ' was' : 's were'} deleted`);
}

/**
 * Removes what rows still hold under the name of the `Password` field, from when it was a field like any other:
 * a password as it was typed.
 */
export function dropLegacy(db: Db, users: Users, log: (line: string) => void): void {
  const path = `$.${users.password}`;
  const count = db.tx(() => {
    const changed = db.run(`UPDATE "t_${users.table.name}" SET data = json_remove(data, '${path}') WHERE json_type(data, '${path}') IS NOT NULL`);
    // Also when there was nothing to remove: see `dropPasswords`.
    db.shred();
    return changed;
  });
  if (count) log(`Removed what ${count} row${count === 1 ? ' of' : 's of'} ${users.table.name} still held in ${users.password}, now a Password`);
}

/** Ends every session of a person and every code on its way to them. Call in a transaction. */
export function revokeTokens(db: Db, user: string): void {
  db.run('DELETE FROM lk_sessions WHERE user = ?', user);
  db.run('DELETE FROM lk_challenges WHERE user = ?', user);
}

/** Opens the database the way the server would, for command-line work beside a running server. */
function withUsers<T>(config: Config, work: (db: Db, store: Store, users: Users) => T): T {
  if (!config.users) throw new Error('This app has no users table');
  const tables = new Map((config.tables ?? []).map((table) => [table.name, table]));
  checkUsers(config.users, tables);
  const db = new Db(config.db, [...tables.keys()], config.busyMs);
  try {
    indexUsers(db, config.users);
    const store = new Store(db, tables);
    const { table, email, username, password } = config.users;
    store.people = { table: table.name, email, passwords: !!password, username: !!username };
    return work(db, store, config.users);
  } finally {
    db.close();
  }
}

/** Adds a person. Other fields are given as text, as on a command line. */
export function addUser(
  config: Config,
  email: string,
  role: string,
  fields: Record<string, string | string[]> = {},
): { id: string } {
  return insertAccount(config, email, role, fields);
}

/** Username accounts have no mailbox. Take the initial password separately from public account fields. */
export async function addUsername(config: Config, username: string, role: string, fields: Record<string, string | string[]>, secret: string) {
  if (!config.users?.username) throw new Error('Use add-user with an email for this app');
  const { values, problems } = parseInputs({ password: t.password() }, { password: secret }, new Date().toISOString(), false);
  if (problems.size) throw new Error(problems.get('password'));
  const password = values.password as Password;
  await password.hash('write', 'local');
  return insertAccount(config, username, role, fields, password);
}

function insertAccount(config: Config, email: string, role: string, fields: Record<string, string | string[]>, password?: Password) {
  return withUsers(config, (db, store, users) => {
    if (users.username && !password) throw new Error('Pipe a password to lakon add-user <username> <role>');
    const { shape, name } = users.table;
    const source: Record<string, unknown> = { ...fields, [users.email]: email, [users.role]: role };
    for (const [key, value] of Object.entries(source)) {
      if (Object.hasOwn(shape, key) && shape[key]!.kind === 'list' && typeof value === 'string') source[key] = [value];
    }
    const now = new Date((config.clock ?? Date.now)()).toISOString();
    const { values, problems } = parseInputs(shape, source, now, true);
    for (const key of Object.keys(fields)) {
      if (key === users.password) problems.set(key, users.username ? 'Pipe the password to add-user instead of using --field' : 'add-user takes no password: they make their own when they sign in');
      else if (!Object.hasOwn(shape, key)) problems.set(key, `${name} has no such field`);
    }
    if (problems.size) {
      const list = [...problems].map(([key, message]) => `  ${key}: ${message}`).join('\n');
      throw new Error(`Cannot add this person:\n${list}\nType:\n  ${command(email, role, fields, [...problems.keys()], shape)}`);
    }
    const data = store.data(now, () => {
      throw new Error('No flows here');
    });
    return db.tx(() => ({ id: data.add(users.table, values as never, password).id }));
  });
}

/** The command that would add them: as it was typed, with what is wrong or missing to fill in. */
function command(email: string, role: string, fields: Record<string, string | string[]>, wrong: string[], shape: Shape): string {
  const typed = process.env.npm_lifecycle_event === 'add-user' ? 'npm run add-user --' : process.env.LAKON_ADD_USER === '1' ? 'lakon add-user' : 'node server/main.ts --add-user';
  const plain = (value: string) => (/^[\w.@+-]+$/.test(value) ? value : JSON.stringify(value));
  const given = Object.entries(fields).flatMap(([key, value]) => {
    if (!Object.hasOwn(shape, key) || wrong.includes(key)) return [];
    if (Array.isArray(value) && !value.length) return [`--empty-list ${key}`];
    return [value].flat().map((one) => `--field ${key}=${plain(one)}`);
  });
  const wanted = wrong.filter((key) => Object.hasOwn(shape, key)).map((key) => {
    const { kind, rules } = shape[key]!;
    if (kind === 'list' && !rules.min) return `--empty-list ${key}`;
    return `--field ${key}=${kind === 'choice' ? rules.choices![0] : kind === 'date' ? 'YYYY-MM-DD' : kind === 'number' || kind === 'money' ? '1' : kind === 'bool' ? 'true' : `"${key.toUpperCase()}"`}`;
  });
  return [typed, plain(email), role, ...given, ...wanted].join(' ');
}

const USAGE = 'Use --add-user <email-or-username> <role> [--field name=value]... [--empty-list name]... or --sign-out <email-or-username>';

/**
 * Handles `--add-user` and `--sign-out`. True if the arguments asked for one of them, so the caller should not
 * start the server; a failure sets the exit code.
 */
export function addUserCommand(config: Config, argv: string[] = process.argv.slice(2)): boolean {
  const add = argv.indexOf('--add-user');
  const out = argv.indexOf('--sign-out');
  if (add < 0 && out < 0) return false;
  try {
    if (add >= 0 && out >= 0) throw new Error(USAGE);
    if (out >= 0) {
      const email = argv[out + 1];
      if (!email) throw new Error(USAGE);
      withUsers(config, (db, _, users) => {
        const found = db.get<{ id: string }>(`SELECT id FROM "t_${users.table.name}" WHERE ${emailOf(users)} = ?`, accountKey(users, email));
        if (!found) throw new Error(`Nobody has the ${users.username ? 'username' : 'email'} ${email}`);
        db.tx(() => revokeTokens(db, found.id));
      });
      console.log(`Signed out ${email} everywhere`);
      return true;
    }
    const [email, role] = argv.slice(add + 1, add + 3);
    if (!email || !role || role.startsWith('--')) throw new Error(USAGE);
    const fields = new Map<string, string | string[]>();
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === '--empty-list') {
        const key = argv[++i];
        const shape = config.users?.table.shape;
        if (!key || !shape || !Object.hasOwn(shape, key) || shape[key]!.kind !== 'list' || fields.has(key)) throw new Error(USAGE);
        fields.set(key, []);
        continue;
      }
      if (argv[i] !== '--field') continue;
      const pair = argv[i + 1] ?? '';
      const equals = pair.indexOf('=');
      if (equals < 1) throw new Error(USAGE);
      const [key, value] = [pair.slice(0, equals), pair.slice(equals + 1)];
      const before = fields.get(key);
      if (Array.isArray(before) && !before.length) throw new Error(USAGE);
      fields.set(key, before === undefined ? value : [before, value].flat());
    }
    if (config.users?.username) {
      if (process.stdin.isTTY) throw new Error('Pipe one password line to lakon add-user <username> <role> using standard input');
      const secret = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
      if (/[\r\n]/.test(secret)) throw new Error('Supply one password line on standard input');
      void addUsername(config, email, role, Object.fromEntries(fields), secret).then(
        ({ id }) => console.log(`Added ${email} as ${role} (${id})`),
        (error) => { console.error(describe(error)); process.exitCode = 1; },
      );
      return true;
    }
    const { id } = addUser(config, email, role, Object.fromEntries(fields));
    console.log(`Added ${email} as ${role} (${id})`);
  } catch (error) {
    console.error(describe(error));
    process.exitCode = 1;
  }
  return true;
}
