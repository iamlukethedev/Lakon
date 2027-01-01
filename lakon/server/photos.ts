// Pictures people upload. Each stored row owns its own bytes, so that they go with it; nothing but the reply
// writers here can turn a picture into an address.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Db } from './db.ts';
import { HttpError } from './errors.ts';
import { cleanJpeg, MAX_BYTES, NotAPicture } from './jpeg.ts';

/** As JSON it is nothing: flow copies, logs and messages never hold one. */
export class Photo {
  toJSON(): null {
    return null;
  }
}

/** What a removed row held for a flow that was run with it: the picture went with the row. */
export class GonePhoto extends Photo {}

/** A picture of a stored row. */
export class StoredPhoto extends Photo {
  readonly id: string;
  readonly table: string;
  readonly field: string;
  readonly row: string;
  constructor(id: string, table: string, field: string, row: string) {
    super();
    this.id = id;
    this.table = table;
    this.field = field;
    this.row = row;
  }
}

/** One that has just arrived, checked and rewritten, and not stored yet. */
export class Upload extends Photo {
  readonly bytes: Buffer;
  /** Who sent it. */
  by = '';
  constructor(bytes: Buffer) {
    super();
    this.bytes = bytes;
  }
}

/** As base64 in a JSON body. */
const MAX_TEXT = Math.ceil(MAX_BYTES / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** What a request sent for a picture: the picture, or what is wrong with it. */
export function readUpload(value: unknown): Upload | string {
  const unusable = 'That file isn\'t a photo we can use.';
  if (typeof value !== 'string') return unusable;
  if (value.length > MAX_TEXT) return 'Use a photo up to 3 MB.';
  if (value.length % 4 !== 0 || !BASE64.test(value)) return unusable;
  const bytes = Buffer.from(value, 'base64');
  // One spelling of one file.
  if (bytes.toString('base64') !== value) return unusable;
  try {
    return new Upload(cleanJpeg(bytes).bytes);
  } catch (error) {
    if (error instanceof NotAPicture) return error.message;
    throw error;
  }
}

export const PHOTO_ID = /^[0-9a-f]{32}$/;

// Storing

/** For one person, and for everyone. */
export const PERSON_BYTES = 100_000_000;
export const ALL_BYTES = 1_000_000_000;

export type Holder = { table: string; field: string; row: string };
export type Caps = { person: number; all: number };

/** One more of `user`'s hour, or 429; call inside a transaction. */
function count(db: Db, user: string, now: number): void {
  db.run('DELETE FROM lk_uploads WHERE at <= ?', now - 3_600_000);
  if (db.get<{ n: number }>('SELECT count(*) AS n FROM lk_uploads WHERE user = ?', user)!.n >= UPLOADS_PER_HOUR) throw new HttpError(429, 'Too many photos for now. Try again later');
  db.run('INSERT INTO lk_uploads (user, at) VALUES (?, ?)', user, now);
}

/** Keeps `photo` for `holder`, as a new copy of its own, and returns its id; `null` if its bytes are gone. */
export function keepPhoto(db: Db, photo: Upload | StoredPhoto, holder: Holder, now: number, caps: Caps, allowed: (from: { table: string; field: string }) => boolean): string | null {
  let bytes: Uint8Array;
  let by: string;
  if (photo instanceof Upload) [bytes, by] = [photo.bytes, photo.by];
  else {
    // A copy is a new picture, kept for whoever asks: a flow has nobody, and leaves it with who sent it.
    if (db.asker === '') throw new Error(`A picture cannot be copied for nobody: only signed-in people keep one, and ${holder.table}.${holder.field} would hold a new one`);
    const found = db.get<{ bytes: Uint8Array; uploader: string; tbl: string; field: string }>('SELECT tbl, field, uploader, bytes FROM lk_photos WHERE id = ?', photo.id);
    if (!found) return null;
    if (!allowed({ table: found.tbl, field: found.field })) throw new Error(`A private picture of ${found.tbl}.${found.field} cannot be copied to ${holder.table}.${holder.field}, which is public`);
    [bytes, by] = [found.bytes, db.asker ?? found.uploader];
    if (db.asker !== undefined) count(db, by, now);
  }
  // What this request is about to delete no longer counts.
  let [own, all] = [0, 0];
  own = db.get<{ n: number }>('SELECT coalesce(sum(size), 0) AS n FROM lk_photos WHERE uploader = ?', by)!.n;
  all = db.get<{ n: number }>('SELECT coalesce(sum(size), 0) AS n FROM lk_photos')!.n;
  for (const id of db.dropped) {
    const gone = db.get<{ size: number; uploader: string }>('SELECT size, uploader FROM lk_photos WHERE id = ?', id);
    if (!gone) continue;
    all -= gone.size;
    if (gone.uploader === by) own -= gone.size;
  }
  if (own + bytes.length > caps.person) throw new HttpError(409, 'You have no room left for pictures. Remove some first');
  if (all + bytes.length > caps.all) throw new HttpError(507, 'There is no room for more pictures');
  const id = randomBytes(16).toString('hex');
  db.holds();
  db.run(
    'INSERT INTO lk_photos (id, tbl, field, row, uploader, size, created, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, holder.table, holder.field, holder.row, by, bytes.length, now, bytes,
  );
  return id;
}

/** Deleted as the transaction commits, after anything in it that copies it. */
export function dropPhoto(db: Db, id: string): void {
  if (db.dropped.has(id)) return;
  db.dropped.add(id);
  db.beforeCommit(() => {
    if (db.run('DELETE FROM lk_photos WHERE id = ?', id)) db.shred();
  });
}

export function dropRow(db: Db, table: string, row: string): void {
  for (const { id } of db.all<{ id: string }>('SELECT id FROM lk_photos WHERE tbl = ? AND row = ?', table, row)) dropPhoto(db, id);
}

// Links

/** A link is the same for all of a window of this many seconds, and dead at the end of the next. */
export const LINK_WINDOW = 4 * 3600;
export const PHOTO_PATH = '/files/_p/';

const signature = (key: string, id: string, expiry: number, viewer: string): string => createHmac('sha256', key).update(`photo-v2\n${id}\n${expiry}\n${JSON.stringify(viewer)}`).digest('base64url');

/** A public picture's address lasts as long as the picture; any other is signed and runs out. */
export function photoLink(key: string, id: string, open: boolean, now: number, viewer?: string): string {
  if (open) return `${PHOTO_PATH}${id}`;
  if (!viewer) throw new Error('A private picture needs a signed-in viewer');
  if (!key) throw new Error('A picture cannot be linked without a signing key');
  const expiry = (Math.floor(now / 1000 / LINK_WINDOW) + 2) * LINK_WINDOW;
  return `${PHOTO_PATH}${id}?e=${expiry}&s=${signature(key, id, expiry, viewer)}`;
}

/** Whether `query` is a signature for `id` that has not run out: asked before anything is looked up. */
function signed(key: string, id: string, query: string, now: number, viewer: string): boolean {
  const found = /^e=([1-9]\d{0,11})&s=([A-Za-z0-9_-]{43})$/.exec(query);
  if (!found || !key) return false;
  const expiry = Number(found[1]);
  const [given, wanted] = [Buffer.from(found[2]!), Buffer.from(signature(key, id, expiry, viewer))];
  return given.length === wanted.length && timingSafeEqual(given, wanted) && expiry * 1000 > now;
}

/** The most that pictures may hold for readers who have not yet taken them: this much for public addresses, and as much for signed links. */
export const WAITING = 128_000_000;

export type PictureHost = {
  db: Db;
  key: string;
  clock: () => number;
  /** Whether `table.field` is a picture, and if so whether it is public, by the types now in force. */
  open(table: string, field: string): boolean | undefined;
  waitingBytes?: number;
};

export function pictures(host: PictureHost) {
  /** Kept apart, so that those who need no link to ask cannot take the room of those who do. */
  const waiting = { open: 0, signed: 0 };
  /**
   * Answers `GET /files/_p/{id}`. A signed link needs its original viewer even if the field becomes
   * public later. Unsigned links work only while the field is public.
   */
  return function serve(request: IncomingMessage, response: ServerResponse, pathname: string, query: string, viewer?: string): void {
    const id = pathname.slice(PHOTO_PATH.length);
    // Bad, run out, deleted and never there are one answer.
    const gone = () => new HttpError(404, 'Not found');
    if ((request.method !== 'GET' && request.method !== 'HEAD') || !PHOTO_ID.test(id)) throw gone();
    if (query && (!viewer || !signed(host.key, id, query, host.clock(), viewer))) throw gone();
    const found = host.db.get<{ tbl: string; field: string; size: number }>('SELECT tbl, field, size FROM lk_photos WHERE id = ?', id);
    const open = found && host.open(found.tbl, found.field);
    if (open === undefined || (!query && !open)) throw gone();
    const tag = `"${id}"`;
    response.setHeader('etag', tag);
    // Asked about again each time, so that deleting it, or unmarking its field, ends it at once.
    response.setHeader('cache-control', query ? 'private, no-store' : 'public, no-cache');
    response.setHeader('content-type', 'image/jpeg');
    response.setHeader('content-security-policy', "default-src 'none'; sandbox");
    response.setHeader('content-disposition', 'inline');
    response.setHeader('referrer-policy', 'no-referrer');
    if (request.headers['if-none-match'] === tag) {
      response.writeHead(304);
      response.end();
      return void request.resume();
    }
    const size = found!.size;
    const held = request.method === 'GET' && size > 65_536;
    const room = query ? 'signed' : 'open';
    if (held && waiting[room] && waiting[room] + size > (host.waitingBytes ?? WAITING)) {
      response.setHeader('retry-after', '1');
      response.removeHeader('etag');
      response.removeHeader('cache-control');
      response.setHeader('cache-control', 'no-store');
      throw new HttpError(503, 'Busy, try again');
    }
    const bytes = request.method === 'GET' ? host.db.get<{ bytes: Uint8Array }>('SELECT bytes FROM lk_photos WHERE id = ?', id)!.bytes : undefined;
    if (held) {
      waiting[room] += size;
      response.once('close', () => (waiting[room] -= size));
      response.setTimeout(60_000, () => response.destroy());
    }
    response.setHeader('content-length', size);
    response.writeHead(200);
    response.end(bytes);
    request.resume();
  };
}

// Receiving

/** A body no larger than this holds nothing that the usual limits do not allow for. */
export const SMALL_BODY = 100_000;
export const UPLOADS_PER_HOUR = 30;
const RECEIVING = 64_000_000;

/** What is asked before an upload's body is read, and after. */
export function uploadGate(db: Db, clock: () => number, busyMs: number) {
  const sending = new Set<string>();
  let reserved = 0;
  /** Counted in the database, so that a restart forgets nothing. */
  const counted = (user: string) => db.tx(() => count(db, user, clock()), { busyMs });
  return {
    count: counted,
    /** One upload at a time for a person, and so many bytes of them at once in all. Returns what frees both. */
    enter(user: string, bytes: number): () => void {
      if (sending.has(user)) throw new HttpError(429, 'Your last photo is still being sent. Try again shortly');
      if (reserved + bytes > RECEIVING) throw new HttpError(503, 'Busy, try again');
      counted(user);
      sending.add(user);
      reserved += bytes;
      return () => {
        sending.delete(user);
        reserved -= bytes;
      };
    },
  };
}
