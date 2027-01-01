// A site on the API's server: its pages, their one stylesheet and script, public pictures, sitemap, feed and
// robots.txt. Pages are kept in memory until a table they read changes.
//
// Nothing here knows who is asking: a page is given no request and no user, so what is kept is the same for
// everyone.
import { createHash, randomInt } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { HttpError, describe } from '../errors.ts';
import type { Data } from '../data.ts';
import type { SiteHost, SiteMount } from '../index.ts';
import { urlPart, wellFormed } from '../schema.ts';
import { fileAt, fromOwnPage, readFolder, sendFile } from '../web.ts';
import { CLIENT } from './client.ts';
import type { Content } from './content.ts';
import { documentOf, draw, type Head } from './document.ts';
import { PLAIN, SOFT } from './fonts.ts';
import { el, escape, join, safeUrl } from './html.ts';
import { imageSize } from './images.ts';
import { Memo, type Sizes } from './markdown.ts';
import { DEFAULT_THEME, stylesheet, type SiteTheme } from './theme.ts';
import type { Answer, Scalar, Sending, StateSpec, Views } from './views.ts';

export type PageContext = {
  /** The `{name}` parts of the address. */
  params: Record<string, string>;
  /** The page's state, as the address has it. */
  state: Record<string, Scalar>;
  /** The server's time. Reading either keeps the page a minute at most. */
  readonly now: string;
  readonly today: string;
  /** The reply of `GET path`, an api that allows anyone. 404 gives the "not found" page. */
  api<T = any>(path: string): T;
  /** `value`, or the "not found" page. */
  found<T>(value: T | null | undefined): T;
  notFound(): never;
};

/** One address of a page with parameters, for the sitemap; with a `date`, also an entry of the feed. */
export type Listed = { params: Record<string, string>; title?: string; date?: string; summary?: string };

export type Page<D = any> = {
  /** `/recipes/{slug}`; a last part `{*slug}` takes all the rest, for content in folders. */
  path: string;
  state?: Record<string, StateSpec>;
  load?: (ctx: PageContext) => D;
  /** For the browser and search engines; not drawn. */
  title: string | ((data: D, ctx: PageContext) => string);
  about?: string | ((data: D, ctx: PageContext) => string);
  /** The picture a shared link shows. */
  image?: string | ((data: D, ctx: PageContext) => string | null | undefined);
  render: (data: D, ctx: PageContext) => Views;
  paths?: (ctx: PageContext) => readonly Listed[];
  /** `false` draws it for every request. */
  keep?: false;
};

export const page = <D>(one: Page<D>): Page<D> => one;

export type SiteOptions = {
  name: string;
  /** Where the site is, such as `https://example.com`. LAKON_SITE_URL, when set, is used instead. Without it there is no canonical link, sitemap or feed. */
  url?: string;
  lang?: string;
  theme?: SiteTheme;
  menu?: readonly { label: string; href: string }[];
  footer?: string;
  pages: readonly Page<any>[];
  content?: readonly Content<any>[];
  /** A folder of pictures and the like, served under `/files/`. */
  public?: string;
  /** No movement. */
  still?: boolean;
  /** How much memory kept pages may take. */
  cacheBytes?: number;
  /** The most that large pages may hold, in all, for readers who have not yet taken them. 128,000,000 as it is. */
  waitingBytes?: number;
};

type Reply = {
  status: number;
  type: string;
  bytes: Buffer;
  br?: Buffer;
  gzip?: Buffer;
  etag: string;
};
type Kept = Reply & {
  /** Each table read, with its version when it was. */
  reads: [string, number][];
  expires: number;
  generation: number;
  size: number;
};

class NotFound extends Error {}

const HTML = 'text/html; charset=utf-8';
const POLICY = (images: string) =>
  `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https:${images}; connect-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;

const hash = (text: string | Buffer): string => createHash('sha256').update(text).digest('base64url').slice(0, 16);

const reply = (status: number, type: string, text: string): Reply => {
  const bytes = Buffer.from(text);
  return { status, type, bytes, etag: `W/"${hash(bytes)}"` };
};

type Compiled = Page<any> & { segments: string[] };

function compile(pages: readonly Page<any>[]): Compiled[] {
  const shapes = new Set<string>();
  const compiled = pages.map((one) => {
    if (!/^(\/([A-Za-z0-9_.~-]+|\{[A-Za-z][A-Za-z0-9_]*\}))*(\/\{\*[A-Za-z][A-Za-z0-9_]*\})$|^(\/([A-Za-z0-9_.~-]+|\{[A-Za-z][A-Za-z0-9_]*\}))+$|^\/$/.test(one.path)) throw new Error(`Bad page path ${one.path}`);
    if (/^\/(_|(files|app)(\/|$))/.test(one.path)) throw new Error(`${one.path}: paths starting /_, /files and /app are reserved`);
    const shape = one.path.replace(/\{(\*?)[^}]*\}/g, '{$1}');
    if (shapes.has(shape)) throw new Error(`Two pages at ${shape}`);
    shapes.add(shape);
    return { ...one, segments: one.path.split('/').slice(1) };
  });
  // Words beat `{param}`, leftmost first.
  const rank = (one: Compiled) => one.segments.map((s) => (s.startsWith('{') ? '1' : '0')).join('');
  // Those that take the rest come last, the longer of them first.
  const rest = (one: Compiled) => Number(one.segments.at(-1)!.startsWith('{*'));
  return compiled.sort((a, b) => rest(a) - rest(b) || (a.segments.length - b.segments.length) * (rest(a) ? -1 : 1) || rank(a).localeCompare(rank(b)));
}

/** The address's state, as far as it makes sense; anything else is as the page starts. */
function readState(spec: Record<string, StateSpec>, search: string): Record<string, Scalar> {
  const given = new URLSearchParams(search);
  return Object.fromEntries(
    Object.entries(spec).map(([name, { default: start, choices }]) => {
      const long = given.get(name)?.slice(0, 200);
      // The cut may have fallen in the middle of a character.
      const text = long === undefined ? undefined : wellFormed(long);
      let value: Scalar = start;
      if (text === undefined) return [name, value];
      if (choices) value = choices.includes(text) ? text : text === '' && start !== null ? null : start;
      else if (typeof start === 'number') value = /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : start;
      else if (typeof start === 'boolean') value = text === 'true' ? true : text === 'false' ? false : start;
      else value = text === '' && start === null ? null : text;
      return [name, value];
    }),
  );
}

/** In dev mode only: reloads the browser when the server has restarted or its content has changed. */
const RELOAD = `(() => {
let was = new URL(document.currentScript.src).searchParams.get('v');
setInterval(async () => {
try {
const res = await fetch('/_site/version', { cache: 'no-store' });
const now = res.ok ? await res.text() : was;
if (was && now !== was) location.reload();
was = now;
} catch {}
}, 1000);
})();
`;

export function site(options: SiteOptions): SiteMount {
  return { mount: (host) => mount(options, host) };
}

function mount(options: SiteOptions, host: SiteHost) {
  const { name, lang = 'en', menu = [], footer, content = [] } = options;
  const theme = options.theme ?? DEFAULT_THEME;
  // The variable wins over what the site says of itself, so that a copy elsewhere, or `lakon dev`, can say otherwise.
  const given = process.env.LAKON_SITE_URL || options.url;
  // As `url` in the `site` block is checked, and no name, password or anything that would break out of a page.
  if (given && !(/^https?:\/\/[^\s\p{Cc}/?#@\\"'<>%]+\/?$/u.test(given) && URL.canParse(given))) {
    throw new Error(`The site's url is its origin, such as https://example.com, not ${JSON.stringify(given)}${process.env.LAKON_SITE_URL ? ' (from LAKON_SITE_URL)' : ''}`);
  }
  const origin = given?.replace(/\/$/, '');
  if (!origin) host.log('The site was not told its url (or LAKON_SITE_URL), so it has no canonical links, sitemap or feed');
  const pages = compile(options.pages);
  for (const item of menu) if (safeUrl(item.href) !== item.href) throw new Error(`Menu ${item.label}: not an address`);
  const fed = pages.some((one) => one.paths);
  for (const one of content) one.refresh(), one.all();

  // A count for each table, raised by the database itself on every change, whoever makes it. It starts at a
  // random number, so that counts made anew never pass for the old ones.
  const count = () =>
    host.write((run) => {
      run('CREATE TABLE IF NOT EXISTS lk_site_versions (name TEXT PRIMARY KEY, n INTEGER NOT NULL)');
      for (const table of host.tables) {
        run(`INSERT OR IGNORE INTO lk_site_versions (name, n) VALUES ('${table}', ${randomInt(2 ** 47)})`);
        for (const change of ['INSERT', 'UPDATE', 'DELETE']) {
          run(`CREATE TRIGGER IF NOT EXISTS "lk_v_${table}_${change}" AFTER ${change} ON "t_${table}" BEGIN UPDATE lk_site_versions SET n = n + 1 WHERE name = '${table}'; END`);
        }
      }
    });
  count();
  const versions = () => new Map(host.all<{ name: string; n: number }>('SELECT name, n FROM lk_site_versions').map((r) => [r.name, r.n]));
  /** A process of the same project without the site takes the counts away: then nothing kept can be trusted. */
  const counted = () => {
    if (host.all("SELECT 1 FROM sqlite_master WHERE name = 'lk_site_versions'").length) return;
    count();
    generation++;
  };

  const assets = new Map<string, Reply>();
  const asset = (ending: string, type: string, text: string) => {
    const path = `/_site/site-${hash(text)}.${ending}`;
    assets.set(path, reply(200, type, text));
    return path;
  };
  // Round themes get the round face, the others the drawn one.
  const face = theme.shape.card >= 20 ? SOFT : PLAIN;
  const files = options.public ? readFolder(options.public, '/files/') : undefined;
  const served = face.files.map(({ range, data }) => {
    const bytes = Buffer.from(data, 'base64');
    const url = `/_site/site-${hash(bytes)}.woff2`;
    assets.set(url, { status: 200, type: 'font/woff2', bytes, etag: `W/"${hash(bytes)}"` });
    return { range, url };
  });
  const css = stylesheet(theme, options.still, { ...face, files: served });
  // A logo of the site's own is its mark and its icon.
  const logo = ['/files/logo.svg', '/files/logo.png'].find((url) => files && fileAt(files, url));
  const mark = String.fromCodePoint(name.trim().codePointAt(0) ?? 83).toUpperCase();
  const accent = theme.scheme === 'dark' ? theme.dark : theme.light;
  const head = {
    lang,
    name,
    feed: Boolean(origin) && fed,
    css: asset('css', 'text/css; charset=utf-8', css),
    font: served[0]!.url,
    js: asset('js', 'text/javascript; charset=utf-8', CLIENT),
    icon: logo ?? asset(
      'svg',
      'image/svg+xml',
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="${accent.fill}"/><text x="16" y="22.5" font-family="system-ui,sans-serif" font-size="18" font-weight="800" text-anchor="middle" fill="${accent.onFill}">${escape(mark)}</text></svg>`,
    ),
  };
  const boot = randomInt(2 ** 47);
  const reload = host.dev ? asset('js', 'text/javascript; charset=utf-8', RELOAD) : undefined;
  const policy = POLICY(host.dev ? ' http://localhost:* http://127.0.0.1:*' : '');
  const measured = new Map<string, ReturnType<Sizes>>();
  /** The sizes of the public pictures, read from their own bytes once. */
  const sizes: Sizes = (url) => {
    const file = files && fileAt(files, url);
    if (!file) return undefined;
    if (!measured.has(url)) measured.set(url, imageSize(file.bytes));
    return measured.get(url);
  };

  const shell = (more: Partial<Head> & { title: string }, current: string, main: Parameters<typeof documentOf>[2], aside = false) =>
    documentOf({ ...head, reload: reload && `${reload}?v=${boot}.${generation}`, ...more }, { menu, footer, current, aside }, main);
  const complaint = (status: number, title: string, line: string): Reply =>
    reply(status, HTML, shell({ title, hide: true }, '', el('header', { class: 'hero' }, el('h1', null, title), el('p', { class: 'lead' }, line), el('div', { class: 'row' }, el('a', { class: 'button', href: '/' }, 'Go to the front page')))));
  const missing = () => complaint(404, 'Page not found', 'There is nothing at this address. It may have moved, or never been.');
  const failed = (status = 500) => complaint(status, 'Something went wrong', status === 503 ? 'The server is busy. Try again in a moment.' : 'The fault is on our side, not yours. Try again in a moment.');

  const kept = new Map<string, Kept>();
  // A quarter of the budget is for Markdown already read, the rest for pages.
  const budget = options.cacheBytes ?? 32_000_000;
  const memo = new Memo(budget >> 2);
  const limit = budget - (budget >> 2);
  const told = new Set<string>();
  let since = 0;
  /**
   * Once each an hour, so that one bad row does not fill the log. Lines that differ only in a stored value are
   * one, or a stranger could use up the hundred and silence the rest.
   */
  const warn = (line: string) => {
    if (host.clock() - since >= 3_600_000) told.clear(), (since = host.clock());
    const kind = line.replace(/"(\\.|[^"\\])*"|-?\d[\d.e+]*/g, '_');
    if (told.size > 100 || told.has(kind)) return;
    told.add(kind);
    host.log(told.size > 100 ? 'More is being left out of pages than is listed here: nothing further is said for an hour' : line);
  };
  let held = 0;
  /** Raised when content changes, which makes every kept page old. */
  let generation = 0;
  let looked = 0;
  const drop = (key: string) => {
    const old = kept.get(key);
    if (old) (held -= old.size), kept.delete(key);
  };

  /** A context that notes which tables are read, and whether the time is. */
  function context(data: Data, params: Record<string, string>, state: Record<string, Scalar>) {
    const reads = new Set<string>();
    const used = { now: false, today: false };
    const no = (): never => {
      throw new Error('A page cannot change data');
    };
    const tracked: Data = {
      get now() {
        used.now = true;
        return data.now;
      },
      get today() {
        used.today = true;
        return data.today;
      },
      list: (table) => (reads.add(table.name), data.list(table)),
      get: (table, id) => (reads.add(table.name), data.get(table, id)),
      load: (table, id) => (reads.add(table.name), data.load(table, id)),
      add: no,
      set: no,
      remove: no,
      run: no,
    };
    const notFound = (): never => {
      throw new NotFound();
    };
    const ctx: PageContext = {
      params,
      state,
      get now() {
        return tracked.now;
      },
      get today() {
        return tracked.today;
      },
      api: <T>(path: string) => host.api(path, tracked) as T,
      found: <T>(value: T | null | undefined) => value ?? notFound(),
      notFound,
    };
    return { ctx, reads, used };
  }

  /** Draws in one read transaction, and keeps what was drawn for as long as it stays true. */
  function produce(key: string, keep: boolean, params: Record<string, string>, state: Record<string, Scalar>, make: (ctx: PageContext) => Reply): Reply {
    const now = host.clock();
    counted();
    const found = kept.get(key);
    if (found) {
      const current = found.reads.length ? versions() : undefined;
      if (found.generation === generation && now < found.expires && found.reads.every(([table, n]) => current!.get(table) === n)) {
        kept.delete(key);
        kept.set(key, found);
        return found;
      }
      drop(key);
    }
    return host.read((data) => {
      const { ctx, reads, used } = context(data, params, state);
      const made = make(ctx) as Kept;
      if (!keep) return made;
      let expires = Infinity;
      if (used.now || used.today) expires = now + 60_000;
      if (used.today) expires = Math.min(expires, new Date(now).setHours(24, 0, 0, 0));
      const current = versions();
      const entry = Object.assign(made, { reads: [...reads].map((t): [string, number] => [t, current.get(t)!]), expires, generation, size: made.bytes.length * 2 + key.length });
      if (entry.size <= limit / 4) {
        kept.set(key, entry);
        held += entry.size;
        for (const oldest of kept.keys()) {
          if (held <= limit) break;
          drop(oldest);
        }
      }
      return entry;
    });
  }

  /**
   * Runs with the generated code's helpers told that a page is being drawn: a value they cannot draw is then
   * left out, not refused.
   */
  function asPage<T>(tell: (line: string) => void, work: () => T): T {
    const PAGE = Symbol.for('lakon.page');
    const on = globalThis as { [PAGE]?: (line: string) => void };
    const before = on[PAGE];
    on[PAGE] = tell;
    try {
      return work();
    } finally {
      on[PAGE] = before;
    }
  }

  function drawPage(one: Compiled, path: string, values: Record<string, Scalar>, ctx: PageContext, answer?: Answer, status = 200): Reply & { sends: Map<string, Sending> } {
    /** In dev, what was left out is said on the page too, and logged every time. */
    const notes = new Set<string>();
    const tell = (line: string) => {
      if (!host.dev) return warn(line);
      host.log(line);
      if (notes.size < 20) notes.add(line);
    };
    return asPage(tell, () => drawn(one, path, values, ctx, tell, notes, answer, status));
  }

  function drawn(one: Compiled, path: string, values: Record<string, Scalar>, ctx: PageContext, tell: (line: string) => void, notes: Set<string>, answer?: Answer, status = 200): Reply & { sends: Map<string, Sending> } {
    const lost = (error: unknown) => {
      if (error instanceof HttpError || error instanceof NotFound || host.isBusy(error)) throw error;
      tell(`A part of ${one.path} could not be drawn and is left out: ${describe(error, host.dev)}`);
      return null;
    };
    const data = one.load?.(ctx);
    const text = <T>(value: T | ((data: unknown, ctx: PageContext) => T) | undefined): T | undefined =>
      typeof value === 'function' ? (value as (data: unknown, ctx: PageContext) => T)(data, ctx) : value;
    const title = text(one.title) ?? name;
    const picture = safeUrl(text(one.image));
    const { main: made, aside, sends } = draw(one.render(data, ctx), { path, title, spec: one.state ?? {}, values, sizes, memo, warn: tell, lost, answer });
    const main = notes.size ? join(made, [...notes].map((line) => el('p', { class: 'note', role: 'alert' }, line.split('\n')[0]))) : made;
    const canonical = origin ? origin + path : undefined;
    const image = picture && (picture.startsWith('/') ? origin && origin + picture : picture);
    return Object.assign(reply(status, HTML, shell({ title, about: text(one.about), canonical, image: image || undefined }, path, main, aside)), { sends });
  }

  /** Every address there is to list: pages without parameters, and what the others say they have. */
  function listed(ctx: PageContext): (Listed & { path: string })[] {
    return pages.flatMap((one) => {
      if (!one.segments.some((s) => s.startsWith('{'))) return [{ path: one.path, params: {} }];
      // One page's list, or one entry of it, never takes the others with it.
      const skip = (why: string): [] => {
        warn(`The addresses of ${one.path} are not all listed: ${why}`);
        return [];
      };
      const own = (entry: Listed): (Listed & { path: string })[] => {
        let whole = true;
        const path = one.path.replace(/\{(\*?)([^}]*)\}/g, (_, rest: string, key: string) => {
          const value = String(entry.params[key] ?? '');
          const parts = rest ? value.split('/') : [value];
          // These a browser would not ask for as they are written.
          if (parts.some((part) => part === '' || part === '.' || part === '..')) whole = false;
          return parts.map(urlPart).join('/');
        });
        return whole ? [{ ...entry, path }] : skip('a value cannot be part of an address');
      };
      try {
        return asPage(warn, () => one.paths?.(ctx) ?? []).flatMap((entry) => {
          try {
            return own(entry);
          } catch (error) {
            return skip(describe(error));
          }
        });
      } catch (error) {
        if (host.isBusy(error)) throw error;
        return skip(describe(error));
      }
    });
  }

  /** For programs that read a site: its pages, by name. */
  const llms = (ctx: PageContext) => {
    const plain = (text: string) => text.replace(/[\s\[\]]+/g, ' ').trim();
    const lines = listed(ctx).map((one) => {
      const own = pages.find((page) => page.path === one.path);
      const title = one.title ?? (typeof own?.title === 'string' ? own.title : (menu.find((item) => item.href === one.path)?.label ?? one.path));
      const url = `${origin ?? ''}${one.path}`.replace(/\(/g, '%28').replace(/\)/g, '%29');
      return `- [${plain(title)}](${url})${one.summary ? `: ${plain(one.summary)}` : ''}`;
    });
    return reply(200, 'text/plain; charset=utf-8', `# ${plain(name)}\n${footer ? `\n> ${plain(footer)}\n` : ''}\n## Pages\n\n${lines.join('\n')}\n`);
  };

  const sitemap = (ctx: PageContext) =>
    reply(200, 'application/xml; charset=utf-8', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${listed(ctx).map((one) => `<url><loc>${escape(origin + one.path)}</loc></url>`).join('')}</urlset>`);

  /** Readers draw a description as HTML, so the words are escaped for that, and then for the XML. */
  const words = (text: string) => escape(escape(text));

  const feed = (ctx: PageContext) => {
    const entries = listed(ctx)
      .filter((one) => one.date && !Number.isNaN(Date.parse(one.date)))
      .sort((a, b) => Date.parse(b.date!) - Date.parse(a.date!))
      .slice(0, 50);
    const items = entries.map((one) => {
      const link = escape(origin + one.path);
      return `<item><title>${escape(one.title ?? name)}</title><link>${link}</link><guid>${link}</guid><pubDate>${new Date(one.date!).toUTCString()}</pubDate><description>${words(one.summary ?? '')}</description></item>`;
    });
    return reply(200, 'application/rss+xml; charset=utf-8', `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>${escape(name)}</title><link>${escape(origin!)}/</link><description>${words(footer ?? name)}</description>${items.join('')}</channel></rss>`);
  };

  const robots = reply(200, 'text/plain; charset=utf-8', `User-agent: *\nAllow: /\n${origin ? `Sitemap: ${origin}/sitemap.xml\n` : ''}`);

  /** Bytes of large answers that their readers have not yet taken. */
  let waiting = 0;

  /**
   * Counts an answer until its reader has it, and drops a reader who takes nothing for a minute. False when
   * too much is held already: many slow readers of a large page would otherwise take all the memory there is.
   */
  function hold(response: ServerResponse, size: number): boolean {
    if (size <= 65_536) return true;
    if (waiting && waiting + size > (options.waitingBytes ?? 128_000_000)) return false;
    waiting += size;
    response.once('close', () => (waiting -= size));
    response.setTimeout(60_000, () => response.destroy());
    return true;
  }

  function send(request: IncomingMessage, response: ServerResponse, made: Reply, cache: string): true {
    response.setHeader('cache-control', cache);
    response.setHeader('content-type', made.type);
    if (made.type === HTML) {
      response.setHeader('content-security-policy', policy);
      response.setHeader('x-frame-options', 'DENY');
      response.setHeader('referrer-policy', 'same-origin');
      response.setHeader('cross-origin-opener-policy', 'same-origin');
    }
    const accepts = request.headers['accept-encoding'] ?? '';
    // A font is compressed already.
    const encoding = made.bytes.length <= 1024 || made.type.startsWith('font/') ? undefined : /\bbr\b/.test(String(accepts)) ? 'br' : /\bgzip\b/.test(String(accepts)) ? 'gzip' : undefined;
    // Added to what `cors` has put there.
    response.appendHeader('vary', 'accept-encoding');
    response.setHeader('etag', made.etag);
    if (made.status === 200 && request.headers['if-none-match'] === made.etag) {
      response.writeHead(304);
      response.end();
    } else {
      let bytes = made.bytes;
      if (encoding === 'br') bytes = made.br ??= brotliCompressSync(made.bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
      if (encoding === 'gzip') bytes = made.gzip ??= gzipSync(made.bytes);
      if (!hold(response, request.method === 'HEAD' ? 0 : bytes.length)) {
        response.removeHeader('etag');
        response.setHeader('content-type', 'text/plain; charset=utf-8');
        response.setHeader('cache-control', 'no-store');
        response.setHeader('retry-after', '5');
        response.writeHead(503);
        response.end('The server is busy. Try again in a moment.');
        request.resume();
        return true;
      }
      if (encoding) response.setHeader('content-encoding', encoding);
      response.setHeader('content-length', bytes.length);
      response.writeHead(made.status);
      response.end(request.method === 'HEAD' ? undefined : bytes);
    }
    request.resume();
    return true;
  }

  function match(pathname: string): { found: Compiled; params: Record<string, string>; path: string } | undefined {
    let segments: string[];
    try {
      segments = pathname.split('/').slice(1).map(decodeURIComponent);
    } catch {
      return undefined;
    }
    for (const one of pages) {
      const rest = one.segments.at(-1)!.startsWith('{*');
      if (rest ? segments.length < one.segments.length : one.segments.length !== segments.length) continue;
      const params: [string, string][] = [];
      const fits = one.segments.every((part, i) => {
        if (!part.startsWith('{')) return part === segments[i];
        if (!part.startsWith('{*')) {
          params.push([part.slice(1, -1), segments[i]!]);
          return segments[i] !== '';
        }
        // A `/` that was written `%2F` is not one of the address's.
        const taken = segments.slice(i);
        params.push([part.slice(2, -1), taken.join('/')]);
        return taken.every((s) => s !== '' && !s.includes('/'));
      });
      if (fits) return { found: one, params: Object.fromEntries(params), path: `/${segments.map(encodeURIComponent).join('/')}` };
    }
    return undefined;
  }

  /** What to answer when drawing, or a call, has failed. */
  function broken(request: IncomingMessage, response: ServerResponse, error: unknown): true {
    if (error instanceof NotFound || (error instanceof HttpError && (error.status === 404 || error.status === 400))) {
      return send(request, response, missing(), 'no-store');
    }
    // An api the page loads refused, and said why.
    if (error instanceof HttpError && error.status < 500) return send(request, response, complaint(error.status, 'Not available', error.message), 'no-store');
    const busy = host.isBusy(error);
    if (busy) response.setHeader('retry-after', '1');
    else host.log(`${request.method} ${request.url}: ${describe(error, true)}`);
    return send(request, response, failed(busy ? 503 : 500), 'no-store');
  }

  /**
   * A form posted without the script. It does what the script does, as a caller nobody knows: the page at this
   * address says what the form sends, and the answer comes back on that page. Nothing but the form's key is
   * ever put in the address.
   */
  async function posted(request: IncomingMessage, response: ServerResponse, at: NonNullable<ReturnType<typeof match>>, search: string): Promise<true> {
    const refuse = (status: number, title: string, line: string) => send(request, response, complaint(status, title, line), 'no-store');
    try {
      // Another site's page can post a form here; the browser says where it was.
      if (!fromOwnPage(request)) {
        // Nothing of it is read.
        response.setHeader('connection', 'close');
        return refuse(403, 'Not sent', 'This did not come from a page of this site.');
      }
      let fields: URLSearchParams;
      try {
        fields = await host.form(request);
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        response.setHeader('connection', 'close');
        return refuse(error.status, 'Not sent', error.message);
      }
      const key = fields.get('_send') ?? '';
      const spec = at.found.state ?? {};
      const state = readState(spec, search);
      const again = (answer: Answer | undefined, status: number) => host.read((data) => drawPage(at.found, at.path, state, context(data, at.params, state).ctx, answer, status));
      // Looked up in the kept page, so that posting costs no more than reading until the limit has been asked.
      const shown = produce(JSON.stringify([at.path, state]), at.found.keep !== false, at.params, state, (ctx) => drawPage(at.found, at.path, state, ctx)) as ReturnType<typeof drawPage>;
      const action = shown.sends.get(key);
      if (!action) return refuse(400, 'Not sent', 'The page has changed since it was opened. Open it again and retry.');

      const body: Record<string, unknown> = { ...action.body };
      const typed: Record<string, string> = {};
      for (const [field, type] of Object.entries(action.types)) {
        const value = fields.get(field);
        if (value !== null) typed[field] = value.replace(/\r\n/g, '\n');
        if (type === 'bool') body[field] = value === 'on' || value === 'true';
        else if (value) body[field] = (type === 'number' || type === 'money') && /^-?(\d+(\.\d+)?|\.\d+)$/.test(value) ? Number(value) : typed[field];
      }
      // Settled before anything is saved. A header holds plain letters only.
      const quoting = action.toast?.some((part) => typeof part !== 'string');
      let to = action.go === undefined ? null : safeUrl(action.go);
      if (!to && !quoting) {
        const query = new URLSearchParams(search);
        query.delete('_sent');
        if (action.toast) query.set('_sent', key);
        to = `${at.path}${query.size ? `?${query}` : ''}`;
      }
      to &&= wellFormed(to).replace(/[^\x21-\x7e]+/g, encodeURIComponent);
      let result: unknown;
      try {
        result = await host.post(request, response, action.send, body);
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        // Too many: nothing is drawn for one who is asking too often.
        if (error.status === 429) return refuse(429, 'Not sent', error.message);
        const wrong = Object.fromEntries(Object.entries(error.fields ?? {}).map(([name, message]) => [name.split('.')[0]!, String(message)]));
        const message = Object.keys(wrong).some((name) => Object.hasOwn(action.types, name)) ? 'Check the form' : error.message;
        return send(request, response, again({ key, message, failed: { fields: wrong, typed } }, error.status), 'no-store');
      }
      if (!to) {
        // A thank-you that quotes the reply cannot be carried by an address, so it is drawn now.
        const reply_ = result as Record<string, unknown> | null | undefined;
        const message = action.toast!.map((part) => (typeof part === 'string' ? part : String(reply_?.[part.from] ?? ''))).join('');
        return send(request, response, again({ key, message }, 200), 'no-store');
      }
      response.setHeader('location', to);
      response.setHeader('cache-control', 'no-store');
      response.writeHead(303);
      response.end();
      return true;
    } catch (error) {
      return broken(request, response, error);
    }
  }

  /** The page with what this button or form says, once it was sent, written by it. */
  function saying(page: ReturnType<typeof drawPage> & { said?: Map<string, Reply> }, key: string): Reply {
    const toast = page.sends.get(key)?.toast?.filter((part) => typeof part === 'string').join('');
    if (!toast) return page;
    // Kept with the page it is written into, so that asking again costs what the page itself does.
    const made = (page.said ??= new Map());
    let found = made.get(key);
    if (found) return found;
    // The key is one of the page's own, so it is safe in a pattern.
    const beside = new RegExp(`(name="_send" value="${key}"[\\s\\S]*?<(?:span|p) class="said" role="status">)`, 'g');
    found = reply(page.status, page.type, page.bytes.toString().replace(beside, (_, before: string) => before + escape(toast)));
    // A few: a page with more buttons than this that say something writes the rest each time.
    if (made.size < 8) made.set(key, found);
    return found;
  }

  /** Answers any address: what no page has is "not found". */
  return function serve(request: IncomingMessage, response: ServerResponse, pathname: string, search: string): boolean | Promise<boolean> {
    const reading = request.method === 'GET' || request.method === 'HEAD';
    const at = match(pathname);

    if (!reading) {
      if (!at) return false;
      if (request.method === 'POST' && /^application\/x-www-form-urlencoded\s*(;|$)/i.test(request.headers['content-type'] ?? '')) return posted(request, response, at, search);
      response.setHeader('allow', 'GET, HEAD, POST');
      return send(request, response, complaint(405, 'This needs JavaScript', 'The form could not be sent: the page’s script did not run. Turn JavaScript on, or try again.'), 'no-store');
    }
    try {
      if (host.dev && content.length && Math.abs(host.clock() - looked) >= 300) {
        looked = host.clock();
        for (const one of content) if (one.refresh()) generation++;
      }
      if (host.dev && pathname === '/_site/version') return send(request, response, reply(200, 'text/plain; charset=utf-8', `${boot}.${generation}`), 'no-store');
      // Some browsers ask for this whatever icon the page names.
      const favicon = pathname === '/favicon.ico';
      const wanted = favicon ? head.icon : pathname;
      const hashed = assets.get(wanted);
      if (hashed) return send(request, response, hashed, favicon ? 'no-cache' : 'public, max-age=31536000, immutable');
      const file = files && fileAt(files, wanted);
      if (file) {
        // A drawing opened on its own must not run anything.
        response.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
        sendFile(request, response, file);
        return true;
      }
      if (pathname === '/robots.txt') return send(request, response, robots, 'no-cache');
      if (pathname === '/llms.txt') return send(request, response, produce(pathname, true, {}, {}, llms), 'no-cache');
      if (origin && (pathname === '/sitemap.xml' || (pathname === '/feed.xml' && fed))) {
        return send(request, response, produce(pathname, true, {}, {}, pathname === '/sitemap.xml' ? sitemap : feed), 'no-cache');
      }
      if (!at) return send(request, response, missing(), 'no-store');
      const { found, params, path } = at;
      const state = readState(found.state ?? {}, search);
      const sent = new URLSearchParams(search).get('_sent');
      if (sent !== null) {
        // Says what a form sent without the script says; the address gives only which. It is written into the
        // kept page, so that asking again and again draws nothing.
        const shown = produce(JSON.stringify([path, state]), found.keep !== false, params, state, (ctx) => drawPage(found, path, state, ctx)) as ReturnType<typeof drawPage>;
        return send(request, response, saying(shown, sent.slice(0, 20)), 'no-store');
      }
      const key = JSON.stringify([path, state]);
      return send(request, response, produce(key, found.keep !== false, params, state, (ctx) => drawPage(found, path, state, ctx)), 'no-cache');
    } catch (error) {
      return broken(request, response, error);
    }
  };
}
