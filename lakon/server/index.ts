// The Lakon server runtime.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { bearer, cameThroughProxy, devHeaders, isLoopback, network, secretFrom, type Authenticate, type Identity } from './auth.ts';
import { Db, isBusy } from './db.ts';
import { Store, type Data, type Table } from './data.ts';
import { HttpError, describe, toJson } from './errors.ts';
import { Engine, within, type Flow, type SendEmail } from './flows.ts';
import { Mailer } from './mailer.ts';
import { httpsTransport, webhookEmail, type Transport } from './outbound.ts';
import { checkRoute, route, type Context, type Route } from './route.ts';
import { holdsPassword, holdsPhoto, parseInputs, Schema, t, wellFormed } from './schema.ts';
import { Photo, photoLink, PHOTO_PATH, pictures, SMALL_BODY, StoredPhoto, Upload, uploadGate } from './photos.ts';
import { Accounts, checkUsers, dropLegacy, dropPasswords, indexUsers, revokeTokens, TOKEN_LIFE, who, type Session, type SignedIn, type Users } from './signin.ts';
import { Busy, Password } from './password.ts';
import { keptSecret } from './secret.ts';
import { markLive, seedCommand } from './seed.ts';
import { visitors } from './visitor.ts';
import { API, APP_BASE, cookieToken, fromOwnPage, fromWebApp, failureLimit, openWriteLimit, fileAt, readFolder, sendFile, setCookie, webApp, type OpenWrites } from './web.ts';

export { issueToken, verifyToken, type Authenticate, type Identity } from './auth.ts';
export { table, type Data, type NewRow, type Row, type Table } from './data.ts';
export { HttpError } from './errors.ts';
export type { Photo } from './photos.ts';
export { flow, type Email, type Flow, type SendEmail, type Step, type Steps } from './flows.ts';
export { route, type Allow, type Context, type Route } from './route.ts';
export { t, Schema, roundMoney, urlPart, wellFormed, type Values } from './schema.ts';
export { webhookEmail, type Transport, type Webhook } from './outbound.ts';
export { seed, seedCommand } from './seed.ts';
export { addUser, addUserCommand, type SignedIn, type Users } from './signin.ts';
export type { OpenWrites, Rate } from './web.ts';

/**
 * What a site is given of the server. Nothing here is imported from `site/`, so a server without one does not
 * need that folder.
 */
export type SiteHost = {
  tables: string[];
  dev: boolean;
  clock: () => number;
  log: (line: string) => void;
  /** One read transaction. */
  read<T>(work: (data: Data) => T): T;
  /** One write transaction, for the site's own bookkeeping. */
  write(work: (run: (sql: string) => void) => void): void;
  all<T>(sql: string): T[];
  /** The reply of `GET path`, an api that allows anyone, as it is on the wire. Inside `read`. */
  api(path: string, data: Data): unknown;
  /** The fields of a form posted by a browser without the script. */
  form(request: IncomingMessage): Promise<URLSearchParams>;
  /**
   * `POST path`, an api that allows anyone, for a caller nobody knows, with the same limit, checks and
   * transaction as any call. Throws what it refuses with.
   */
  post(request: IncomingMessage, response: ServerResponse, path: string, body: Record<string, unknown>): Promise<unknown>;
  isBusy(error: unknown): boolean;
};
export type SiteMount = {
  mount(host: SiteHost): (request: IncomingMessage, response: ServerResponse, pathname: string, search: string) => boolean | Promise<boolean>;
};

export type Config = {
  /** SQLite file. */
  db: string;
  tables?: Table<any>[];
  routes?: Route[];
  flows?: Flow<any>[];
  /** Default: bearer tokens signed with LAKON_SECRET. `{ dev: true }` trusts x-user and x-role on 127.0.0.1 only. */
  auth?: Authenticate | { secret?: string } | { dev: true };
  host?: string;
  port?: number;
  /** Origins allowed to call from a browser. Default: none. */
  cors?: string[];
  /** A folder with the web app's build, to serve beside the API. `serve` finds `server/web` by itself. */
  web?: string;
  /** A folder of pictures and the like, served under `/files/`, where there is no site to serve them. */
  files?: string;
  /** Public pages, made by `site()` from `site/index.ts`. They then have `/`, and the web app `/app`. */
  site?: SiteMount;
  /** Limits on what `allow anyone` lets a caller not signed in change; `false` for none. */
  openWrites?: OpenWrites | false;
  bodyLimit?: number;
  /**
   * Default: the webhook in LAKON_EMAIL_WEBHOOK_URL and LAKON_EMAIL_WEBHOOK_KEY; without those the message is
   * logged and kept in an outbox table, and nothing is sent.
   */
  sendEmail?: SendEmail;
  /** Who can sign in with an emailed code. Their role is read from their row on every request. */
  users?: Users;
  /** Behind a reverse proxy: take the caller's address from x-forwarded-for. Also LAKON_TRUST_PROXY=1. */
  trustProxy?: boolean;
  /** For tests: with `users`, dev mode believes x-user and x-role only if this is set. */
  devHeaders?: boolean;
  /** How long a request body may take to arrive. */
  bodyMs?: number;
  /** How long a body with a photo may take to arrive. */
  uploadMs?: number;
  /** The most that pictures may hold, in all, for readers who have not yet taken them. */
  pictureWaitingBytes?: number;
  /** Sign-in codes are sent after a random delay of up to this. */
  sendDelayMs?: number;
  transport?: Transport;
  clock?: () => number;
  log?: (line: string) => void;
  /** How often to look for due work; 0 means only `tick()` runs flows. */
  pollMs?: number;
  leaseMs?: number;
  backoffMs?: number;
  timeoutMs?: number;
  /** How long to wait for another writer; requests give up after at most 500 ms of it. */
  busyMs?: number;
  /** Days that finished runs, their steps and the outbox are kept. `Infinity` keeps them. */
  keepDays?: number;
};

export type RunInfo = { id: string; flow: string; status: string; error: string | null; created: number; updated: number };
export type StepInfo = { step: string; kind: string; status: string; attempts: number; error: string | null };
export type Sent = { key: string; recipient: string; subject: string; body: string; created: number };

export type App = {
  listen(port?: number): Promise<{ port: number; url: string }>;
  /** Runs every flow step that is due. */
  tick(): Promise<void>;
  /** One transaction outside a request, for seeding and scripts. */
  data<T>(work: (data: Data) => T): T;
  runs(): RunInfo[];
  steps(run: string): StepInfo[];
  outbox(): Sent[];
  /** Signs a person out everywhere. */
  revokeTokens(user: string): void;
  close(): Promise<void>;
};

/** `photos`: how many of its inputs are pictures. */
type Compiled = Route & { segments: string[]; photos: number };

const holdsPictures = (config: Config): boolean =>
  (config.tables ?? []).some((table) => Object.values(table.shape).some(holdsPhoto)) || (config.routes ?? []).some((route) => Object.values(route.input ?? {}).some(holdsPhoto));
/** What the built-in routes need beyond a handler's context. */
type Meta = { address: string; session: Session | null; send?: { to: string | null; code: string }; web?: boolean; token?: string; gone?: AbortSignal };
type Ask = { id: string; run: string; step: string; role: string; question: string; answer: string | null; flow: string; status: string; created: number };

/** Literal segments beat `{param}`, leftmost first. Lengths are kept apart so the order is consistent. */
const bySpecificity = (a: Compiled, b: Compiled): number => {
  if (a.segments.length !== b.segments.length) return a.segments.length - b.segments.length;
  for (let i = 0; i < a.segments.length; i++) {
    const difference = Number(a.segments[i]!.startsWith('{')) - Number(b.segments[i]!.startsWith('{'));
    if (difference) return difference;
  }
  return 0;
};

function matchPath(route: Compiled, segments: string[]): Record<string, string> | null {
  if (route.segments.length !== segments.length) return null;
  const params: [string, string][] = [];
  for (const [index, part] of route.segments.entries()) {
    const value = segments[index]!;
    if (part.startsWith('{')) {
      if (!value) return null;
      params.push([part.slice(1, -1), value]);
    } else if (part !== value) return null;
  }
  return Object.fromEntries(params);
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    throw new HttpError(400, 'The address is not correctly encoded');
  }
}

function readQuery(text: string, route: Route): Record<string, unknown> {
  const found = new Map<string, string[]>();
  for (const pair of text.split('&')) {
    if (!pair) continue;
    const equals = pair.indexOf('=');
    const [key, value] = (equals < 0 ? [pair, ''] : [pair.slice(0, equals), pair.slice(equals + 1)]).map((part) =>
      decode(part.replace(/\+/g, ' ')),
    ) as [string, string];
    const values = found.get(key);
    if (values) values.push(value);
    else found.set(key, [value]);
  }
  return Object.fromEntries(
    [...found].map(([key, values]) => {
      const list = Object.hasOwn(route.input, key) && route.input[key]!.kind === 'list';
      if (!list && values.length > 1) throw new HttpError(400, 'Invalid input', Object.fromEntries([[key, 'Given more than once']]));
      return [key, list ? values : values[0]];
    }),
  );
}

function readBody(request: IncomingMessage, limit: number, ms: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    const refuse = (status: number, message: string) => {
      clearTimeout(timer);
      request.removeAllListeners('data');
      request.resume();
      reject(new HttpError(status, message));
    };
    const tooLarge = () => refuse(413, 'The request is too large');
    if (Number(request.headers['content-length']) > limit) return tooLarge();
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) tooLarge();
      else chunks.push(chunk);
    });
    timer = setTimeout(() => refuse(408, 'The request took too long to arrive'), ms);
    request.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });
    request.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    request.on('aborted', () => refuse(400, 'The request was cut off'));
  });
}

/** `always` also asks an empty body to say it is JSON. */
async function readJson(request: IncomingMessage, limit: number, ms: number, always: boolean, sized?: (bytes: number) => void): Promise<Record<string, unknown>> {
  const bytes = await readBody(request, limit, ms);
  sized?.(bytes.length);
  if (!bytes.length && !always) return {};
  // Browsers cannot send this type cross-site without permission.
  if (!/^application\/json\s*(;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new HttpError(400, 'Send JSON with content-type application/json');
  }
  if (!bytes.length) return {};
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new HttpError(400, 'The body is not valid JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HttpError(400, 'The body must be a JSON object');
  return value as Record<string, unknown>;
}

export function createApp(config: Config): App {
  return build(config);
}

/** `kept` reads or makes the secret where none is given: `serve` has one, tests and embedders do not. */
function build(config: Config, kept?: () => string, nobody = false): App {
  const clock = config.clock ?? Date.now;
  const log = config.log ?? ((line: string) => console.error(line));
  const dev = typeof config.auth === 'object' && 'dev' in config.auth && config.auth.dev === true;
  if (dev && process.env.NODE_ENV === 'production') throw new Error('Dev mode refuses to start with NODE_ENV=production');
  if (dev && config.host && config.host !== '127.0.0.1') throw new Error('Dev mode only binds to 127.0.0.1');
  const { users } = config;
  const given = (config.auth as { secret?: string } | undefined)?.secret;
  if (users && typeof config.auth === 'function') throw new Error('With "users", Lakon signs people in: remove the custom authenticate');
  // In dev mode without LAKON_SECRET, sign-ins last until the server stops.
  const secret = !users ? '' : dev && !(given ?? process.env.LAKON_SECRET) ? randomBytes(32).toString('hex') : secretFrom(given ?? process.env.LAKON_SECRET ?? kept?.());
  const believesHeaders = dev && (!users || config.devHeaders === true);
  const authenticate: Authenticate = dev
    ? believesHeaders ? devHeaders : () => null
    : typeof config.auth === 'function'
      ? config.auth
      : users || nobody
        ? () => null
        : bearer(given, clock);
  const transport = config.transport ?? httpsTransport;
  const timeoutMs = config.timeoutMs ?? 10_000;
  const hook = { url: process.env.LAKON_EMAIL_WEBHOOK_URL, key: process.env.LAKON_EMAIL_WEBHOOK_KEY };
  if (!config.sendEmail && Boolean(hook.url) !== Boolean(hook.key)) {
    throw new Error('Set both LAKON_EMAIL_WEBHOOK_URL and LAKON_EMAIL_WEBHOOK_KEY, or neither');
  }
  const sender =
    config.sendEmail ?? (hook.url && hook.key ? webhookEmail({ url: hook.url, key: hook.key, transport, timeoutMs }) : undefined);
  if (users && !users.username && !sender && !dev) {
    throw new Error(
      'Sign-in codes need a way to send email: set LAKON_EMAIL_WEBHOOK_URL and LAKON_EMAIL_WEBHOOK_KEY ' +
        '(or pass sendEmail). To try the app on your own computer, --dev prints the codes in the terminal; ' +
        'never use --dev on a server',
    );
  }
  const trustProxy = config.trustProxy ?? process.env.LAKON_TRUST_PROXY === '1';
  const host = config.host ?? '127.0.0.1';
  const bodyLimit = config.bodyLimit ?? 1_000_000;
  const origins = new Set(config.cors ?? []);
  const pollMs = config.pollMs ?? 1000;
  const bodyMs = config.bodyMs ?? 15_000;
  const uploadMs = config.uploadMs ?? 60_000;
  const sendDelayMs = config.sendDelayMs ?? 500;

  const page = config.web === undefined ? undefined : webApp(config.web, config.site ? APP_BASE : '/');
  // A site serves its own; an app's are served here, to anyone who asks.
  const files = !config.site && config.files !== undefined && existsSync(config.files) ? readFolder(config.files, '/files/') : undefined;
  if (config.site && page?.(`${APP_BASE}index.html`)?.bytes.includes('="/_expo/')) {
    log('The web app was built to live at /, but beside a site it is served under /app: set "experiments": { "baseUrl": "/app" } in app.json and build it again');
  }

  const tables = new Map<string, Table<any>>();
  const flows = new Map<string, Flow<any>>();
  for (const table of config.tables ?? []) {
    if ([...tables.keys()].some((name) => name.toLowerCase() === table.name.toLowerCase())) {
      throw new Error(`Two tables named ${table.name}`);
    }
    tables.set(table.name, table);
  }
  for (const flow of config.flows ?? []) {
    if (flows.has(flow.name)) throw new Error(`Two flows named ${flow.name}`);
    for (const param of Object.values(flow.params)) {
      if (param instanceof Schema && holdsPhoto(param)) throw new Error(`Flow ${flow.name}: a flow takes no picture. Pass the item that holds it`);
      if ('name' in param && tables.get(param.name) !== param) {
        throw new Error(`Flow ${flow.name}: table ${param.name} is not registered in "tables"`);
      }
    }
    flows.set(flow.name, flow);
  }

  const compile = (route: Route): Compiled => ({ ...checkRoute(route), segments: route.path.split('/').slice(1), photos: Object.values(route.input).filter((field) => field.kind === 'photo').length });
  const routes = (config.routes ?? []).map(compile);
  const seen = new Set<string>();
  for (const { method, path } of routes) {
    if (path === '/_health' || path.split('/')[1]?.startsWith('_')) throw new Error(`${path}: paths starting /_ are reserved`);
    const shape = `${method} ${path.replace(/\{[^}]*\}/g, '{}')}`;
    if (seen.has(shape)) throw new Error(`Two routes for ${shape}`);
    seen.add(shape);
  }

  if (users) checkUsers(users, tables);
  const busyMs = config.busyMs ?? 5000;
  const keepDays = config.keepDays ?? 30;
  if (!(keepDays > 0)) throw new Error('keepDays must be more than 0');
  const db = new Db(config.db, [...tables.keys()], busyMs);
  const store = new Store(db, tables, log);
  const hasPhotos = holdsPictures(config);
  if (hasPhotos) db.secure();
  try {
    store.checkRows();
    if (users) indexUsers(db, users);
    if (users) store.people = { table: users.table.name, email: users.email, passwords: !!users.password, username: !!users.username };
    if (users?.password) {
      // A hash that is replaced or removed is written over, not only forgotten.
      db.secure();
      dropLegacy(db, users, log);
    } else dropPasswords(db, log);
    const holder = routes.find((route) => Object.values(route.input).some(holdsPassword));
    if (holder && !users?.password) throw new Error(`${holder.method} ${holder.path} takes a password, but "users" names no password field`);
  } catch (error) {
    db.close();
    throw error;
  }
  const engine = new Engine({
    store,
    flows,
    clock,
    log,
    send:
      sender ??
      ((mail) => {
        db.run(
          'INSERT OR IGNORE INTO lk_outbox (key, recipient, subject, body, created) VALUES (?, ?, ?, ?, ?)',
          mail.key, mail.to, mail.subject, mail.body, clock(),
        );
        log(`Email (not sent, kept in outbox) to ${mail.to}: ${mail.subject}`);
      }),
    transport,
    timeoutMs,
    leaseMs: config.leaseMs ?? 30_000,
    backoffMs: config.backoffMs ?? 1000,
    concurrency: 8,
    perFlow: 4,
    repump: pollMs > 0,
    keepMs: keepDays * 86_400_000,
  });

  const openAsks = `SELECT a.*, r.flow, r.status FROM lk_asks a JOIN lk_runs r ON r.id = a.run`;
  routes.push(
    compile(
      route('GET', '/_asks', { allow: 'signedIn' }, (ctx) =>
        db
          .all<Ask>(`${openAsks} WHERE a.answer IS NULL AND r.status = 'asking' AND a.role = ? ORDER BY a.created`, ctx.user.role)
          .map((a) => ({ id: a.id, question: a.question, flow: a.flow, createdAt: new Date(a.created).toISOString() })),
      ),
    ),
    compile(
      route('POST', '/_asks/{id}', { allow: 'signedIn', input: { answer: t.choice('yes', 'no') } }, (ctx) => {
        const ask = db.get<Ask>(`${openAsks} WHERE a.id = ?`, ctx.params.id);
        if (!ask) throw new HttpError(404, 'Not found');
        if (ask.role !== ctx.user.role) throw new HttpError(403, 'You may not answer this');
        ctx.require(ask.answer === null && ask.status === 'asking', 'This question is already closed');
        engine.answer(ask, ctx.inputs.answer === 'yes', ctx.user.id);
      }),
    ),
  );
  if (believesHeaders) {
    log('Dev mode: anyone who can reach this port is believed about who they are, and so can act as admin. ' +
      'Use it on your own computer only, never behind a proxy or a tunnel');
  }
  const accounts = users && new Accounts({ db, store, users, secret, clock, log });
  // The built-in webhook can run on a thread of its own, so that sending does not slow other requests.
  const mailer =
    users && !config.sendEmail && !config.transport && hook.url && hook.key
      ? new Mailer({ url: hook.url, key: hook.key, timeoutMs })
      : undefined;
  const metas = new WeakMap<object, Meta>();
  /** Built-in routes that hash a password, so they open their own transactions. Their answer is the reply. */
  const slow = new Map<Route, (values: Record<string, unknown>, meta: Meta) => Promise<unknown>>();
  const short = <T>(work: () => T): T => db.tx(work, { busyMs: Math.min(busyMs, 500) });
  /** The web app's token goes in a cookie, where no script can read it. */
  const entered = (done: SignedIn, meta: Meta) => {
    if (!meta.web) return { token: done.token, user: done.user };
    meta.token = done.token;
    return { user: done.user };
  };
  if (accounts) {
    if (!users!.username) routes.push(
      compile(
        route('POST', '/_signin', { allow: 'anyone', input: { email: t.email() } }, (ctx) => {
          const meta = metas.get(ctx)!;
          const { challenge, send } = accounts.requestCode(ctx.inputs.email, meta.address);
          if (send) meta.send = send;
          return { challenge };
        }),
      ),
      compile(
        route('POST', '/_signin/verify', { allow: 'anyone', input: { challenge: t.text().max(100), code: t.text().max(20), ...(users!.password ? { password: t.password().optional() } : {}) } }, (ctx) => {
          const meta = metas.get(ctx)!;
          const done = accounts.verify(ctx.inputs.challenge, ctx.inputs.code, meta.address) as SignedIn | HttpError;
          return done instanceof HttpError ? done : entered(done, meta);
        }),
      ),
    );
    routes.push(
      compile(
        route('GET', '/_me', { allow: 'signedIn' }, (ctx) => {
          const row = store.get(users!.table, ctx.user.id, new Date(clock()).toISOString()) as Record<string, unknown> | null;
          return row ? who(users!, ctx.user.id, row) : { id: ctx.user.id, role: ctx.user.role };
        }),
      ),
      compile(
        route('POST', '/_signout', { allow: 'signedIn', input: { all: t.bool().optional() } }, (ctx) => {
          const { session } = metas.get(ctx)!;
          if (ctx.inputs.all) revokeTokens(db, ctx.user.id);
          else if (session) accounts.signOut(session.family);
        }),
      ),
    );
  }
  if (accounts && users!.password) {
    const username = users!.username;
    const login = t.text().max(100);
    const passwords = compile(route('POST', '/_signin/password', { allow: 'anyone', input: { ...(username ? { username: users!.exactUsername ? login.exact() : login } : { email: t.email() }), password: t.password({ typed: true }) } }, () => undefined));
    routes.push(passwords);
    slow.set(passwords, async (values, meta) => {
      const done = await accounts.passwordSignIn((username ? values.username : values.email) as string, values.password as Password, meta.address, short, meta.gone);
      if ('token' in done) return entered(done, meta);
      if (username) throw new HttpError(401, 'Sign-in failed');
      if (done.send) meta.send = done.send;
      return { challenge: done.challenge };
    });
  }
  if (accounts && users!.password && !users!.username) {
    const verifying = routes.find((route) => route.path === '/_signin/verify')!;
    slow.set(verifying, async (values, meta) => {
      const { challenge, code } = values as { challenge: string; code: string };
      const fresh = values.password as Password | null;
      let done = short(() => accounts.verify(challenge, code, meta.address, fresh ?? undefined));
      if (!(done instanceof HttpError) && 'ready' in done) {
        // Only for a right code, so that a guess costs no hashing.
        if (done.not !== undefined && (await fresh!.matches(done.not, meta.address, meta.gone))) {
          throw new HttpError(400, 'Invalid input', { [fresh!.at]: 'Choose a different one from the one you were given' });
        }
        await fresh!.hash('signin', meta.address, meta.gone);
        done = short(() => accounts.verify(challenge, code, meta.address, fresh!, true));
      }
      if (done instanceof HttpError) throw done;
      const signedIn = done as SignedIn & { changed?: string };
      if (signedIn.changed) notify(signedIn.changed);
      return entered(signedIn, meta);
    });
  }
  routes.sort(bySpecificity);

  /** Messages being sent after their request was answered. */
  const sending = new Set<Promise<void>>();
  /**
   * Sent after the reply and a random delay. An unknown email takes the same steps here as a known one, up to
   * the send itself. The code is never stored, and logged only in dev mode without a way to send.
   */
  const sendCode = ({ to, code }: { to: string | null; code: string }) => {
    const work = new Promise((next) => setTimeout(next, sendDelayMs ? randomInt(sendDelayMs) : 0))
      .then(async () => {
        const body = `Your sign-in code is ${code}. It works once, for 10 minutes. Never share this code with anyone.`;
        const mail = { to: to ?? '', subject: 'Your sign-in code', body, key: `signin:${randomUUID()}` };
        // The thread drops a message with nobody to send it to.
        if (mailer) return mailer.send(mail);
        if (!to) return;
        if (!sender) return log(`Sign-in code for ${to}: ${code}`);
        await within(sender(mail), timeoutMs);
      })
      .catch((error: unknown) => log(`Could not send a sign-in code: ${describe(error).replaceAll(code, '******')}`))
      .finally(() => sending.delete(work));
    sending.add(work);
  };
  /** A notice about an account, sent after what it tells of. `failed` is what the log says if it does not go. */
  const notice = (to: string, subject: string, body: string, kind: string, told: string, failed: string) => {
    const mail = { to, subject, body, key: `${kind}:${randomUUID()}` };
    const work = Promise.resolve()
      .then(async () => {
        if (mailer) return mailer.send(mail);
        if (!sender) return log(told);
        await within(sender(mail), timeoutMs);
      })
      .catch((error: unknown) => log(`${failed}: ${describe(error).replace(/[^\s<>"',;:()]+@[^\s<>"',;:()]+/g, '******')}`))
      .finally(() => sending.delete(work));
    sending.add(work);
  };
  /** Tells someone that their password changed, in case it was not them. Nothing of the password is in it. */
  const notify = (to: string) => {
    const body = 'Your password was set or changed, after a code sent to this address. If that was not you, sign in with "Email me a code instead" and set another.';
    notice(to, 'Your password was changed', body, 'password', `Told ${to} that their password changed`, 'Could not send the notice of a changed password');
  };
  if (accounts && !users!.username) {
    // To the old address, and without the new one: whoever reads it may not be who made the change.
    store.moved = (from) => {
      try {
        if (!short(() => accounts.mayTellOfMove(from))) return;
      } catch (error) {
        return log(`Could not send the notice of a changed address: ${describe(error)}`);
      }
      const when = new Date(clock()).toISOString().slice(0, 16).replace('T', ' ');
      const body = `The email address of your account was changed on ${when} UTC. This address no longer signs in to it. If that was not you, contact whoever runs the app.`;
      notice(from, 'Your email address was changed', body, 'moved', 'A changed address: no way to send, so its old address was not told', 'Could not send the notice of a changed address');
    };
  }
  const own = given ?? process.env.LAKON_SECRET;
  // In dev mode without one, visitors are new after a restart.
  const passing = own && own.length >= 32 ? own : secret || (dev ? randomBytes(32).toString('hex') : '');
  const visitor = visitors(db, passing ? () => passing : own === undefined ? kept : undefined, clock);
  // Signs the links of private pictures.
  const photoKey = hasPhotos ? passing || kept?.() || '' : '';
  if (hasPhotos && !photoKey) {
    db.close();
    throw new Error('An app with photos signs their links: set LAKON_SECRET to at least 32 characters');
  }
  const gate = uploadGate(db, clock, Math.min(busyMs, 500));
  const picture = pictures({ db, key: photoKey, clock, open: (table, field) => store.pictureField(table, field), ...(config.pictureWaitingBytes ? { waitingBytes: config.pictureWaitingBytes } : {}) });
  /**
   * The one place a picture becomes an address: a reply being written. Under `anyone` a private one is a
   * fault of the server's, and nothing is sent. Call it inside the transaction.
   */
  const asLink = (anyone: boolean, viewer?: string) => (raw: unknown, item: unknown): unknown => {
    if (!(raw instanceof Photo)) return item;
    // Not a stored one, so it has no address: better said than sent as nothing.
    if (!(raw instanceof StoredPhoto)) throw new Error('A picture that is not stored cannot be replied: `add` or `set` it first, and reply the item');
    const open = store.pictureField(raw.table, raw.field);
    if (open === undefined) return null;
    if (!open && anyone) throw new Error(`A private picture of ${raw.table}.${raw.field} would be sent to anyone, so nothing was sent`);
    if (!db.get('SELECT 1 FROM lk_photos WHERE id = ? AND tbl = ? AND field = ? AND row = ?', raw.id, raw.table, raw.field, raw.row)) return null;
    return photoLink(photoKey, raw.id, open, clock(), viewer);
  };
  // Made at the start, so that the first call that only reads need not write.
  if (routes.some((route) => route.allow === 'anyone' && !route.path.startsWith('/_'))) visitor.ready();
  // Left by a site the project had before. A site still running on this database puts them back.
  if (!config.site) {
    const left = () => db.all<{ type: string; name: string }>("SELECT type, name FROM sqlite_master WHERE name = 'lk_site_versions' OR (type = 'trigger' AND name LIKE 'lk!_v!_%' ESCAPE '!')");
    if (left().length) {
      db.tx(() => {
        for (const { type, name } of left()) db.run(`DROP ${type === 'trigger' ? 'TRIGGER' : 'TABLE'} "${name.replaceAll('"', '""')}"`);
      });
    }
  }
  // A site that cannot work stops the start, and leaves nothing open.
  const mountSite = () => {
    try {
      return config.site?.mount({
        tables: [...tables.keys()],
        dev,
        clock,
        log,
        read: (work) => db.tx(() => work(engine.data(new Date(clock()).toISOString())), { read: true, busyMs: Math.min(busyMs, 500) }),
        write: (work) => db.tx(() => work((sql) => void db.run(sql))),
        all: <T>(sql: string) => db.all<T>(sql),
        api: (path, data) => callApi(path, data),
        form: async (request) => new URLSearchParams((await readBody(request, openBodyLimit, bodyMs)).toString('utf8')),
        post: async (request, response, path, body) => {
          const mark = path.indexOf('?');
          const reply = await call(request, response, mark < 0 ? path : path.slice(0, mark), 'POST', mark < 0 ? '' : path.slice(mark + 1), body);
          return reply.body === undefined ? undefined : JSON.parse(reply.body);
        },
        isBusy,
      });
    } catch (error) {
      void mailer?.close();
      db.close();
      throw error;
    }
  };
  const site = mountSite();
  /** An open `GET` api, called by a page as a caller nobody knows would call it. */
  const callApi = (path: string, data: Data): unknown => {
    const mark = path.indexOf('?');
    const segments = (mark < 0 ? path : path.slice(0, mark)).split('/').slice(1).map(decode);
    let params: Record<string, string> = {};
    const found = routes.find((candidate) => {
      const match = candidate.method === 'GET' ? matchPath(candidate, segments) : null;
      if (match) params = match;
      return match;
    });
    if (!found) throw new HttpError(404, 'Not found');
    if (found.allow !== 'anyone') throw new Error(`A page may only call apis that allow anyone, not GET ${found.path}`);
    // An input that starts at, or is bound by, the time uses it as much as a handler does: then it is read
    // from `data`, where the site sees it.
    const timed = Object.values(found.input).some(({ rules }) => [rules.fallback, rules.min, rules.max].some((rule) => typeof rule === 'function'));
    const now = timed && data.today ? data.now : new Date(clock()).toISOString();
    const { values, problems } = parseInputs(found.input, readQuery(mark < 0 ? '' : path.slice(mark + 1), found), now, true);
    const invalid = problems.size ? new HttpError(400, 'Invalid input', Object.fromEntries(problems)) : null;
    if (invalid && !found.before) throw invalid;
    const fail = (message: string, status = 409, field?: string): never => {
      throw new HttpError(status, message, field ? { [field]: message } : undefined);
    };
    // Built on `data` rather than copied from it, so that reading `now` is seen.
    const context = Object.assign(Object.create(data) as Data, {
      params,
      inputs: values,
      user: { id: null, role: null },
      fail,
      require: (condition: unknown, message: string, status?: number) => {
        if (!condition) fail(message, status);
      },
    }) as unknown as Context<any, any, any>;
    Object.defineProperty(context, 'visitor', {
      get: () => {
        throw new Error(`A page is drawn for everyone, so GET ${found.path} may not read ctx.visitor when a page calls it`);
      },
    });
    if (found.before) {
      const early = found.before(Object.create(context, { inputs: { value: {} } }) as typeof context);
      if (early instanceof HttpError) throw early;
      if (invalid) throw invalid;
    }
    const result = found.handler(context);
    if (result instanceof HttpError) throw result;
    if (result === undefined) return undefined;
    const sent = toJson(result, asLink(true));
    // A row may hold half a character from before that was refused. Pages make addresses of what they are given.
    return JSON.parse(sent, sent.includes('\\ud') ? (_key, value) => (typeof value === 'string' ? wellFormed(value) : value) : undefined);
  };
  const takeOpenWrite = config.openWrites === false ? undefined : openWriteLimit(config.openWrites ?? {}, clock);
  const openBodyLimit = Math.min(bodyLimit, (config.openWrites || undefined)?.bodyLimit ?? 16_000);
  const failedSignIns = failureLimit(clock);

  let warned = false;
  const addressOf = (request: IncomingMessage): string => {
    const forwarded = request.headers['x-forwarded-for'];
    const other = ['forwarded', 'x-real-ip'].find((name) => request.headers[name] !== undefined);
    if ((forwarded || other) && !trustProxy && !warned) {
      warned = true;
      log(`A request came with ${forwarded ? 'x-forwarded-for' : other}, which is ignored, so callers behind a proxy share one limit for signing in and for writes without sign-in. ` +
        'Set LAKON_TRUST_PROXY=1 only if every request reaches this server through one proxy of yours that ' +
        'appends to x-forwarded-for; otherwise callers could make up their address');
    }
    const via = trustProxy && typeof forwarded === 'string' ? forwarded.split(',').at(-1)!.trim() : '';
    return network(via || (request.socket.remoteAddress ?? ''));
  };
  const bearerOf = (request: IncomingMessage): string => /^Bearer (\S{1,100})$/i.exec(request.headers.authorization ?? '')?.[1] ?? '';
  /** The web app's requests carry a cookie; anything with `authorization` is taken by that alone. */
  const byCookie = (request: IncomingMessage) => fromWebApp(request) && request.headers.authorization === undefined;
  const tokenOf = (request: IncomingMessage) => (byCookie(request) ? cookieToken(request) : bearerOf(request));
  /** Notes the use of a `users` token, and hands out a fresh one when this one is half used. */
  const renew = (session: Session, response: ServerResponse, offer: boolean) => {
    try {
      const fresh = accounts!.renew(session, offer);
      if (!fresh) return;
      if (byCookie(response.req)) setCookie(response.req, response, fresh, TOKEN_LIFE / 1000);
      else response.setHeader('x-lakon-token', fresh);
    } catch (error) {
      // The token still works; the next request tries again.
      if (!isBusy(error)) throw error;
    }
  };

  let timer: NodeJS.Timeout | undefined;
  let closing: Promise<void> | undefined;
  const kick = () => {
    if (pollMs > 0) setImmediate(() => engine.pump());
  };

  /**
   * Whether a browser says the request was made by a page that is neither this server's nor listed in `cors`.
   * Phones and programs send neither header, and pass. `sec-fetch-site` is the browser's own word, which no
   * page can set, so `same-origin` stands even where a proxy has rewritten `host`.
   */
  const fromElsewhere = (request: IncomingMessage): boolean => {
    const { origin, host: asked = '' } = request.headers;
    if (origin !== undefined && origins.has(origin)) return false;
    const from = request.headers['sec-fetch-site'];
    if (from === 'same-origin') return false;
    if (from === 'cross-site' || from === 'same-site') return true;
    // Hosts are compared, not schemes: a proxy may end TLS. `null` is a host of no one's.
    return origin !== undefined && origin.replace(/^https?:\/\//i, '').toLowerCase() !== asked.toLowerCase();
  };

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<{ status: number; body?: string; file?: Parameters<typeof sendFile>[2]; done?: true }> {
    const target = request.url ?? '/';
    const mark = target.indexOf('?');
    let pathname = mark < 0 ? target : target.slice(0, mark);
    // HEAD is GET without the body, which Node leaves out.
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    if (dev) {
      if (!isLoopback(request.socket.remoteAddress) || cameThroughProxy(request.headers)) {
        throw new HttpError(403, 'Dev mode only answers this machine directly');
      }
      // Stops another site's name, pointed at 127.0.0.1, from using dev mode.
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.headers.host ?? '')) throw new HttpError(403, 'Unknown host');
    }

    const origin = request.headers.origin;
    if (origin && origins.has(origin)) {
      response.setHeader('access-control-allow-origin', origin);
      response.setHeader('vary', 'origin');
      if (accounts) response.setHeader('access-control-expose-headers', 'x-lakon-token');
      if (request.method === 'OPTIONS') {
        response.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE');
        response.setHeader('access-control-allow-headers', `authorization, content-type, x-lakon-poll${believesHeaders ? ', x-user, x-role' : ''}`);
        response.setHeader('access-control-max-age', '600');
        return { status: 204 };
      }
    }
    // Every api, Lakon's own included, is under `API` on the wire; the rest of the addresses are for pages.
    const asked = pathname.startsWith(`${API}/`) ? pathname.slice(API.length) : undefined;
    if ((asked ?? pathname) === '/_health' && method === 'GET') {
      db.get('SELECT 1');
      return { status: 200, body: '{"ok":true}' };
    }
    if (!pathname.startsWith('/')) throw new HttpError(404, 'Not found');
    // Same-origin browser images carry the session cookie. Phones use the API bearer token.
    if (hasPhotos && pathname.startsWith(PHOTO_PATH)) {
      const query = mark < 0 ? '' : target.slice(mark + 1);
      let viewer: string | undefined;
      if (query) {
        if (accounts) {
          const token = request.headers.authorization !== undefined ? bearerOf(request)
            : fromOwnPage(request) ? cookieToken(request) : '';
          viewer = accounts.resolve(token)?.id;
        } else {
          viewer = (await authenticate(request))?.id;
        }
      }
      picture(request, response, pathname, query, viewer);
      return { status: 200, done: true };
    }
    if (asked === undefined) {
      // Beside a site, the web app has only the addresses under its base.
      const app = page && (!site || pathname.startsWith(APP_BASE));
      if (site && page && pathname === APP_BASE.slice(0, -1) && method === 'GET') {
        response.setHeader('location', `${APP_BASE}${mark < 0 ? '' : target.slice(mark)}`);
        return { status: 308 };
      }
      if (!app && (await site?.(request, response, pathname, mark < 0 ? '' : target.slice(mark + 1)))) return { status: 200, done: true };
      if (files && pathname.startsWith('/files/')) {
        // A file that is not there is not the app's page.
        const found = method === 'GET' ? fileAt(files, pathname) : undefined;
        if (!found) throw new HttpError(404, 'Not found');
        // An SVG opened by itself is a page: this one may run nothing.
        response.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
        return { status: 200, file: found };
      }
      const file = method === 'GET' ? page?.(pathname) : undefined;
      if (file) return { status: 200, file };
      throw new HttpError(404, 'Not found');
    }
    // A POST with no body, or a plain one, is sent from any website without asking first. Refused before
    // anything is counted or read.
    if (method !== 'GET' && request.method !== 'OPTIONS' && fromElsewhere(request)) {
      response.setHeader('connection', 'close');
      throw new HttpError(403, 'This request came from another website');
    }
    return call(request, response, asked, method, mark < 0 ? '' : target.slice(mark + 1));
  }

  /** One api call. `posted` is the body of a form a site's page sent: then nobody is signed in, whatever came with it. */
  async function call(request: IncomingMessage, response: ServerResponse, pathname: string, method: string | undefined, query: string, posted?: Record<string, unknown>): Promise<{ status: number; body?: string }> {
    /** What an upload holds until it is answered. */
    const held: (() => void)[] = [];
    try {
      return await perform(held, request, response, pathname, method, query, posted);
    } finally {
      for (const free of held) free();
    }
  }

  async function perform(held: (() => void)[], request: IncomingMessage, response: ServerResponse, pathname: string, method: string | undefined, query: string, posted?: Record<string, unknown>): Promise<{ status: number; body?: string }> {
    if (posted && pathname.startsWith('/_')) throw new HttpError(404, 'Not found');
    if (!posted && accounts && byCookie(request) && method !== 'GET') {
      // The browser adds the cookie whatever page asks, so a change has to say it came from ours.
      if (!fromOwnPage(request)) throw new HttpError(403, 'This request did not come from the app');
      // Said before anything can refuse, so that a token no longer good is cleared all the same.
      if (pathname === '/_signout') setCookie(request, response, '', 0);
    }
    const segments = pathname.split('/').slice(1).map(decode);

    let found: Compiled | undefined;
    let params: Record<string, string> = {};
    const methods = new Set<string>();
    for (const candidate of routes) {
      const match = matchPath(candidate, segments);
      if (!match) continue;
      methods.add(candidate.method);
      if (!found && candidate.method === method) {
        found = candidate;
        params = match;
      }
    }
    if (!found) {
      if (!methods.size) throw new HttpError(404, 'Not found');
      if (methods.has('GET')) methods.add('HEAD');
      response.setHeader('allow', [...methods].join(', '));
      throw new HttpError(405, 'Method not allowed');
    }
    const matched = found;
    // A website's form never sends a password: the page would write it back into its HTML.
    if (posted && Object.values(matched.input).some(holdsPassword)) throw new HttpError(404, 'Not found');

    // Test headers stand in for a token only on requests that carry none.
    const byToken = !posted && accounts && !(believesHeaders && !request.headers.authorization && !byCookie(request));
    const permit = (identity: Identity | null): Identity | null => {
      const user = identity && typeof identity.id === 'string' && identity.id && typeof identity.role === 'string' ? identity : null;
      if (matched.allow !== 'anyone') {
        if (!user) throw new HttpError(401, 'Sign in first');
        if (matched.allow !== 'signedIn' && !matched.allow.includes(user.role)) throw new HttpError(403, 'You may not do this');
      }
      return user;
    };
    // Refused here before the body is read, and decided again after it, which may be much later.
    const early = byToken ? accounts.resolve(tokenOf(request)) : null;
    // A request a timer made, with nobody acting, leaves the session as it is: it ends when it would have.
    if (early && request.headers['x-lakon-poll'] === undefined) renew(early, response, matched.path !== '/_signout');
    const first = posted ? null : byToken ? early : await authenticate(request);
    // A change anyone may make, asked for by a caller nobody knows. Sign-in counts its own.
    const open = takeOpenWrite && matched.allow === 'anyone' && matched.method !== 'GET' && !matched.path.startsWith('/_') && permit(first) === null;
    if (open) {
      // By the api's path, not the address asked for: `/likes/a` and `/likes/b` are one, as are like and unlike.
      const after = takeOpenWrite(addressOf(request), matched.path);
      if (after) {
        response.setHeader('retry-after', String(after));
        throw new HttpError(429, 'Too many requests. Try again shortly');
      }
    } else permit(first);

    // Sign-in is open to everyone: it takes a small body, and requests that fail are counted too.
    const signing = !posted && matched.method !== 'GET' && matched.path.startsWith('/_signin');
    const failing = signing ? addressOf(request) : '';
    if (signing) {
      const after = failedSignIns.wait(failing);
      if (after) {
        response.setHeader('retry-after', String(after));
        throw new HttpError(429, 'Too many requests. Try again shortly');
      }
    }

    const fromQuery = matched.method === 'GET' || matched.method === 'DELETE';
    // A picture is the one thing that may be large, and only here. Who sends it has been checked above; the
    // attempt is counted and its room set aside before a byte of it is read.
    const length = Number(request.headers['content-length'] ?? NaN);
    const uploading = matched.photos > 0 && !fromQuery && !posted;
    const large = uploading && !(length <= SMALL_BODY);
    const uploadLimit = bodyLimit + matched.photos * 4_000_000;
    if (large && !(length > uploadLimit)) held.push(gate.enter(permit(first)!.id, length || uploadLimit));
    let received = 0;
    const source = posted ?? (fromQuery
      ? readQuery(query, matched)
      : await readJson(request, uploading ? uploadLimit : open ? openBodyLimit : signing ? Math.min(bodyLimit, 16_000) : bodyLimit, large ? uploadMs : bodyMs, matched.method === 'POST' && typeof config.auth === 'function', (bytes) => (received = bytes)).catch((error: unknown) => {
          if (signing) failedSignIns.count(failing);
          throw error;
        }));
    if (uploading) {
      // The room made for pictures is theirs: all else in the body is held to what any route takes.
      let pictures = 0;
      for (const [name, field] of Object.entries(matched.input)) {
        const sent = field.kind === 'photo' && Object.hasOwn(source, name) ? (source as Record<string, unknown>)[name] : undefined;
        if (typeof sent === 'string') pictures += sent.length;
      }
      if (received - pictures > bodyLimit) throw new HttpError(413, 'The request is too large');
    }
    const now = new Date(clock()).toISOString();
    // Unknown query values are ignored; unknown body fields are refused.
    const { values, problems } = parseInputs(matched.input, source, now, fromQuery, uploading);
    const invalid = problems.size ? new HttpError(400, 'Invalid input', Object.fromEntries(problems)) : null;
    if (invalid && signing) failedSignIns.count(failing);
    const uploads = Object.values(values).filter((value): value is Upload => value instanceof Upload);
    // A small one is counted once it is seen to be there.
    // One was counted before a large body was read; each picture is one upload.
    for (let i = large ? 1 : 0; uploading && i < uploads.length; i++) gate.count(permit(first)!.id);
    // With a `before`, what it refuses wins: it is asked inside the transaction, ahead of this.
    // Only the password failed. Other inputs may now be used by the registration guards.
    const passwordOnly = invalid && matched.beforePassword && problems.size === 1 &&
      Object.entries(matched.input).some(([name, field]) => field.kind === 'password' && problems.has(name));
    if (invalid && !matched.before && !passwordOnly) throw invalid;

    if (engine.stopping) throw new HttpError(503, 'Shutting down');
    let started = false;
    const meta: Meta = { address: accounts ? addressOf(request) : '', session: null, web: !posted && byCookie(request) };
    // After waiting for a body, a custom authenticate is asked again: out here, since it may use the database
    // itself. If it answers at once, nothing else runs between its answer and the transaction.
    let claimed = first;
    if (!byToken && !fromQuery && !posted) {
      const answer = authenticate(request);
      claimed = answer && 'then' in answer ? await answer : answer;
    }
    const anyone = matched.allow === 'anyone';
    if (anyone) visitor.ready();
    const custom = slow.get(matched);
    // Whoever hangs up while waiting to have a password hashed gets no turn.
    if (users?.password) {
      const gone = new AbortController();
      if (response.destroyed) gone.abort();
      else response.once('close', () => gone.abort());
      meta.gone = gone.signal;
    }
    let reply: unknown;
    try {
      // Hashing takes too long to do inside the transaction, which every other request waits for.
      if (custom) reply = await custom(values, meta);
      else if (!invalid) for (const value of Object.values(values)) if (value instanceof Password) await value.hash('write', meta.address, meta.gone);
    } catch (error) {
      if (error instanceof Busy) response.setHeader('retry-after', '1');
      throw error;
    }
    const body = custom ? toJson(reply) : db.tx(() => {
      if (byToken) meta.session = accounts.resolve(tokenOf(request));
      const user = permit(byToken ? meta.session : claimed);
      for (const upload of uploads) upload.by = user!.id;
      db.asker = user?.id ?? '';
      const data = engine.data(now);
      const fail = (message: string, status = 409, field?: string): never => {
        throw new HttpError(status, message, field ? { [field]: message } : undefined);
      };
      const context = {
        ...data,
        // A password someone signed in gives a new person is one to replace.
        add: ((table, fields, password) => data.add(table, fields, password, !!user)) as typeof data.add,
        run: (flow, args) => {
          started = true;
          data.run(flow, args);
        },
        params,
        inputs: values,
        user: { id: user?.id ?? null, role: user?.role ?? null },
        fail,
        require: (condition, message, status) => {
          if (!condition) fail(message, status);
        },
      } as Partial<Context<any, any, any>> as Context<any, any, any>;
      const known = <T extends object>(on: T): T =>
        Object.defineProperty(on, 'visitor', {
          get: () => {
            if (!anyone) throw new Error(`${matched.method} ${matched.path}: ctx.visitor is only for apis that allow anyone`);
            return visitor.of(addressOf(request), request.headers['user-agent'] ?? '');
          },
        });
      known(context);
      metas.set(context, meta);
      if (matched.before) {
        // Nothing sent has been checked yet, so there is nothing of it to read.
        const early = matched.before(known({ ...context, inputs: {} } as typeof context));
        if (early instanceof HttpError) throw early;
      }
      if (invalid) {
        // Always throw inside the transaction. No handler or writes can survive a failed input.
        if (passwordOnly) matched.beforePassword!(context);
        throw invalid;
      }
      const result = matched.handler(context);
      // An error to report after what the handler wrote is committed.
      if (result instanceof HttpError) return result;
      if (typeof (result as { then?: unknown } | null | undefined)?.then === 'function') return result as never;
      // Serialised inside the transaction, so a reply that cannot be sent changes nothing.
      return result === undefined ? undefined : toJson(result, asLink(anyone, user?.id));
    }, { read: matched.method === 'GET', busyMs: Math.min(busyMs, 500) });
    if (body instanceof HttpError) throw body;
    if (meta.send) sendCode(meta.send);
    if (meta.token) setCookie(request, response, meta.token, TOKEN_LIFE / 1000);
    if (started || matched.path === '/_asks/{id}') kick();
    return body === undefined ? { status: 204 } : { status: 200, body };
  }

  // Node looks for overdue requests only this often; its default is 30 s.
  const server = createServer({ connectionsCheckingInterval: 1000 }, (request, response) => {
    response.setHeader('cache-control', 'no-store');
    response.setHeader('x-content-type-options', 'nosniff');
    const send = (status: number, body?: string) => {
      if (response.headersSent || response.destroyed) return;
      // An unread body would otherwise be taken for the next request.
      // While closing, a kept-alive connection would hold the shutdown open.
      if (!request.complete || closing) response.setHeader('connection', 'close');
      if (body !== undefined) response.setHeader('content-type', 'application/json; charset=utf-8');
      response.writeHead(status);
      response.end(body);
      request.resume();
    };
    handle(request, response).then(
      (result) => (result.done ? undefined : result.file ? sendFile(request, response, result.file) : send(result.status, result.body)),
      (error: unknown) => {
        if (error instanceof HttpError) return send(error.status, JSON.stringify({ error: error.message, fields: error.fields }));
        // Too long a `range`, which is as long as what was sent asks for.
        if (error instanceof Error && error.name === 'RangeTooLong') return send(400, JSON.stringify({ error: error.message }));
        // A moment too far off to be written at all fails as it is computed.
        if (error instanceof RangeError && error.message === 'Invalid time value') return send(400, JSON.stringify({ error: 'That date is out of range' }));
        if (isBusy(error)) {
          response.setHeader('retry-after', '1');
          return send(503, '{"error":"Busy, try again"}');
        }
        // A picture's signature is a key to it, and is not written down.
        log(`${request.method} ${request.url?.replace(/([?&]s=)[^&]*/g, '$1...')}: ${describe(error, true)}`);
        send(500, '{"error":"Something went wrong"}');
      },
    );
  });
  // The body has its own limit; this is the backstop, and covers bodies nothing reads.
  server.requestTimeout = (routes.some((route) => route.photos) ? Math.max(bodyMs, uploadMs) : bodyMs) + 5000;
  server.headersTimeout = Math.min(10_000, bodyMs + 5000);

  return {
    listen(port = config.port ?? 3000) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const actual = (server.address() as AddressInfo).port;
          if (pollMs > 0) {
            timer = setInterval(() => engine.pump(), pollMs);
            engine.pump();
          }
          resolve({ port: actual, url: `http://${host.includes(':') ? `[${host}]` : host}:${actual}` });
        });
      });
    },
    async tick() {
      await Promise.all(sending);
      await engine.tick();
    },
    revokeTokens: (user) => db.tx(() => revokeTokens(db, user)),
    data: (work) => db.tx(() => work(engine.data())),
    runs: () => db.all<RunInfo>('SELECT id, flow, status, error, created, updated FROM lk_runs ORDER BY created, rowid'),
    steps: (run) =>
      db.all<StepInfo>(`SELECT step, kind, status, attempts, error FROM lk_steps WHERE run = ? AND kind != 'item' ORDER BY rowid`, run),
    outbox: () => db.all<Sent>('SELECT * FROM lk_outbox ORDER BY created, rowid'),
    close() {
      return (closing ??= (async () => {
        clearInterval(timer);
        const closed = server.listening ? new Promise((done) => server.close(done)) : Promise.resolve();
        server.closeIdleConnections();
        const force = setTimeout(() => server.closeAllConnections(), 5000);
        await closed;
        clearTimeout(force);
        await Promise.all(sending);
        await mailer?.close();
        await engine.stop();
        db.close();
      })());
    },
  };
}

/** `createApp`, listen, and shut down cleanly on SIGINT or SIGTERM. */
function secretFor(config: Config): (() => string) | undefined {
  const { auth, users } = config;
  if (typeof auth === 'object' && 'dev' in auth) return undefined;
  const given = (auth as { secret?: string } | undefined)?.secret ?? process.env.LAKON_SECRET;
  const needed = Boolean(users) || (config.routes ?? []).some((route) => route.allow === 'anyone') || holdsPictures(config);
  if (given !== undefined) {
    // Set, and no use: the file is never taken in its place.
    if (needed && given.length < 32) throw new Error('LAKON_SECRET must be set to at least 32 characters');
    return undefined;
  }
  const kept = keptSecret(config.db, config.log ?? ((line: string) => console.error(line)));
  if (needed) kept.check();
  return kept.get;
}

export async function serve(config: Config): Promise<App> {
  // `--seed` does its work and leaves: nothing is served.
  if (seedCommand(config)) return undefined as never;
  // What `lakon build --web` leaves beside the server, in `server/web`.
  const beside = join(import.meta.dirname, '..', 'web');
  // `LAKON_WEB` names another folder; empty serves none, as `lakon dev` asks so that no old build is served.
  const found = process.env.LAKON_WEB ?? (existsSync(join(beside, 'index.html')) ? beside : '');
  const web = config.web ?? (found || undefined);
  const kept = secretFor(config);
  // With every api open and no secret given, no one holds a token to show, so none is looked for.
  const nobody = kept && !config.users && config.auth === undefined && (config.routes ?? []).every((route) => route.allow === 'anyone');
  // The project's `files/`, which `lakon build` copies beside the server.
  const app = build({ files: join(import.meta.dirname, '..', 'files'), ...config, web }, kept, nobody);
  const { url } = await app.listen();
  if (!(typeof config.auth === 'object' && 'dev' in config.auth)) markLive(config.db);
  console.log(`Listening on ${url}${web ? ', with the web app' : ''}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close());
  return app;
}
