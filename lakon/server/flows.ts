// Durable flows. A flow is a list of steps (data, built once); a run records each finished step in the database.
import { randomUUID } from 'node:crypto';
import { isBusy } from './db.ts';
import type { Data, NewRow, Store, Table } from './data.ts';
import { assertPlain, describe, toJson } from './errors.ts';
import { GonePhoto, Photo } from './photos.ts';
import { checkUrl, post, type PostOptions } from './outbound.ts';
import { Schema, assertFits, fill, isEmail, localDay, normalize } from './schema.ts';

export type Email = { to: string; subject: string; body: string };
/** `key` is the same every time the same step sends again. */
export type SendEmail = (message: Email & { key: string }) => void | Promise<void>;

type Vars = Record<string, unknown>;
type Fn<V, T> = (vars: V, data: Data) => T;
/** Whether a `for` item still belongs in the loop. */
type Still<V, R> = (item: R, vars: V, data: Data) => unknown;
export type StepOptions = {
  /** Extra attempts after the first, with exponential backoff. */
  retry?: number;
  /** Runs when the last attempt fails; the flow then continues. */
  onFail?: Step[];
};

export type Step = StepOptions &
  (
    | { kind: 'wait'; ms: number }
    | { kind: 'do'; work: Fn<any, void> }
    | { kind: 'add'; name: string; table: Table<any>; fields: Fn<any, unknown>; when?: Fn<any, unknown> | undefined; then: Step[] }
    | { kind: 'load'; name: string; table: Table<any>; id: Fn<any, unknown>; when?: Fn<any, unknown> | undefined; then: Step[] }
    | { kind: 'email'; message: Fn<any, Email> }
    | { kind: 'post'; url: string; body: Fn<any, Record<string, unknown>> }
    | { kind: 'ask'; role: string; question: Fn<any, string> }
    | { kind: 'when'; test: Fn<any, unknown>; then: Step[] }
    | { kind: 'let'; name: string; value: Fn<any, unknown>; then: Step[] }
    | { kind: 'each'; name: string; table: Table<any> | null; list: Fn<any, unknown[]>; then: Step[]; still?: Still<any, any> | undefined }
  );

export type Steps<V> = {
  wait(duration: string): Step;
  /** Database changes and `run`; committed together with the step's completion. */
  do(work: Fn<V, void>, options?: StepOptions): Step;
  /**
   * Adds a row and binds it under `name` for the steps in `then`, read again at each use. `when` is decided in
   * the same transaction; if it is false nothing is added, `then` still runs, and `name` reads as a removed item.
   */
  add<K extends string, R extends { id: string }>(
    name: K, table: Table<R>, fields: Fn<V, NewRow<NoInfer<R>>>, then: (step: Steps<V & Record<K, R>>) => Step[],
    options?: StepOptions & { when?: Fn<V, unknown> }): Step;
  /**
   * Binds the row with this id, chosen when reached, under `name` for the steps in `then`; it is read again at
   * each use. A missing row stops the flow, or moves the loop on. With `when` false nothing is loaded, `then`
   * still runs, and `name` reads as a removed item.
   */
  load<K extends string, R extends { id: string }>(
    name: K, table: Table<R>, id: Fn<V, string | null | undefined>, then: (step: Steps<V & Record<K, R>>) => Step[],
    options?: StepOptions & { when?: Fn<V, unknown> }): Step;
  email(message: Fn<V, Email>, options?: StepOptions): Step;
  post(url: string, body: Fn<V, Record<string, unknown>>, options?: StepOptions): Step;
  ask(role: string, question: Fn<V, string>): Step;
  when(test: Fn<V, unknown>, then: Step[]): Step;
  let<K extends string, T>(name: K, value: Fn<V, T>, then: (step: Steps<V & Record<K, T>>) => Step[]): Step;
  /**
   * `for` over rows of a table: each is read fresh at every step. `still` is asked again before an item's
   * steps start, and in the transaction of its first database step; an item it rejects is skipped.
   */
  each<K extends string, R extends { id: string }>(
    name: K, table: Table<R>, list: Fn<V, R[]>, then: (step: Steps<V & Record<K, R>>) => Step[],
    still?: Still<V, NoInfer<R>>): Step;
  /** `for` over plain values, fixed when the loop starts. */
  values<K extends string, T>(name: K, list: Fn<V, T[]>, then: (step: Steps<V & Record<K, T>>) => Step[]): Step;
};

type Params = Record<string, Table<any> | Schema<unknown>>;
type ParamValues<P extends Params> = {
  [K in keyof P]: P[K] extends Schema<infer T> ? T : P[K] extends Table<infer R> ? R : never;
};

export type Flow<V = Vars> = {
  readonly name: string;
  readonly params: Params;
  readonly steps: Step[];
  /** The time between runs, for `every: '1d'`. */
  readonly everyMs: number | null;
  /** When to run by the clock, for `every: 'day at 08:00'`. */
  readonly at: ClockTime | null;
  /** What a run must find unchanged to continue. */
  readonly signature: string;
  readonly vars?: V;
};
export type Args<F> = F extends Flow<infer V> ? V : never;

type ClockTime = { weekday: number | null; hour: number; minute: number };

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function clockTime(text: string): ClockTime {
  const [, day, hour, minute] = /^(\w+) at (\d\d):(\d\d)$/.exec(text) ?? [];
  const weekday = day === 'day' ? null : WEEKDAYS.indexOf(day ?? '');
  if (weekday === -1) throw new Error(`Bad schedule: ${text} (use day at 08:00 or monday at 08:00)`);
  return { weekday, hour: Number(hour), minute: Number(minute) };
}

/**
 * The first such time after `now`, by the server's local clock. A time the clocks skip over runs an hour
 * later, and one they show twice runs the first time only.
 */
export function nextAt({ weekday, hour, minute }: ClockTime, now: number): number {
  const from = new Date(now);
  for (let ahead = 0; ; ahead++) {
    const found = new Date(from.getFullYear(), from.getMonth(), from.getDate() + ahead, hour, minute);
    if (found.getTime() > now && (weekday === null || found.getDay() === weekday)) return found.getTime();
  }
}

export function duration(text: string): number {
  const match = /^(\d+)([smhd])$/.exec(text);
  if (!match || Number(match[1]) === 0) throw new Error(`Bad duration: ${text} (use 10s, 5m, 2h or 1d)`);
  return Number(match[1]) * { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2] as 's' | 'm' | 'h' | 'd'];
}

/**
 * What a flow keeps between steps, and what it sends. A picture is neither: written as it is it would be
 * `null`, and read back as though there had been none.
 */
const kept = (value: unknown): string =>
  toJson(value, (raw, item) => {
    if (raw instanceof Photo) throw new Error('A flow cannot keep or send a picture between steps: read the item again with `load`, or go through rows with `for`');
    return item;
  });

/** Step functions run inside a transaction, so none may be async. */
function checked<S extends Step>(step: S): S {
  for (const [key, value] of Object.entries(step)) {
    if (typeof value === 'function') assertPlain(value as Function, `The ${key} of a ${step.kind} step`);
  }
  return step;
}

const builder: Steps<any> = {
  wait: (text) => ({ kind: 'wait', ms: duration(text) }),
  do: (work, options) => checked({ ...options, kind: 'do', work }),
  add: (name, table, fields, then, options) =>
    checked({ ...options, kind: 'add', name, table, fields, then: then(builder) }),
  load: (name, table, id, then, options) =>
    checked({ ...options, kind: 'load', name, table, id, then: then(builder) }),
  email: (message, options) => checked({ ...options, kind: 'email', message }),
  post: (url, body, options) => {
    checkUrl(url);
    return checked({ ...options, kind: 'post', url, body });
  },
  ask: (role, question) => checked({ kind: 'ask', role, question }),
  when: (test, then) => checked({ kind: 'when', test, then }),
  let: (name, value, then) => checked({ kind: 'let', name, value, then: then(builder) }),
  each: (name, table, list, then, still) => checked({ kind: 'each', name, table, list, then: then(builder), still }),
  values: (name, list, then) => checked({ kind: 'each', name, table: null, list, then: then(builder) }),
};

/** Everything about the steps that can be read without running them. */
const outline = (steps: Step[], unversioned: boolean): unknown[] =>
  steps.map((step) => {
    const s = step as Step & { ms?: number; url?: string; role?: string; name?: string; table?: Table<any> | null; then?: Step[]; still?: unknown };
    return [
      s.kind, s.retry ?? 0, s.ms, s.url, s.role, s.name, s.table?.name, s.still ? 'still' : null,
      s.then && outline(s.then, unversioned), s.onFail && outline(s.onFail, unversioned),
      // Only where it is set, so that other flows keep their signature.
      ...(unversioned && (s.kind === 'add' || s.kind === 'load') && s.when ? ['when'] : []),
    ];
  });

export function flow<const P extends Params>(
  name: string,
  params: P,
  build: (step: Steps<ParamValues<P>>) => Step[],
  options: { every?: string; version?: string } = {},
): Flow<ParamValues<P>> {
  if (options.every && Object.keys(params).length) throw new Error(`Scheduled flow ${name} cannot take parameters`);
  const steps = build(builder);
  const signature = JSON.stringify([
    options.version ?? null,
    Object.entries(params).map(([key, param]) => (param instanceof Schema ? [key, param] : [key, 'table', param.name])),
    outline(steps, options.version === undefined),
  ]);
  const at = options.every?.includes(' at ') ? clockTime(options.every) : null;
  return { name, params, steps, everyMs: options.every && !at ? duration(options.every) : null, at, signature };
}

/** The `for` step a binding lives in, and which of its items. */
type Loop = { path: string; position: number };
type Binding =
  | { value: unknown }
  /** `kept` is what a removed row held when its flow was run. */
  | { table: Table<any>; id: string; kept?: { id: string }; gone?: string[]; loop?: Loop | undefined }
  /** A row whose `add` or `load` did not happen. */
  | { absent: true; loop?: Loop | undefined };
/** A `for` condition that applies to everything inside one item. */
type Guard = { path: string; name: string; still: Still<any, any> };
type Scope = { names: Map<string, Binding>; guards: Guard[]; loop?: Loop | undefined };
type StepRow = { status: string; attempts: number; due: number | null; position: number; result: string | null };
type Next =
  | { do: 'step'; step: Step; path: string; scope: Scope }
  | { do: 'start'; path: string; scope: Scope; name: string; table: Table<any>; id: string; still?: Still<any, any> | undefined }
  | { do: 'advance'; path: string; position: number };
/** Step rows of one run, read from the database as they are needed. */
type Rows = (path: string) => StepRow | undefined;
type Run = { id: string; flow: string; args: string; signature: string };

/** Marks a step whose failure ended its `for` item. */
const ENDED_ITEM = '"item"';

class LostLease extends Error {}
/** A step read a removed item. */
class Gone extends Error {
  loop: Loop | undefined;
  constructor(message: string, loop: Loop | undefined) {
    super(message);
    this.loop = loop;
  }
}

/** A row that was removed as its flow was run: what it held. */
const held = (value: unknown): { id: string; kept: { id: string }; gone: string[] } => {
  const { kept, gone = [] } = value as { kept: { id: string }; gone?: string[] };
  return { id: kept.id, kept, gone };
};

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export type EngineOptions = PostOptions & {
  store: Store;
  flows: Map<string, Flow<any>>;
  clock: () => number;
  send: SendEmail;
  log: (line: string) => void;
  leaseMs: number;
  backoffMs: number;
  /** Runs worked on at once, and at most how many of them belong to one flow. */
  concurrency: number;
  perFlow: number;
  /** Look for more work as soon as a run lets go of its slot. */
  repump: boolean;
  /** How long finished runs and the outbox are kept. */
  keepMs: number;
};

export class Engine {
  private o: EngineOptions;
  private owner = randomUUID();
  private active = new Map<string, { flow: string; work: Promise<void> }>();
  private pruneAt = 0;
  stopping = false;

  constructor(options: EngineOptions) {
    this.o = options;
    const now = options.clock();
    options.store.db.tx(() => {
      const open = options.store.db.all<{ id: string; flow: string }>(
        `SELECT id, flow FROM lk_runs WHERE status IN ('active', 'asking')`);
      for (const run of open) {
        if (options.flows.has(run.flow)) continue;
        const error = `The flow ${run.flow} no longer exists`;
        this.settle(run.id, 'failed', 0, error);
        options.log(`Run ${run.id} failed: ${error}`);
      }
      for (const flow of options.flows.values()) {
        const db = options.store.db;
        if (flow.at) {
          const next = nextAt(flow.at, now);
          db.run('INSERT OR IGNORE INTO lk_every (flow, next) VALUES (?, ?)', flow.name, next);
          // A changed time takes effect at once; a run that was missed stays due.
          db.run('UPDATE lk_every SET next = ? WHERE flow = ? AND next > ?', next, flow.name, now);
        }
        if (flow.everyMs === null) continue;
        db.run('INSERT OR IGNORE INTO lk_every (flow, next) VALUES (?, ?)', flow.name, now + flow.everyMs);
        // A shortened interval takes effect at once.
        db.run('UPDATE lk_every SET next = min(next, ?) WHERE flow = ?', now + flow.everyMs, flow.name);
      }
    });
  }

  private get db() {
    return this.o.store.db;
  }

  private iso(): string {
    return new Date(this.o.clock()).toISOString();
  }

  /** Data operations for the current transaction. */
  data(now = this.iso()): Data {
    return this.o.store.data(now, (flow, args) => this.start(flow, args as Vars));
  }

  /** Adds a run; call inside a transaction so it rolls back with the rest. */
  start(flow: Flow<any>, args: Vars): void {
    this.db.mustBeWritable();
    if (this.o.flows.get(flow.name) !== flow) throw new Error(`Flow ${flow.name} is not registered in "flows"`);
    const stored: Vars = {};
    const items: { name: string; table: Table<any>; id: string }[] = [];
    const now = this.o.clock();
    for (const [name, param] of Object.entries(flow.params)) {
      let value = args[name];
      if (param instanceof Schema) {
        value = normalize(param, fill(param, value, { values: {}, now: this.iso(), today: localDay(now) }) ?? null);
        assertFits(param, value, `${flow.name}.${name}`);
        stored[name] = value;
      } else {
        const id = (value as { id?: unknown } | null | undefined)?.id;
        // One removed in this same request or step is still a fair thing to pass: its values are kept.
        if (typeof id !== 'string' || (!this.o.store.get(param, id, this.iso()) && !this.db.removed.has(`${param.name}/${id}`))) {
          throw new Error(`Flow ${flow.name}: ${name} is not a stored ${param.name} item`);
        }
        stored[name] = id;
        items.push({ name, table: param, id });
      }
    }
    const run = randomUUID();
    this.db.run(
      `INSERT INTO lk_runs (id, flow, args, signature, status, due, created, updated) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
      run, flow.name, toJson(stored), flow.signature, now, now, now,
    );
    if (!items.length) return;
    // Under whatever name a row is removed, before the run or after it, the flow reads what the row held.
    this.db.beforeCommit(() => {
      let kept = false;
      for (const { name, table, id } of items) {
        const was = this.db.removed.get(`${table.name}/${id}`);
        if (was === undefined) continue;
        // Its pictures are deleted with it, so they are left out, and named so that using one is an error.
        const gone = Object.entries(was as Record<string, unknown>).filter(([, value]) => value instanceof Photo).map(([key]) => key);
        stored[name] = gone.length ? { kept: { ...(was as object), ...Object.fromEntries(gone.map((key) => [key, null])) }, gone } : { kept: was };
        kept = true;
      }
      if (kept) this.db.run('UPDATE lk_runs SET args = ? WHERE id = ?', toJson(stored), run);
    });
  }

  private schedule(): void {
    const now = this.o.clock();
    for (const flow of this.o.flows.values()) {
      const { everyMs, at } = flow;
      if (everyMs === null && !at) continue;
      const isDue = () => (this.db.get<{ next: number }>('SELECT next FROM lk_every WHERE flow = ?', flow.name)?.next ?? Infinity) <= now;
      if (!isDue()) continue;
      this.db.tx(() => {
        if (!isDue()) return;
        // Missed times are not replayed, and a run still going is not doubled.
        this.db.run('UPDATE lk_every SET next = ? WHERE flow = ?', at ? nextAt(at, now) : now + everyMs!, flow.name);
        const busy = this.db.get(`SELECT 1 FROM lk_runs WHERE flow = ? AND status IN ('active', 'asking') LIMIT 1`, flow.name);
        if (!busy) this.start(flow, {});
      });
    }
  }

  /** Takes due runs, never more than `perFlow` of one flow, oldest first. */
  private claim(): { id: string; flow: string }[] {
    const free = this.o.concurrency - this.active.size;
    if (free <= 0) return [];
    const now = this.o.clock();
    const due = () => {
      const found: { id: string; flow: string; due: number; created: number }[] = [];
      for (const name of this.o.flows.keys()) {
        const mine = [...this.active.entries()].filter(([, run]) => run.flow === name).map(([id]) => id);
        const room = Math.min(this.o.perFlow - mine.length, free);
        if (room <= 0) continue;
        const rows = this.db.all<{ id: string; flow: string; due: number; created: number }>(
          `SELECT id, flow, due, created FROM lk_runs WHERE status = 'active' AND flow = ? AND due <= ? AND lease <= ?
           ORDER BY due, created LIMIT ?`,
          name, now, now, room + mine.length,
        );
        // Never take a run this process is already on, even if its lease looks expired.
        found.push(...rows.filter((row) => !this.active.has(row.id)).slice(0, room));
      }
      return found.sort((a, b) => a.due - b.due || a.created - b.created).slice(0, free);
    };
    if (!due().length) return [];
    return this.db.tx(
      () => {
        const taken = due();
        for (const run of taken) this.db.run('UPDATE lk_runs SET owner = ?, lease = ? WHERE id = ?', this.owner, now + this.o.leaseMs, run.id);
        return taken;
      },
      { busyMs: 100 },
    );
  }

  /** Deletes a small batch of old history; comes back soon while there is more. */
  private prune(): void {
    const now = this.o.clock();
    if (now < this.pruneAt) return;
    const before = now - this.o.keepMs;
    const old = `SELECT id FROM lk_runs WHERE status IN ('done', 'failed', 'stopped') AND updated < ? LIMIT 100`;
    const mail = `SELECT key FROM lk_outbox WHERE created < ? LIMIT 100`;
    let more = false;
    if (Number.isFinite(before) && (this.db.get(old, before) || this.db.get(mail, before))) {
      this.db.tx(
        () => {
          const runs = this.db.all<{ id: string }>(old, before);
          for (const { id } of runs) {
            for (const table of ['lk_steps', 'lk_items', 'lk_asks']) this.db.run(`DELETE FROM ${table} WHERE run = ?`, id);
            this.db.run('DELETE FROM lk_runs WHERE id = ?', id);
          }
          const sent = this.db.run(`DELETE FROM lk_outbox WHERE key IN (${mail})`, before);
          more = runs.length === 100 || sent === 100;
        },
        { busyMs: 100 },
      );
    }
    this.pruneAt = more ? now : now + 60_000;
  }

  /** Starts whatever is due, without waiting for it. */
  pump(): void {
    if (this.stopping) return;
    try {
      this.schedule();
      for (const { id, flow } of this.claim()) {
        const work = this.advance(id).then(
          (clean) => {
            this.active.delete(id);
            if (clean && this.o.repump) setImmediate(() => this.pump());
          },
          (error: unknown) => {
            this.active.delete(id);
            if (error instanceof LostLease) return;
            this.o.log(`Flow run ${id} interrupted: ${describe(error)}`);
            this.release(id);
          },
        );
        this.active.set(id, { flow, work });
      }
      this.prune();
    } catch (error) {
      // Another writer is busy; the next pump tries again.
      if (!isBusy(error)) this.o.log(`Flow scheduler: ${describe(error)}`);
    }
  }

  /** Does everything that is due now. */
  async tick(): Promise<void> {
    for (let rounds = 0; rounds < 10_000; rounds++) {
      this.pump();
      if (!this.active.size) return;
      await Promise.race([...this.active.values()].map((run) => run.work));
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await Promise.all([...this.active.values()].map((run) => run.work));
  }

  private release(id: string): void {
    try {
      this.db.run('UPDATE lk_runs SET owner = NULL, lease = 0 WHERE id = ? AND owner = ?', id, this.owner);
    } catch {
      // The lease expires by itself.
    }
  }

  private renew(id: string): boolean {
    return this.db.run('UPDATE lk_runs SET lease = ? WHERE id = ? AND owner = ?', this.o.clock() + this.o.leaseMs, id, this.owner) === 1;
  }

  /** A transaction that only happens while this process still holds the run. */
  private held<T>(id: string, work: () => T): T {
    return this.db.tx(() => {
      if (!this.renew(id)) throw new LostLease();
      return work();
    });
  }

  /** Writes what already happened (a sent message, a failed attempt), for as long as it takes. */
  private async persist<T>(id: string, work: () => T): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return this.held(id, work);
      } catch (error) {
        if (error instanceof LostLease || this.stopping) throw error;
        this.o.log(`Flow run ${id}: could not record a step, trying again: ${describe(error)}`);
        await sleep(Math.min(20 * attempt, 1000));
      }
    }
  }

  private settle(id: string, status: string, due: number, error: string | null): void {
    // A run that ends well keeps no error from an earlier attempt.
    this.db.run(
      `UPDATE lk_runs SET status = ?, due = ?, error = CASE WHEN ? = 'done' THEN NULL ELSE coalesce(?, error) END,
       owner = NULL, lease = 0, updated = ? WHERE id = ?`,
      status, due, status, error, this.o.clock(), id,
    );
  }

  private row(run: string, path: string): StepRow | undefined {
    return this.db.get<StepRow>(
      'SELECT status, attempts, due, position, result FROM lk_steps WHERE run = ? AND step = ?', run, path);
  }

  /** The run is done; items that failed on the way are kept in its error. */
  private finish(run: Run): void {
    const summary = this.held(run.id, () => {
      const failed = this.db.all<{ error: string }>(
        `SELECT error FROM lk_steps WHERE run = ? AND status = 'failed' AND result = ? ORDER BY rowid`, run.id, ENDED_ITEM);
      this.settle(run.id, 'done', 0, null);
      if (!failed.length) return null;
      const text = `${failed.length} item${failed.length === 1 ? '' : 's'} failed; first: ${failed[0]!.error}`;
      this.db.run('UPDATE lk_runs SET error = ? WHERE id = ?', text, run.id);
      return text;
    });
    if (summary) this.o.log(`Flow ${run.flow} run ${run.id} done, but ${summary}`);
  }

  /** Moves a `for` past the item it is on; call inside a transaction. */
  private endItem(run: string, loop: Loop): void {
    this.write(run, loop.path, 'each', { position: loop.position + 1 });
  }

  /** Works on one run until it ends or has to wait. False if it was set aside because of trouble. */
  private async advance(id: string): Promise<boolean> {
    const run = this.db.get<Run>('SELECT id, flow, args, signature FROM lk_runs WHERE id = ?', id)!;
    const flow = this.o.flows.get(run.flow)!;
    if (run.signature !== flow.signature) {
      const error = 'The flow changed since this run started';
      this.o.log(`Flow ${flow.name} run ${id} failed: ${error}`);
      this.held(id, () => this.settle(id, 'failed', 0, error));
      return true;
    }
    const args = JSON.parse(run.args) as Vars;
    const scope: Scope = {
      names: new Map(
        Object.entries(flow.params).map(([name, param]) => [
          name,
          param instanceof Schema ? { value: args[name] } : typeof args[name] === 'string' ? { table: param, id: args[name] } : { table: param, ...held(args[name]) },
        ]),
      ),
      guards: [],
    };
    while (!this.stopping) {
      // Read once per pass: cheap lookups by key, so a long loop costs the same for every item.
      const cache = new Map<string, StepRow | undefined>();
      const rows: Rows = (path) => {
        if (!cache.has(path)) cache.set(path, this.row(id, path));
        return cache.get(path);
      };
      const next = this.find(id, flow.steps, '', scope, rows);
      if (!next) {
        this.finish(run);
        return true;
      }
      const outcome = await this.execute(run, next);
      if (outcome !== 'continue') return outcome === 'waiting';
      // Let requests in between steps of a long flow.
      await new Promise((done) => setImmediate(done));
    }
    this.release(id);
    return true;
  }

  /** The next thing to do. */
  private find(run: string, steps: Step[], prefix: string, scope: Scope, rows: Rows): Next | null {
    const inside = (name: string, binding: Binding): Scope => ({ ...scope, names: new Map(scope.names).set(name, binding) });
    for (const [index, step] of steps.entries()) {
      const path = `${prefix}${index}`;
      const row = rows(path);
      const here: Next = { do: 'step', step, path, scope };
      let next: Next | null = null;
      if (step.kind === 'when' || step.kind === 'let') {
        if (!row) return here;
        const result = JSON.parse(row.result!) as unknown;
        if (step.kind === 'let') next = this.find(run, step.then, `${path}.`, inside(step.name, { value: result }), rows);
        else if (result) next = this.find(run, step.then, `${path}.`, scope, rows);
      } else if (step.kind === 'add' || step.kind === 'load') {
        if (!row || (row.status !== 'done' && row.status !== 'failed')) return here;
        if (row.status === 'failed' && step.onFail) next = this.find(run, step.onFail, `${path}!`, scope, rows);
        if (next) return next;
        const id = row.status === 'done' ? (JSON.parse(row.result!) as string | null) : null;
        const binding: Binding = id ? { table: step.table, id, loop: scope.loop } : { absent: true, loop: scope.loop };
        next = this.find(run, step.then, `${path}.`, inside(step.name, binding), rows);
      } else if (step.kind === 'each') {
        if (!row) return here;
        if (row.position >= (JSON.parse(row.result!) as number)) continue;
        const item = JSON.parse(
          this.db.get<{ value: string }>(
            'SELECT value FROM lk_items WHERE run = ? AND step = ? AND position = ?', run, path, row.position)!.value,
        ) as unknown;
        const at = `${path}[${row.position}]`;
        const done: Next = { do: 'advance', path, position: row.position + 1 };
        const loop = { path, position: row.position };
        const binding: Binding = step.table ? { table: step.table, id: item as string, loop } : { value: item };
        const guard = step.still && { path: at, name: step.name, still: step.still };
        const own: Scope = { ...inside(step.name, binding), loop, guards: guard ? [...scope.guards, guard] : scope.guards };
        if (step.table) {
          // Whether an item gets a turn is decided once, before its first step.
          const state = rows(at)?.status;
          if (!state) return { do: 'start', path: at, scope: own, name: step.name, table: step.table, id: item as string, still: step.still };
          if (state === 'skipped') return done;
        }
        return this.find(run, step.then, `${at}.`, own, rows) ?? done;
      } else if (row?.status === 'failed') {
        if (step.onFail) next = this.find(run, step.onFail, `${path}!`, scope, rows);
      } else if (row?.status !== 'done') {
        return here;
      }
      if (next) return next;
    }
    return null;
  }

  /** What step functions see. A table item is loaded when it is first read, and only then can it be missing. */
  private vars(scope: Scope, data: Data): Vars {
    const vars: Vars = {};
    for (const [name, binding] of scope.names) {
      let read: { value: unknown } | undefined;
      const load = (): unknown => {
        if ('value' in binding) return structuredClone(binding.value);
        let item: unknown = 'absent' in binding ? null : data.get(binding.table, binding.id);
        if (!item && !('absent' in binding) && binding.kept) {
          item = structuredClone(binding.kept) as Record<string, unknown>;
          for (const key of binding.gone ?? []) (item as Record<string, unknown>)[key] = new GonePhoto();
          // So that this step may hand it on to another flow.
          this.db.removed.set(`${binding.table.name}/${binding.id}`, item);
        }
        if (!item) throw new Gone(`${name} is gone`, binding.loop);
        return item;
      };
      Object.defineProperty(vars, name, { enumerable: true, get: () => (read ??= { value: load() }).value });
    }
    return vars;
  }

  private write(run: string, path: string, kind: string, change: Partial<StepRow> & { error?: string }): void {
    const row: StepRow = { status: 'done', attempts: 0, due: null, position: 0, result: null, ...this.row(run, path), ...change };
    const now = this.o.clock();
    const over = row.status === 'done' || row.status === 'failed' || row.status === 'skipped' ? now : null;
    this.db.run(
      `INSERT INTO lk_steps (run, step, kind, status, attempts, due, position, result, error, started, finished)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (run, step) DO UPDATE SET status = excluded.status, attempts = excluded.attempts, due = excluded.due,
         position = excluded.position, result = excluded.result, error = coalesce(excluded.error, error),
         finished = excluded.finished`,
      run, path, kind, row.status, row.attempts, row.due, row.position, row.result, change.error ?? null, now, over,
    );
  }

  /** Runs one thing. 'waiting' and 'aside' both give the run back. */
  private async execute(run: Run, next: Next): Promise<'continue' | 'waiting' | 'aside'> {
    const id = run.id;
    try {
      if (next.do === 'advance') {
        this.held(id, () => this.write(id, next.path, 'each', { position: next.position }));
        return 'continue';
      }
      if (next.do === 'start') {
        const { name, table, still } = next;
        this.held(id, () => {
          const data = this.data();
          const vars = this.vars(next.scope, data);
          const keep = data.get(table, next.id) !== null && (!still || Boolean(still(vars[name], vars, data)));
          // 'started' means the condition is asked once more, by the item's first database step.
          this.write(id, next.path, 'item', { status: !keep ? 'skipped' : still ? 'started' : 'done' });
        });
        return 'continue';
      }
      const { step, path, scope } = next;
      const before = this.row(id, path);
      if (before?.due && before.due > this.o.clock()) {
        this.held(id, () => this.settle(id, 'active', before.due!, null));
        return 'waiting';
      }
      const record = (change: Partial<StepRow>) => this.write(id, path, step.kind, change);
      switch (step.kind) {
        case 'wait':
          return this.held(id, () => {
            if (before) {
              record({ status: 'done', due: null });
              return 'continue';
            }
            const due = this.o.clock() + step.ms;
            record({ status: 'waiting', due });
            this.settle(id, 'active', due, null);
            return 'waiting';
          });
        case 'do':
        case 'add':
        case 'load':
        case 'when':
        case 'let':
        case 'each':
          this.held(id, () => {
            const data = this.data();
            const vars = this.vars(scope, data);
            if ((step.kind === 'do' || step.kind === 'add') && !this.stillWanted(id, scope, vars, data)) return;
            let result: unknown = null;
            if (step.kind === 'do') {
              const done: unknown = step.work(vars, data);
              if (typeof (done as { then?: unknown } | undefined)?.then === 'function') {
                (done as Promise<unknown>).then(undefined, () => {});
                throw new Error('Database steps must be synchronous');
              }
            } else if (step.kind === 'add') {
              if (!step.when || step.when(vars, data)) result = data.add(step.table, step.fields(vars, data) as never).id;
            } else if (step.kind === 'load') {
              if (!step.when || step.when(vars, data)) {
                const key = step.id(vars, data) as string;
                if (!data.get(step.table, key)) throw new Gone(`${step.name} is gone`, scope.loop);
                result = key;
              }
            } else if (step.kind === 'when') result = Boolean(step.test(vars, data));
            else if (step.kind === 'let') result = step.value(vars, data) ?? null;
            else {
              const list = step.list(vars, data);
              list.forEach((item, position) => {
                const value = step.table ? (item as { id: string }).id : item;
                this.db.run('INSERT INTO lk_items (run, step, position, value) VALUES (?, ?, ?, ?)', id, path, position, kept(value ?? null));
              });
              result = list.length;
            }
            record({ status: 'done', due: null, result: kept(result) });
          });
          return 'continue';
        case 'ask':
          return this.held(id, () => {
            const data = this.data();
            const question = String(step.question(this.vars(scope, data), data));
            this.db.run(
              'INSERT INTO lk_asks (id, run, step, role, question, created) VALUES (?, ?, ?, ?, ?, ?)',
              randomUUID(), id, path, step.role, question, this.o.clock(),
            );
            record({ status: 'waiting' });
            this.settle(id, 'asking', 0, null);
            return 'waiting';
          });
        case 'email':
        case 'post':
          return await this.external(run, next, step);
      }
    } catch (error) {
      if (error instanceof LostLease) throw error;
      // Shutting down with the database in trouble: record nothing, the step is taken up again after restart.
      if (this.stopping) {
        this.release(id);
        return 'aside';
      }
      // Nothing was written, so nothing is counted: give the run back and take it again later.
      if (isBusy(error)) {
        this.release(id);
        return 'aside';
      }
      if (error instanceof Gone) {
        // Reading a removed item moves the loop on, and outside a loop ends the flow.
        const { loop } = error;
        if (loop) {
          await this.persist(id, () => this.endItem(id, loop));
          return 'continue';
        }
        await this.persist(id, () => this.settle(id, 'stopped', 0, error.message));
        return 'waiting';
      }
      // An item's condition threw: that ends the item, not the flow.
      if (next.do === 'start' && next.scope.loop) {
        const { loop } = next.scope;
        await this.persist(id, () => {
          this.write(id, next.path, 'condition', { status: 'failed', result: ENDED_ITEM, error: describe(error) });
          this.endItem(id, loop);
        });
        this.o.log(`Flow ${run.flow} run ${id} item ${next.path} failed: ${describe(error)}`);
        return 'continue';
      }
      if (next.do !== 'step') {
        await this.persist(id, () => this.settle(id, 'failed', 0, describe(error)));
        this.o.log(`Flow ${run.flow} run ${id} failed: ${describe(error)}`);
        return 'waiting';
      }
      return this.failed(run, next, error, true);
    }
  }

  /** Re-asks the `for` conditions of items not yet changed by a database step, in that step's transaction. */
  private stillWanted(run: string, scope: Scope, vars: Vars, data: Data): boolean {
    for (const guard of scope.guards) {
      if (this.row(run, guard.path)?.status !== 'started') continue;
      const keep = guard.still(vars[guard.name], vars, data);
      this.write(run, guard.path, 'item', { status: keep ? 'done' : 'skipped' });
      if (!keep) return false;
    }
    return true;
  }

  /** `email` and `POST`. A step with `retry n` is tried n+1 times; one crash may add one more. */
  private async external(
    run: Run,
    next: Extract<Next, { do: 'step' }>,
    step: Extract<Step, { kind: 'email' | 'post' }>,
  ): Promise<'continue' | 'waiting' | 'aside'> {
    const { path, scope } = next;
    const id = run.id;
    const retries = step.retry ?? 0;
    // Counted before the call, so an attempt that never returns still counts. The message is fixed at the first
    // attempt, so a repeat with the same key sends the same thing.
    const payload = this.held(id, () => {
      const before = this.row(id, path);
      if (before?.status === 'running' && before.attempts >= retries + 2) return null;
      const data = this.data();
      const vars = this.vars(scope, data);
      // A repeat sends the stored message, but not about an item that has since been removed.
      if (before?.result) {
        try {
          if (step.kind === 'email') step.message(vars, data);
          else step.body(vars, data);
        } catch (error) {
          if (error instanceof Gone) throw error;
        }
      }
      const text = before?.result ?? kept(step.kind === 'email' ? step.message(vars, data) : step.body(vars, data));
      this.write(id, path, step.kind, { status: 'running', attempts: (before?.attempts ?? 0) + 1, due: null, result: text });
      return text;
    });
    if (payload === null) return this.failed(run, next, new Error('Interrupted, and no attempts are left'), false);

    const beat = setInterval(() => {
      try {
        this.renew(id);
      } catch {
        // Tried again on the next beat.
      }
    }, Math.max(20, this.o.leaseMs / 3));
    try {
      try {
        const key = `${id}:${path}`;
        if (step.kind === 'post') await post(step.url, payload, key, this.o);
        else {
          const message = JSON.parse(payload) as Email;
          if (!isEmail(message.to)) throw new Error('Not an email address');
          const subject = String(message.subject).replace(/[\r\n]+/g, ' ');
          await within(this.o.send({ to: message.to, subject, body: message.body, key }), this.o.timeoutMs);
        }
      } catch (error) {
        return await this.failed(run, next, error, false);
      }
      // It went out: from here only the record is repeated, never the call.
      await this.persist(id, () => this.write(id, path, step.kind, { status: 'done' }));
      return 'continue';
    } finally {
      clearInterval(beat);
    }
  }

  /** Records a failed attempt; `uncounted` if the attempt was not already counted when it started. */
  private async failed(
    run: Run,
    next: Extract<Next, { do: 'step' }>,
    error: unknown,
    uncounted: boolean,
  ): Promise<'continue' | 'waiting'> {
    const { step, path, scope: { loop } } = next;
    const message = describe(error);
    const [outcome, attempts] = await this.persist(run.id, () => {
      const attempts = (this.row(run.id, path)?.attempts ?? 0) + (uncounted ? 1 : 0);
      if (attempts <= (step.retry ?? 0)) {
        const due = this.o.clock() + Math.min(this.o.backoffMs * 2 ** (attempts - 1), 3_600_000);
        this.write(run.id, path, step.kind, { status: 'retry', attempts, due, error: message });
        this.settle(run.id, 'active', due, message);
        return ['waiting', attempts] as const;
      }
      // Without `on fail`, a failure inside a `for` ends this item and goes on with the next.
      const ends = !step.onFail && loop;
      this.write(run.id, path, step.kind, { status: 'failed', attempts, due: null, error: message, ...(ends ? { result: ENDED_ITEM } : {}) });
      if (ends) this.endItem(run.id, ends);
      if (step.onFail || ends) return ['continue', attempts] as const;
      this.settle(run.id, 'failed', 0, message);
      return ['waiting', attempts] as const;
    });
    this.o.log(`Flow ${run.flow} run ${run.id} step ${path} (${step.kind}) failed, attempt ${attempts}: ${message}`);
    return outcome;
  }

  /** Records a person's answer; call inside a transaction. */
  answer(ask: { id: string; run: string; step: string }, yes: boolean, user: string): void {
    const now = this.o.clock();
    this.db.run('UPDATE lk_asks SET answer = ?, answeredBy = ?, answered = ? WHERE id = ?', yes ? 'yes' : 'no', user, now, ask.id);
    this.db.run(
      `UPDATE lk_steps SET status = 'done', result = ?, finished = ? WHERE run = ? AND step = ?`,
      JSON.stringify(yes), now, ask.run, ask.step,
    );
    this.settle(ask.run, yes ? 'active' : 'stopped', yes ? now : 0, null);
  }
}

/** A sender that never answers must not hold the flow or a shutdown. */
export async function within(work: void | Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Sending email timed out after ${ms} ms`)), ms);
  });
  try {
    await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
