// The web app beside the API: the files of its build, and the cookie that keeps a browser signed in.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { cameThroughProxy, isLoopback } from './auth.ts';
import { piled } from './chars.ts';

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8', svg: 'image/svg+xml', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg',
  ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2', webmanifest: 'application/manifest+json',
};

/** The page runs its own scripts and talks to this server only. Styles are written into the page as it runs. */
const PAGE_HEADERS = {
  'content-security-policy': [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https:",
    "font-src 'self' data:", "connect-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '),
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
};

/** Where every api is on the wire: `api GET /flows` answers at `/_api/flows`. No page address starts with `/_`. */
export const API = '/_api';
/**
 * Where the web app's pages are when the server has a site too, which then has `/`. The app's build has to
 * be told the same: Expo's `experiments.baseUrl`. Without a site the app is at `/`.
 */
export const APP_BASE = '/app/';

export type File = { type: string; bytes: Buffer; small?: Buffer; forever: boolean; tag: string };

/**
 * Names of files that are never served, wherever they have been put: databases, secrets and keys, and copies
 * of them.
 */
export const PRIVATE_FILE = /~$|\.(secret|bak|pem|key|p12|pfx|sql|(db|sqlite3?)(-wal|-shm|-journal)?)$|^id_/i;

/**
 * The files of a folder, read once: an address is only ever looked up in what was found, never turned into a
 * path, so nothing outside the folder can be asked for. Links are not followed, and files whose names start
 * with a dot are not taken; nor are such folders, unless `dotted`, which a build needs (`.pnpm`, `.well-known`).
 */
export function readFolder(folder: string, under = '/', dotted = false): Map<string, File> {
  const files = new Map<string, File>();
  const read = (path: string, address: string) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const from = join(path, entry.name);
      const hidden = entry.name.startsWith('.') || (entry.isFile() && PRIVATE_FILE.test(entry.name));
      if (entry.isDirectory() && (dotted || !hidden)) read(from, `${address}${entry.name}/`);
      else if (entry.isFile() && !hidden) {
        const kind = entry.name.slice(entry.name.lastIndexOf('.') + 1).toLowerCase();
        const type = TYPES[kind] ?? 'application/octet-stream';
        const bytes = readFileSync(from);
        const small = /^(text|application\/(json|manifest)|image\/svg)/.test(type) && bytes.length > 1024 ? gzipSync(bytes) : undefined;
        // A name that holds its content's hash is that content for good.
        const tag = createHash('sha256').update(bytes).digest('base64url').slice(0, 16);
        // A disk may keep a name in another form of the same letters than a browser sends.
        files.set(`${address}${entry.name}`.normalize(), { type, bytes, small, forever: /[.-][0-9a-f]{32}[.@]/.test(entry.name), tag });
      }
    }
  };
  read(folder, under);
  return files;
}

/** The file at an address as it comes on the wire, where a space is `%20`. Only ever a look-up. */
export function fileAt(files: ReadonlyMap<string, File>, pathname: string): File | undefined {
  try {
    const asked = decodeURIComponent(pathname);
    return piled(asked) ? undefined : files.get(asked.normalize());
  } catch {
    return undefined;
  }
}

export function webApp(folder: string, base = '/') {
  if (!existsSync(join(folder, 'index.html'))) throw new Error(`No index.html in ${folder}: build the web app with \`lakon build --web\``);
  const files = readFolder(folder, base, true);
  const page = files.get(`${base}index.html`)!;

  /**
   * The file at this address, or else the app's page, whose own router reads the address. Addresses that
   * start with `/_`, after the base, are never pages. What is asked for never changes which it is, so a cache may keep it.
   */
  return function find(pathname: string): File | undefined {
    const exact = fileAt(files, pathname);
    if (exact) return exact;
    return pathname.startsWith(base) && !pathname.slice(base.length - 1).startsWith('/_') ? page : undefined;
  };
}

/** The one part a `range` asks for, `null` if it asks for one that is not there; anything else is for the whole. */
function partOf(range: string | undefined, length: number): [number, number] | null | undefined {
  const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(range ?? '') ?? [];
  if (first === undefined || (!first && !last)) return undefined;
  if (!first) return Number(last) && length ? [Math.max(0, length - Number(last)), length - 1] : null;
  if (last && Number(last) < Number(first)) return undefined;
  return Number(first) < length ? [Number(first), Math.min(length - 1, last ? Number(last) : length - 1)] : null;
}

export function sendFile(request: IncomingMessage, response: ServerResponse, file: File): void {
  const plain = `"${file.tag}"`;
  const wanted = request.method === 'GET' && (request.headers['if-range'] ?? plain) === plain ? partOf(request.headers.range, file.bytes.length) : undefined;
  // A part is a part of the file itself, never of its compressed copy.
  const small = wanted === undefined && file.small && /\bgzip\b/.test(request.headers['accept-encoding'] ?? '') ? file.small : undefined;
  const tag = small ? `"${file.tag}-gz"` : plain;
  response.setHeader('cache-control', file.forever ? 'public, max-age=31536000, immutable' : 'no-cache');
  response.setHeader('content-type', file.type);
  // Added to what `cors` has put there.
  response.appendHeader('vary', 'accept-encoding');
  response.setHeader('accept-ranges', 'bytes');
  response.setHeader('etag', tag);
  // A policy already set, such as the one for a site's public files, is the stricter one.
  if (file.type.startsWith('text/html') && !response.hasHeader('content-security-policy')) {
    for (const [name, value] of Object.entries(PAGE_HEADERS)) response.setHeader(name, value);
  }
  let status = 200;
  let bytes: Buffer = small ?? file.bytes;
  if (request.headers['if-none-match'] === tag) {
    status = 304;
    bytes = Buffer.alloc(0);
  } else if (wanted === null) {
    status = 416;
    bytes = Buffer.alloc(0);
    response.setHeader('content-range', `bytes */${file.bytes.length}`);
  } else if (wanted) {
    status = 206;
    bytes = file.bytes.subarray(wanted[0], wanted[1] + 1);
    response.setHeader('content-range', `bytes ${wanted[0]}-${wanted[1]}/${file.bytes.length}`);
  }
  if (status !== 304) response.setHeader('content-length', bytes.length);
  if (small) response.setHeader('content-encoding', 'gzip');
  response.writeHead(status);
  response.end(request.method === 'HEAD' ? undefined : bytes);
  request.resume();
}

/** Only the web app says this, and a page elsewhere cannot: the browser asks first, and is refused. */
export const fromWebApp = (request: IncomingMessage) => request.headers['x-lakon-client'] === 'web';

/** Whether the browser says the request was made by a page of this server's own address. */
export function fromOwnPage(request: IncomingMessage): boolean {
  const site = request.headers['sec-fetch-site'];
  if (site !== undefined) return site === 'same-origin';
  const { origin, host } = request.headers;
  return !!origin && /^https?:\/\//.test(origin) && origin.slice(origin.indexOf('//') + 2) === host;
}

const LOCAL = /^(localhost|[a-z0-9-]+\.localhost|127\.0\.0\.1|\[::1\])(:(\d+))?$/i;

/**
 * Over plain http on this machine a `Secure` cookie would not be kept. Anywhere else it is `Secure` and
 * `__Host-`, which no other host of the domain can write. Cookies ignore ports, so a local name has one.
 */
function cookieFor(request: IncomingMessage) {
  const local = LOCAL.exec(request.headers.host ?? '');
  const plain = local && isLoopback(request.socket.remoteAddress) && !cameThroughProxy(request.headers);
  return plain ? { name: `lakon${local[3] ?? ''}`, secure: '' } : { name: '__Host-lakon', secure: '; Secure' };
}

export function cookieToken(request: IncomingMessage): string {
  const { name } = cookieFor(request);
  for (const pair of (request.headers.cookie ?? '').split(';')) {
    const equals = pair.indexOf('=');
    if (equals > 0 && pair.slice(0, equals).trim() === name) return pair.slice(equals + 1).trim().slice(0, 100);
  }
  return '';
}

/** Keeps `token` in the browser for `seconds`; with none, takes the cookie away. */
export function setCookie(request: IncomingMessage, response: ServerResponse, token: string, seconds: number): void {
  const { name, secure } = cookieFor(request);
  response.setHeader('set-cookie', `${name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? seconds : 0}${secure}`);
}

/** A bucket holds `size` and fills again over `seconds`. */
export type Rate = readonly [size: number, seconds: number];
export type OpenWrites = {
  /**
   * For one address at one api: each of these. Default: 60 a minute and 600 an hour, which an office behind one
   * address fits in. So that what is done much, such as liking, leaves the rest open.
   */
  perAddress?: Rate | readonly Rate[];
  /** For one address at all the apis together. Default: three times `perAddress`. */
  perAddressAll?: Rate | readonly Rate[];
  /** For everyone together. Default: 1800 a minute and 30000 an hour. */
  total?: Rate | readonly Rate[];
  /** The largest body from a caller not signed in. Default: 16000 bytes. */
  bodyLimit?: number;
};

/**
 * What anyone may change without signing in, held in memory. Only what passes takes from the buckets, so there
 * are never more addresses kept than passed in the last while; past `most` the oldest goes.
 */
/**
 * Sign-in requests that could not be read or did not pass their checks, by address: at most 30 in ten minutes.
 * Codes asked for and tried are counted by sign-in itself, in the database.
 */
export function failureLimit(clock: () => number, most = 30, ms = 600_000) {
  const kept = new Map<string, { count: number; until: number }>();
  const current = (address: string) => {
    const found = kept.get(address);
    return found && found.until > clock() ? found : undefined;
  };
  return {
    /** Seconds before this address may ask again, or 0. */
    wait(address: string): number {
      const found = current(address);
      return found && found.count >= most ? Math.ceil((found.until - clock()) / 1000) : 0;
    },
    count(address: string): void {
      const found = current(address);
      if (found) return void found.count++;
      // The oldest go first, should very many addresses fail at once.
      if (kept.size >= 10_000) kept.delete(kept.keys().next().value!);
      kept.delete(address);
      kept.set(address, { count: 1, until: clock() + ms });
    },
  };
}

export function openWriteLimit(options: OpenWrites, clock: () => number, most = 10_000) {
  const rates = (given: Rate | readonly Rate[] | undefined, fallback: Rate[]): readonly Rate[] =>
    given === undefined ? fallback : typeof given[0] === 'number' ? [given as Rate] : (given as readonly Rate[]);
  const each = rates(options.perAddress, [[60, 60], [600, 3600]]);
  const mine = rates(options.perAddressAll, each.map(([size, seconds]): Rate => [size * 3, seconds]));
  const all = rates(options.total, [[1800, 60], [30_000, 3600]]);
  type Bucket = { left: number[]; at: number };
  const full = (of: readonly Rate[], now: number): Bucket => ({ left: of.map(([size]) => size), at: now });
  const refill = (bucket: Bucket, of: readonly Rate[], now: number) => {
    const passed = Math.max(0, now - bucket.at) / 1000;
    of.forEach(([size, seconds], i) => (bucket.left[i] = Math.min(size, bucket.left[i]! + (passed * size) / seconds)));
    bucket.at = now;
  };
  /** Seconds until each rate has one to give. */
  const wait = (bucket: Bucket, of: readonly Rate[]) => Math.max(0, ...of.map(([size, seconds], i) => ((1 - bucket.left[i]!) * seconds) / size));
  const addresses = new Map<string, Bucket>();
  const together = full(all, clock());

  /** 0 if this write may be made, which it is then counted as; else after how many seconds to try again. */
  return function take(address: string, api = ''): number {
    const now = clock();
    // The address's bucket for this api, and its bucket for all of them. A space is in no address.
    const own = ([[`${address} ${api}`, each], [address, mine]] as const).map(([key, of]) => {
      const bucket = addresses.get(key) ?? full(of, now);
      refill(bucket, of, now);
      return { key, of, bucket };
    });
    refill(together, all, now);
    const after = Math.max(...own.map((one) => wait(one.bucket, one.of)), wait(together, all));
    if (after > 1e-9) return Math.ceil(after - 1e-9);
    for (const { key, bucket } of own) {
      bucket.left = bucket.left.map((n) => n - 1);
      addresses.delete(key);
      addresses.set(key, bucket);
    }
    together.left = together.left.map((n) => n - 1);
    while (addresses.size > most) addresses.delete(addresses.keys().next().value!);
    return 0;
  };
}
