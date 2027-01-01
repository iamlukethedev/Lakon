// `ctx.visitor`: one text for one address and browser, for "one vote each" without a cookie or a sign-in.
//
// It is an HMAC, under the server's secret, of a random salt, the address and the browser. Only the salt is
// stored. Without the secret, someone holding the database cannot try addresses until one fits; once the salt
// is replaced, not even the secret links old values to anyone.
import { createHmac, randomBytes } from 'node:crypto';
import { isBusy, type Db } from './db.ts';
import { HttpError } from './errors.ts';

/** How long one salt lasts, and so the longest a visitor keeps one value. */
export const VISITOR_DAYS = 180;
const LIFE = VISITOR_DAYS * 86_400_000;

/** `secret` is asked for when a visitor value is first read; with none to ask, none can be. */
export function visitors(db: Db, secret: (() => string) | undefined, clock: () => number) {
  let salt = '';
  let until = 0;
  /** The log still holds a salt that was replaced. */
  let logged = false;
  let emptyAfter = 0;
  /** Waits a moment only: a reader holding the log open puts this off to a later call, not the request. */
  const empty = () => {
    if (!logged || clock() < emptyAfter) return;
    emptyAfter = clock() + 10_000;
    try {
      logged = !db.checkpoint(50);
    } catch (error) {
      if (!isBusy(error)) throw error;
    }
  };
  return {
    /**
     * Before a transaction: reads the salt, and replaces one that is old. When another writer holds the
     * database, the old one serves a little longer, so that nothing that only reads is held up.
     */
    ready(): void {
      if (!secret) return;
      empty();
      if (clock() < until) return;
      const now = clock();
      const read = () => db.get<{ salt: string; since: number }>('SELECT salt, since FROM lk_visitor WHERE id = 1');
      let row = read();
      if (!row || now >= row.since + LIFE) {
        let replaced = false;
        try {
          db.tx(
            () => {
              row = read();
              if (row && now < row.since + LIFE) return;
              replaced = row !== undefined;
              row = { salt: randomBytes(32).toString('hex'), since: now };
              // The old one is overwritten, not only unlinked.
              db.run('PRAGMA secure_delete = ON');
              db.run('INSERT INTO lk_visitor (id, salt, since) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET salt = excluded.salt, since = excluded.since', row.salt, now);
            },
            { busyMs: 100 },
          );
          // The write-ahead log still holds the old salt until it is emptied.
          if (replaced) (logged = true), (emptyAfter = 0), empty();
        } catch (error) {
          if (!isBusy(error)) throw error;
          // Tried again in a little while, not by every request until then.
          row = read();
          if (row) (salt = row.salt), (until = now + 10_000);
          return;
        }
      }
      if (!row) return;
      salt = row.salt;
      until = row.since + LIFE;
    },
    of(address: string, browser: string): string {
      if (!secret) throw new Error('ctx.visitor needs a secret: set LAKON_SECRET to at least 32 characters');
      if (!salt) throw new HttpError(503, 'The server is busy. Try again');
      // Without its version numbers, so that a browser's update is not a new visitor.
      const kind = browser.slice(0, 300).replace(/\d+([._]\d+)*/g, '');
      return createHmac('sha256', secret()).update(`visitor\n${salt}\n${address}\n${kind}`).digest('base64url').slice(0, 32);
    },
  };
}
