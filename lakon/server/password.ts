// Passwords, for an app whose users have a `Password`: an opaque value, and what is stored of one.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { HttpError } from './errors.ts';

/** About 32 MB and a sixth of a second a time. */
const COST = { N: 2 ** 15, r: 8, p: 3 };
const MAXMEM = 64 * 1024 * 1024;
/** Hashed at once. */
const AT_ONCE = 2;
/** Of one network, in line or being hashed: the rest of its requests wait aside, so that they crowd out nobody. */
const PER_NETWORK = 2;
/** Waiting aside, for one network and for all of them, and in each line. Past that the caller is told to come back. */
const ASIDE = 24;
const ALL_ASIDE = 200;
const LINE = 64;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;

/** Among the most used of those long enough, compared whatever their case. */
const COMMON = new Set(
  ('password password1 password12 password123 passw0rd 12345678 123456789 1234567890 11111111 00000000 87654321 ' +
    'qwertyui qwerty123 qwertyuiop 1qaz2wsx 1q2w3e4r 1q2w3e4r5t q1w2e3r4 q1w2e3r4t5 asdfghjk asdfghjkl zxcvbnm1 abc12345 abcd1234 ' +
    'iloveyou iloveyou1 sunshine sunshine1 princess princess1 football football1 baseball superman trustno1 welcome1 welcome123 ' +
    'liverpool arsenal1 chelsea1 charlie1 jennifer michelle computer internet whatever starwars letmein1 letmein123 monkey123 ' +
    'dragon123 master123 admin123 administrator changeme changeme1 password! p@ssw0rd p@ssword passpass qazwsxedc 123123123 123321123 ' +
    '12341234 123qweasd qwe12345 aa123456 a1234567 a12345678 abcdefgh').split(' '),
);

/** The `text` is kept only until it is hashed; nothing gives it back. */
export class Password {
  /** The input it was sent as, for what is said about it. */
  readonly at: string;
  #text: string;
  #folded: string;
  #stored: string | undefined;

  constructor(text: string, at: string) {
    this.at = at;
    this.#text = text;
    this.#folded = fold(text);
  }

  /** Whether it is this text, whatever the case: for refusing someone's own email. */
  is(text: string): boolean {
    return this.#folded === fold(text);
  }

  /** Works it out, once. Never inside a transaction: it takes too long. */
  async hash(lane: Lane, network: string, gone?: AbortSignal): Promise<void> {
    if (this.#stored !== undefined) return;
    const salt = randomBytes(16);
    const key = await inTurn(lane, network, gone, () => derive(this.#text, salt, COST));
    this.#stored = `scrypt$${COST.N}$${COST.r}$${COST.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
    this.#text = '';
  }

  /** What is written to the database. */
  get stored(): string {
    if (this.#stored === undefined) throw new Error('This password has not been hashed yet');
    return this.#stored;
  }

  /** Whether it is the one `stored` was made from. `null` costs the same, and is never right. */
  async matches(stored: string | null, network: string, gone?: AbortSignal): Promise<boolean> {
    const [, N, r, p, salt, key] = (stored ?? '').split('$');
    const cost = stored === null ? COST : { N: Number(N), r: Number(r), p: Number(p) };
    const wanted = stored === null ? Buffer.alloc(32) : Buffer.from(key!, 'base64url');
    const found = await inTurn('signin', network, gone, () => derive(this.#text, stored === null ? NOBODY : Buffer.from(salt!, 'base64url'), cost));
    return timingSafeEqual(found, wanted) && stored !== null;
  }

  toString(): string {
    throw new TypeError('A password cannot be read as text');
  }

  [Symbol.toPrimitive](): never {
    throw new TypeError('A password cannot be read as text');
  }

  toJSON(): null {
    return null;
  }
}

/** A salt for the hashing done when there is nothing to compare with. */
const NOBODY = randomBytes(16);

const fold = (text: string) => createHash('sha256').update(text.normalize('NFC').toLowerCase()).digest('hex');

/** Why `text`, already in NFC, cannot be a new password; nothing when it can. */
export function weak(text: string): string | undefined {
  const size = [...text].length;
  if (size < PASSWORD_MIN) return `Use ${PASSWORD_MIN} characters or more`;
  if (size > PASSWORD_MAX) return `Use ${PASSWORD_MAX} characters or fewer`;
  if (COMMON.has(text.toLowerCase()) || /^(.)\1*$/su.test(text)) return 'That password is too common';
  return undefined;
}

const derive = (text: string, salt: Buffer, cost: { N: number; r: number; p: number }) =>
  new Promise<Buffer>((done, failed) => scrypt(text, salt, 32, { ...cost, maxmem: MAXMEM }, (error, key) => (error ? failed(error) : done(key))));

/** One turn at hashing is 503: the server is busy, and the request may be sent again. */
export class Busy extends HttpError {
  constructor() {
    super(503, 'Busy, try again');
  }
}

/** Signing in and writing a new person wait apart: a flood of one does not fill the other's line. */
export type Lane = 'signin' | 'write';
/** Each line by network, which take their turns one after another. */
const lines: Record<Lane, Map<string, (() => void)[]>> = { signin: new Map(), write: new Map() };
/** How many of a network's are in line or being hashed, and those of it that wait aside. */
const networks = new Map<string, { in: number; aside: (() => void)[] }>();
let asideInAll = 0;
let running = 0;
let last: Lane = 'write';

const waiting = (lane: Lane) => [...lines[lane].values()].reduce((sum, jobs) => sum + jobs.length, 0);

/** Starts what can be started: the two lines in turn, and in a line the network that has waited longest. */
function next(): void {
  while (running < AT_ONCE) {
    const other: Lane = last === 'signin' ? 'write' : 'signin';
    const lane = lines[other].size ? other : last;
    const first = lines[lane].entries().next().value;
    if (!first) return;
    const [network, jobs] = first;
    lines[lane].delete(network);
    const start = jobs.shift()!;
    // To the back of the line.
    if (jobs.length) lines[lane].set(network, jobs);
    last = lane;
    running++;
    start();
  }
}

/** Waits in `queue` to be started. One whose caller hangs up leaves it, and is turned away. */
const wait = (queue: (() => void)[], gone: AbortSignal | undefined, empty?: () => void) =>
  new Promise<void>((done, left) => {
    if (gone?.aborted) return left(new Busy());
    const leave = () => {
      queue.splice(queue.indexOf(start), 1);
      if (!queue.length) empty?.();
      left(new Busy());
    };
    const start = () => {
      gone?.removeEventListener('abort', leave);
      done();
    };
    gone?.addEventListener('abort', leave, { once: true });
    queue.push(start);
  });

async function inTurn<T>(lane: Lane, network: string, gone: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  if (gone?.aborted) throw new Busy();
  let mine = networks.get(network);
  if (!mine) networks.set(network, (mine = { in: 0, aside: [] }));
  if (mine.in < PER_NETWORK) mine.in++;
  else {
    if (mine.aside.length >= ASIDE || asideInAll >= ALL_ASIDE) throw new Busy();
    asideInAll++;
    // The place is handed over by the one who leaves, so `in` stays as it is.
    try {
      await wait(mine.aside, gone);
    } finally {
      asideInAll--;
    }
  }
  try {
    if (waiting(lane) >= LINE) throw new Busy();
    let jobs = lines[lane].get(network);
    if (!jobs) lines[lane].set(network, (jobs = []));
    const own = jobs;
    const started = wait(own, gone, () => {
      if (lines[lane].get(network) === own) lines[lane].delete(network);
    });
    next();
    await started;
    try {
      // Hung up between being started and getting here.
      if (gone?.aborted) throw new Busy();
      return await work();
    } finally {
      running--;
      next();
    }
  } finally {
    const go = mine.aside.shift();
    if (go) go();
    else if (!--mine.in) networks.delete(network);
  }
}
