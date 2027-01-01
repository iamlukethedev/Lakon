// One description of values, used for inputs, table rows and flow arguments.
import { isStoredUrl, isUrl, piled, textLength } from './chars.ts';
import { Password, PASSWORD_MAX, PASSWORD_MIN, weak } from './password.ts';
import { Photo, readUpload } from './photos.ts';

export type Env = { values: Record<string, unknown>; now: string; today: string };
type Lazy<T> = T | ((env: Env) => T | null);
type Kind = 'text' | 'number' | 'bool' | 'money' | 'date' | 'dateTime' | 'id' | 'email' | 'url' | 'choice' | 'photo' | 'password' | 'list' | 'object';

type PasswordOptions = {
  typed?: boolean;
  minimum?: number;
  maximum?: number;
  noSpaces?: boolean;
  passwordChars?: true | string;
  passwordMessages?: Partial<Record<'label' | 'required' | 'min' | 'max' | 'noSpaces' | 'passwordChars', string>>;
};

type Rules = PasswordOptions & {
  optional?: boolean;
  fallback?: Lazy<unknown>;
  min?: Lazy<number | string>;
  max?: Lazy<number | string>;
  /** A number without a fraction. */
  whole?: boolean;
  exact?: boolean;
  /** A picture anyone may see. */
  public?: boolean;
  /** What money is in, for what is said about it. */
  currency?: string;
  choices?: readonly string[];
  item?: Schema<unknown>;
  shape?: Shape;
};

export class Schema<T> {
  declare readonly type: T;
  readonly kind: Kind;
  readonly rules: Rules;

  constructor(kind: Kind, rules: Rules = {}) {
    this.kind = kind;
    this.rules = rules;
  }

  /** `T?` */
  optional(): Schema<T | null> {
    return new Schema(this.kind, { ...this.rules, optional: true });
  }

  /** `= value`, used when the field is absent or null. */
  default(value: Lazy<NonNullable<T>>): Schema<T> {
    return new Schema(this.kind, { ...this.rules, fallback: value });
  }

  /** Smallest number or day; shortest text or list. */
  min(bound: Lazy<number | string>): Schema<T> {
    return new Schema(this.kind, { ...this.rules, min: bound });
  }

  max(bound: Lazy<number | string>): Schema<T> {
    return new Schema(this.kind, { ...this.rules, max: bound });
  }

  exact(): Schema<T> {
    return new Schema(this.kind, { ...this.rules, exact: true });
  }

  whole(): Schema<T> {
    return new Schema(this.kind, { ...this.rules, whole: true });
  }

  /** `public`, of a picture: people who are not signed in may see it. */
  public(): Schema<T> {
    return new Schema(this.kind, { ...this.rules, public: true });
  }
}

export type Shape = Record<string, Schema<unknown>>;
export type Values<S extends Shape> = { [K in keyof S]: S[K]['type'] };

export const t = {
  text: () => new Schema<string>('text'),
  number: () => new Schema<number>('number'),
  bool: () => new Schema<boolean>('bool'),
  money: (currency = 'GBP') => new Schema<number>('money', { currency }),
  date: () => new Schema<string>('date'),
  dateTime: () => new Schema<string>('dateTime'),
  id: () => new Schema<string>('id'),
  email: () => new Schema<string>('email'),
  url: () => new Schema<string>('url'),
  photo: () => new Schema<Photo>('photo'),
  /** A new password; `{ typed: true }` is one typed to sign in. */
  password: (options: PasswordOptions = {}) => new Schema<Password>('password', {
    typed: options.typed, noSpaces: options.noSpaces, passwordChars: options.passwordChars,
    minimum: options.minimum, maximum: options.maximum, passwordMessages: options.passwordMessages,
  }),
  choice: <const C extends readonly string[]>(...choices: C) => new Schema<C[number]>('choice', { choices }),
  list: <T>(item: Schema<T>) => new Schema<T[]>('list', { item }),
  object: <S extends Shape>(shape: S) => new Schema<Values<S>>('object', { shape }),
};

const EMAIL = /^[^\s\p{Cc}@<>(),;:"\\]+@[^\s\p{Cc}@<>(),;:"\\.]+(\.[^\s\p{Cc}@<>(),;:"\\.]+)+$/u;
const DECIMAL = /^-?(\d+(\.\d+)?|\.\d+)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,9})?)?(Z|[+-]([01]\d|2[0-3]):?[0-5]\d)$/;

export const isEmail = (value: string): boolean => value.length <= 254 && EMAIL.test(value);

/** One spelling of an email address, whatever its case or the way its accents are typed. */
export const foldEmail = (email: string): string => (piled(email) ? email : email.normalize('NFC').toLowerCase().normalize('NFC'));

/** Money is kept to 2 decimals, halves away from zero. */
export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return value;
  const scaled = Math.abs(value) * 100;
  // 15 digits drops the float error first: 1.005 * 100 is 100.49999999999999. Huge amounts need every digit.
  const cents = Math.round(scaled < 1e14 ? Number(scaled.toPrecision(15)) : scaled);
  return (Math.sign(value) * cents) / 100 || 0;
}

/** Whether an amount has nothing beyond the second decimal but the noise of floating point, as in 0.1 + 0.2. */
const isWholeCents = (value: number): boolean => Math.abs(roundMoney(value) - value) <= Math.abs(value) * 4 * Number.EPSILON;

/** The form money and email are kept in; anything else, and anything of the wrong type, is left alone. */
export function normalize(schema: Schema<unknown>, value: unknown): unknown {
  const { kind, rules } = schema;
  if (kind === 'money') return typeof value === 'number' ? roundMoney(value) : value;
  if (kind === 'email') return typeof value === 'string' ? foldEmail(value.trim()) : value;
  if (kind === 'url') return typeof value === 'string' ? value.trim() : value;
  if (kind === 'list' && Array.isArray(value)) return value.map((item) => normalize(rules.item!, item));
  if (kind === 'object' && isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, field]) => [key, Object.hasOwn(rules.shape!, key) ? normalize(rules.shape![key]!, field) : field]),
    );
  }
  return value;
}

function isDay(value: string): boolean {
  const match = DATE.exec(value);
  if (!match) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

function isDateTime(value: string): boolean {
  const match = DATE_TIME.exec(value);
  return match !== null && isDay(match[1]!);
}

export function localDay(value: string | number): string {
  const date = new Date(value);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A fixed value is copied, so one request cannot change the next one's default. */
export const resolve = <V>(value: Lazy<V> | undefined, env: Env): V | null | undefined =>
  typeof value === 'function' ? (value as (env: Env) => V | null)(env) : structuredClone(value);

type Problems = Map<string, string>;
const INVALID = Symbol('invalid');

type Mode = { env: Env; problems: Problems; query: boolean; /** A request's own body, the one place a picture arrives. */ upload?: boolean };

/** Whether there is a picture anywhere in a value of this shape. */
export const holdsPhoto = (schema: Schema<unknown>): boolean =>
  schema.kind === 'photo' || (schema.rules.item !== undefined && holdsPhoto(schema.rules.item)) || Object.values(schema.rules.shape ?? {}).some(holdsPhoto);

export const holdsPassword = (schema: Schema<unknown>): boolean =>
  schema.kind === 'password' || (schema.rules.item !== undefined && holdsPassword(schema.rules.item)) || Object.values(schema.rules.shape ?? {}).some(holdsPassword);

/** Checks the type of one value from a request. Returns INVALID after recording why. Bounds come after. */
function parse(schema: Schema<unknown>, value: unknown, at: string, mode: Mode): unknown {
  const { kind, rules } = schema;
  const bad = (message: string) => {
    mode.problems.set(at, message);
    return INVALID;
  };
  // A password is taken as it was typed: a space at either end is part of it.
  const messages = kind === 'password' && !rules.typed ? rules.passwordMessages : undefined;
  if (kind === 'password' && value === '') value = undefined;
  if (typeof value === 'string' && kind !== 'list' && kind !== 'object' && kind !== 'photo' && kind !== 'password') {
    const trimmed = value.trim();
    value = trimmed === '' ? undefined : kind === 'text' && rules.exact ? value : trimmed;
  }
  if (value === undefined || value === null) {
    if (rules.fallback !== undefined) return normalize(schema, resolve(rules.fallback, mode.env));
    return rules.optional ? null : bad(messages?.required ?? messages?.label ?? 'Required');
  }
  if (mode.query && typeof value === 'string') {
    if (kind === 'number' || kind === 'money') value = DECIMAL.test(value as string) ? Number(value) : NaN;
    else if (kind === 'bool') value = value === 'true' ? true : value === 'false' ? false : value;
  }

  switch (kind) {
    case 'password': {
      if (mode.query) return bad('Not allowed in a query string');
      if (typeof value !== 'string') return bad('Enter text');
      // Measured before it is put into one spelling, which takes long for marks piled up.
      if (value.length > PASSWORD_MAX * 8) return bad(`Use ${PASSWORD_MAX} characters or fewer`);
      if (LONE.test(value) || piled(value)) return bad('Not valid text');
      const text = value.normalize('NFC');
      if (!rules.typed) {
        const size = [...text].length;
        const minimum = rules.minimum ?? PASSWORD_MIN;
        const maximum = rules.maximum ?? PASSWORD_MAX;
        if (size < minimum) return bad(messages?.min ?? messages?.label ??
          (minimum > PASSWORD_MIN ? `Password must be at least ${minimum} characters.` : `Use ${minimum} characters or more`));
        if (size > maximum) return bad(messages?.max ?? messages?.label ?? `Use ${maximum} characters or fewer`);
        if (rules.noSpaces && /\s/u.test(text)) return bad(messages?.noSpaces ?? messages?.label ?? 'Use a password without spaces.');
        // Check the original characters. NFC would turn a Kelvin sign into an ASCII K.
        const allowed = rules.passwordChars;
        if (allowed !== undefined && (/[^!-~]/.test(value) ||
            (allowed !== true && [...value].some(ch => !/[a-zA-Z0-9]/.test(ch) && !allowed.includes(ch))))) {
          return bad(messages?.passwordChars ?? messages?.label ?? 'Invalid password.');
        }
      }
      const problem = rules.typed ? undefined : weak(text);
      return problem ? bad(problem) : new Password(text, at);
    }
    case 'photo': {
      if (!mode.upload || mode.query) return bad('A picture can only be uploaded');
      const read = readUpload(value);
      return typeof read === 'string' ? bad(read) : read;
    }
    case 'text':
    case 'id':
    case 'email':
    case 'url':
      if (typeof value !== 'string') return bad('Enter text');
      // Half of a character can be kept, and then no address can be made of it. Marks piled up are not writing.
      if (LONE.test(value) || piled(value)) return bad('Not valid text');
      if (kind === 'email') {
        const email = foldEmail(value);
        return isEmail(email) ? email : bad('Enter an email address');
      }
      if (kind === 'url') return isUrl(value) && URL.canParse(value) ? value : bad('Enter an address that starts with https://');
      if (kind === 'id' && value.length > 200) return bad('Not a valid id');
      return value;
    case 'number':
    case 'money':
      if (typeof value !== 'number' || !Number.isFinite(value)) return bad('Enter a number');
      // Past this a number cannot hold the pennies, and sums of them stop being numbers.
      if (kind === 'money' && Math.abs(value) > 1e13) return bad('That amount is too large');
      // Refused, not rounded: the sender meant a different amount from the one that would be kept.
      if (kind === 'money' && !isWholeCents(value)) return bad('At most 2 decimal places');
      return normalize(schema, value);
    case 'bool':
      return typeof value === 'boolean' ? value : bad('Enter yes or no');
    case 'date':
      return typeof value === 'string' && isDay(value) ? value : bad('Enter a date as YYYY-MM-DD');
    case 'dateTime': {
      // A time zone can push year 0000 or 9999 out of the four-digit form.
      const utc = typeof value === 'string' && isDateTime(value) ? new Date(value).toISOString() : '';
      return isDateTime(utc) ? utc : bad('Enter a date and time with a time zone');
    }
    case 'choice':
      return typeof value === 'string' && rules.choices!.includes(value) ? value : bad(`Choose one of: ${rules.choices!.join(', ')}`);
    case 'list': {
      if (!Array.isArray(value)) return bad('Enter a list');
      if (value.length > 10_000) return bad('Too many items');
      const items = value.map((item, index) => {
        const parsed = parse(rules.item!, item, `${at}.${index}`, mode);
        if (parsed !== INVALID) checkBounds(rules.item!, parsed, `${at}.${index}`, mode, mode.env.values);
        return parsed;
      });
      return items.includes(INVALID) ? INVALID : items;
    }
    case 'object':
      if (mode.query) return bad('Not allowed in a query string');
      if (!isRecord(value)) return bad('Enter an object');
      return parseShape(rules.shape!, value, `${at}.`, mode);
  }
}

/** A surrogate with no partner: with the `u` flag, a whole pair is not matched. */
const LONE = /\p{Surrogate}/u;
/** The text with each such half replaced, so that it can be put in an address. */
export const wellFormed = (text: string): string => text.replace(/\p{Surrogate}/gu, '\ufffd');
/**
 * A stored value as one part of an address. `encodeURIComponent` alone throws on half a character, and leaves
 * `.` and `..`, which a browser takes out of a path however they are written: those name nothing.
 */
export const urlPart = (value: unknown): string => {
  const text = String(value);
  return encodeURIComponent(text === '.' || text === '..' ? '\ufffd' : wellFormed(text));
};

/** `min` and `max`. A bound that reads a missing or bad field waits. */
function checkBounds(schema: Schema<unknown>, value: unknown, at: string, mode: Mode, siblings: Record<string, unknown>): void {
  const { kind, rules } = schema;
  if (value === null || value === undefined || value === INVALID) return;
  if (rules.whole && !Number.isInteger(value)) return void mode.problems.set(at, 'Must be a whole number');
  for (const side of ['min', 'max'] as const) {
    if (rules[side] === undefined) continue;
    let waits = false;
    const values = new Proxy({} as Record<string, unknown>, {
      get: (_, key) => {
        const found = typeof key === 'string' && Object.hasOwn(siblings, key) ? siblings[key] : undefined;
        if (found !== undefined && found !== null && found !== INVALID) return found;
        waits = true;
        return null;
      },
    });
    let bound: unknown;
    try {
      bound = resolve(rules[side], { ...mode.env, values });
    } catch {
      continue;
    }
    if (waits || (typeof bound !== 'number' && typeof bound !== 'string')) continue;
    const least = side === 'min';
    // Against a date and time, the moment counts; against a date, the local day.
    if (kind === 'dateTime' && typeof bound === 'string' && bound.length > 10) {
      const [moment, limit] = [Date.parse(value as string), Date.parse(bound)];
      if (least ? moment < limit : moment > limit) mode.problems.set(at, `Must be ${bound} or ${least ? 'later' : 'earlier'}`);
      continue;
    }
    if (kind === 'date' || kind === 'dateTime') {
      const day = kind === 'date' ? (value as string) : localDay(value as string);
      const limit = typeof bound === 'string' && bound.length > 10 ? localDay(bound) : String(bound);
      if (least ? day < limit : day > limit) mode.problems.set(at, `Must be ${limit} or ${least ? 'later' : 'earlier'}`);
      continue;
    }
    // Text is as long as the characters people see. One character can be piled up without end, so what may be
    // sent is bounded too, far above what any writing needs.
    const size = typeof value === 'number' ? value : typeof value === 'string' ? textLength(value) : (value as unknown[]).length;
    const piled = typeof value === 'string' && !least && value.length > (bound as number) * 32;
    if (!(least ? size < (bound as number) : size > (bound as number) || piled)) continue;
    const word = least ? 'at least' : 'at most';
    const unit = kind === 'number' || kind === 'money' ? '' : kind === 'list' ? ' items' : ' characters';
    // As the app writes it: £0.10, not 0.1.
    const shown = kind === 'money' ? new Intl.NumberFormat('en-GB', { style: 'currency', currency: rules.currency ?? 'GBP' }).format(bound as number) : String(bound);
    mode.problems.set(at, `${unit ? 'Use' : 'Must be'} ${word} ${shown}${unit}`);
  }
}

function parseShape(shape: Shape, source: Record<string, unknown>, prefix: string, mode: Mode): Record<string, unknown> {
  if (!mode.query) {
    for (const key of Object.keys(source)) {
      if (!Object.hasOwn(shape, key)) mode.problems.set(prefix + key, 'Unknown field');
      if (mode.problems.size > 50) break;
    }
  }
  const out: Record<string, unknown> = {};
  // Every value first, so a bound can name a field declared after its own.
  const inner = { ...mode, env: { ...mode.env, values: out } };
  for (const [key, field] of Object.entries(shape)) {
    out[key] = parse(field, Object.hasOwn(source, key) ? source[key] : undefined, prefix + key, inner);
  }
  for (const [key, field] of Object.entries(shape)) checkBounds(field, out[key], prefix + key, inner, out);
  for (const key of Object.keys(out)) if (out[key] === INVALID) out[key] = null;
  return out;
}

/** Validates a request body or query. `problems` is empty when `values` is good. */
export function parseInputs(shape: Shape, source: Record<string, unknown>, now: string, query: boolean, upload = false) {
  const problems: Problems = new Map();
  const values = parseShape(shape, source, '', { env: { values: {}, now, today: localDay(now) }, problems, query, upload });
  return { values, problems };
}

/** A stored value read through today's type: only declared fields, new optional ones as null. */
export function fill(schema: Schema<unknown>, value: unknown, env: Env): unknown {
  const { kind, rules } = schema;
  // Absent, or null where null is not allowed, takes the default.
  if (rules.fallback !== undefined && (value === undefined || (value === null && !rules.optional))) return resolve(rules.fallback, env);
  if (value === undefined || value === null) return rules.optional ? null : value;
  if (kind === 'list' && Array.isArray(value)) return value.map((item) => fill(rules.item!, item, env));
  if (kind === 'object' && isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(rules.shape!)) {
      const filled = fill(field, Object.hasOwn(value, key) ? value[key] : undefined, env);
      if (filled !== undefined) out[key] = filled;
    }
    return out;
  }
  return value;
}

/** Guards what code writes: catches `none` in a required field and numbers JSON would turn into null. */
export function assertFits(schema: Schema<unknown>, value: unknown, at: string): void {
  const { kind, rules } = schema;
  const no = (): never => {
    throw new TypeError(`${at} is not a valid ${kind}`);
  };
  if (value === null || value === undefined) return rules.optional ? undefined : no();
  if (kind === 'number' || kind === 'money') return Number.isFinite(value) ? undefined : no();
  if (kind === 'bool') return typeof value === 'boolean' ? undefined : no();
  // Text cannot become a picture: only one that was uploaded, or a stored row's.
  if (kind === 'photo') return value instanceof Photo ? undefined : no();
  if (kind === 'list') {
    if (!Array.isArray(value)) return no();
    return value.forEach((item, index) => assertFits(rules.item!, item, `${at}.${index}`));
  }
  if (kind === 'object') {
    if (!isRecord(value)) return no();
    for (const [key, field] of Object.entries(rules.shape!)) assertFits(field, value[key], `${at}.${key}`);
    return;
  }
  if (typeof value !== 'string') return no();
  if (kind === 'choice' && !rules.choices!.includes(value)) return no();
  if (kind === 'email' && !isEmail(value)) return no();
  // What is stored, and what code writes, is held to no more than it was: a stricter check here would hide rows
  // kept before it, and stop the start. What is sent is checked in `parse`, and a link is checked as it is drawn.
  if (kind === 'url' && !isStoredUrl(value)) return no();
  if (kind === 'date' && !isDay(value)) return no();
  if (kind === 'dateTime' && !isDateTime(value)) return no();
}
