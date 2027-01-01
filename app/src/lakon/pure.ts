// Expression semantics of Lakon. No imports, so the compiler's tests can run it under plain Node.

type Maybe<T> = T | null | undefined;

export const has = (value: unknown): boolean => value !== null && value !== undefined;

/** `==` without TypeScript narrowing, so generated code type-checks exactly as the Lakon checker did. */
/** A missing value and `null` are the same `none`. */
export const eq = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((value, i) => (value ?? null) === (b[i] ?? null))
    : (a ?? null) === (b ?? null);

export const oneOf = (value: unknown, list: Maybe<readonly unknown[]>): boolean => !!list?.some((entry) => eq(entry, value));

/** Ignores case. What a `search` box holds is trimmed where it is sent or compared. */
export const contains = (text: Maybe<string>, part: Maybe<string>): boolean =>
  typeof text === 'string' && typeof part === 'string' && text.toLowerCase().includes(part.toLowerCase());

/** `startsWith` and `endsWith`, which ignore case as `contains` does. */
export const beginsWith = (text: Maybe<string>, part: Maybe<string>): boolean =>
  typeof text === 'string' && typeof part === 'string' && text.toLowerCase().startsWith(part.toLowerCase());
export const finishesWith = (text: Maybe<string>, part: Maybe<string>): boolean =>
  typeof text === 'string' && typeof part === 'string' && text.toLowerCase().endsWith(part.toLowerCase());

/** `flat`: the items of each list, one after the other. */
export const flatOf = <T>(lists: Maybe<readonly Maybe<readonly T[]>[]>): T[] => (lists ?? []).flatMap((list) => list ?? []);

/** The same everywhere, whatever the device or server is set to. */
const COLLATOR = new Intl.Collator('en', { sensitivity: 'accent' });

/** A shared prefix sorts before its extensions. */
export function compareNumbers(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

/** Ignoring case, so that the next sort key decides between `Bob` and `BOB`; a stable sort keeps the rest in the order it was in. */
export const compareText = (a: string, b: string): number => COLLATOR.compare(a, b);

const pad = (n: number) => String(n).padStart(2, '0');
const isoDay = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * While a site's page is drawn, the server leaves here what to tell of a value that cannot be drawn: then
 * one is left out, or cut short, where an api or a flow would refuse it.
 */
const PAGE = Symbol.for('lakon.page');
const onPage = () => (globalThis as { [PAGE]?: (line: string) => void })[PAGE];

export class RangeTooLong extends RangeError {
  override name = 'RangeTooLong';
}

/**
 * A shifted date. Where a number far too large was added, a page draws nothing; elsewhere a date outside the
 * years of four figures is left as it comes out, for the server to refuse when it is stored.
 */
function stamped(date: Date, dated: boolean): string {
  if (!(date.getFullYear() >= 0 && date.getFullYear() <= 9999)) {
    const told = onPage();
    if (told) return told('A date is out of range and is drawn as nothing'), '';
    if (!dated && Number.isNaN(date.getTime())) throw new RangeTooLong('That date is out of range');
  }
  return dated ? isoDay(date) : date.toISOString();
}

export const now = (): string => new Date().toISOString();
export const today = (): string => isoDay(new Date());

/** The local calendar day of a date or date-time. */
export const day = (value: string): string => (DAY.test(value) ? value : isoDay(new Date(value)));
/** `as grouped` adds thousands separators without choosing a fixed decimal precision. */
const grouped = new Intl.NumberFormat('en-GB', { useGrouping: true, maximumSignificantDigits: 21 });
export const groupedNumber = (value: number): string => grouped.format(value === 0 ? 0 : value);

/** `as iso`: 2027-02-14, the local day of a date and time. */
export const isoDate = (value: string | null | undefined): string => (value ? day(value) : '');

/** The local day, as a date at noon there, so that no clock change moves it. */
const noon = (value: string): Date => new Date(`${day(value)}T12:00:00`);
/** `as weekday`: Mon. In English whatever the device is set to, as the rest of a screen is. */
export const weekdayName = (value: string | null | undefined): string => (value ? 'Sun Mon Tue Wed Thu Fri Sat'.split(' ')[noon(value).getDay()]! : '');
const shortMonths = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
/** `as month`: Jan. */
export const monthName = (value: string | null | undefined): string => (value ? shortMonths[noon(value).getMonth()]! : '');

const fullMonths = 'January February March April May June July August September October November December'.split(' ');
/** Spell out the local calendar date in English, even on a device with another locale. */
export function longDate(value: string): string {
  const [year, month, date] = day(value).split('-');
  return `${Number(date)} ${fullMonths[Number(month) - 1]} ${year}`;
}

/** Milliseconds since 1970; a bare date means local midnight. */
export const instant = (value: string): number => new Date(DAY.test(value) ? `${value}T00:00:00` : value).getTime();

export const dayOrNone = (value: Maybe<string>): string | null => (value ? day(value) : null);
export const instantOrNone = (value: Maybe<string>): number | null => (value ? instant(value) : null);

/** `date + 7d`: calendar days here, so the time of day stays put when the clocks change. */
export function shiftDays(value: string, days: number): string {
  const date = new Date(instant(value));
  // A date has no part of a day: it stays on the one it falls on. A moment moves by the hours left over.
  const dated = DAY.test(value);
  const full = dated ? Math.floor(Number(days.toPrecision(15))) : Math.trunc(days);
  date.setDate(date.getDate() + full);
  return stamped(dated ? date : new Date(date.getTime() + (days - full) * 86_400_000), dated);
}

/** A moment moves by the time that passes; a date with hours added is that time on its clock, also when the clocks change that day. */
export function shiftTime(value: string, ms: number): string {
  if (!DAY.test(value)) return stamped(new Date(instant(value) + ms), false);
  const [year, month, date] = value.split('-').map(Number);
  return stamped(new Date(year!, month! - 1, date!, 0, 0, 0, ms), false);
}

/** Position of a choice in its declaration, for sorting. */
export const rank = (value: Maybe<string>, options: readonly string[]): number | null =>
  has(value) ? options.indexOf(value as string) : null;

type SortValue = Maybe<string | number | readonly number[]>;
type SortKey<T> = (item: T) => SortValue;

/** A sorted copy by one key or several: text by locale, numbers by value, `none` last in either direction. */
/** `limit n`: the first `n`. Less than 1, or no number, is none of them, and a part of one does not count. */
export const atMost = <T>(list: readonly T[], n: number): T[] => list.slice(0, n >= 1 ? Math.floor(n) : 0);

export function sortBy<T>(list: readonly T[], key: SortKey<T> | readonly SortKey<T>[], desc: boolean | readonly boolean[] = false): T[] {
  const keys = typeof key === 'function' ? [key] : key;
  const down = typeof desc === 'boolean' ? [desc] : desc;
  const missing = (value: SortValue) => value === null || value === undefined || Number.isNaN(value);
  // Each key is worked out once for each item, and a later one only where the earlier ones tie.
  const read = list.map((item) => ({ item, values: [] as SortValue[] }));
  const value = (of: (typeof read)[number], i: number) => (i in of.values ? of.values[i] : (of.values[i] = keys[i]!(of.item)));
  read.sort((left, right) => {
    for (let i = 0; i < keys.length; i++) {
      const a = value(left, i);
      const b = value(right, i);
      if (missing(a) || missing(b)) {
        const by = Number(missing(a)) - Number(missing(b));
        if (by) return by;
        continue;
      }
      const by = Array.isArray(a) && Array.isArray(b) ? compareNumbers(a, b)
        : typeof a === 'string' ? compareText(a, b as string) : (a as number) - (b as number);
      if (by) return (down[i] ?? false) ? -by : by;
    }
    return 0;
  });
  return read.map((one) => one.item);
}

/** Raised by the server at every change to a table, so that rows are grouped again. */
const WRITES = Symbol.for('lakon.writes');
type Grouped = { at: number; by: Map<string, Map<unknown, unknown[]>> };
const groups = new WeakMap<readonly object[], Grouped>();

/**
 * The rows whose field equals a value, as `rows.filter((row) => eq(row[field], value))`. Each list is grouped
 * by a field once, so that asking for each of many values reads it once.
 */
export function matching<T extends object, K extends keyof T & string>(rows: readonly T[], field: K, value: unknown): T[] {
  const at = (globalThis as { [WRITES]?: number })[WRITES] ?? 0;
  let held = groups.get(rows);
  if (!held || held.at !== at) groups.set(rows, (held = { at, by: new Map() }));
  let group = held.by.get(field);
  if (!group) {
    held.by.set(field, (group = new Map()));
    for (const row of rows) {
      const key = row[field] ?? null;
      const found = group.get(key);
      if (found) found.push(row);
      else group.set(key, [row]);
    }
  }
  // `NaN` is equal to nothing, though a map would find it.
  return Number.isNaN(value) ? [] : ((group.get(value ?? null) as T[] | undefined)?.slice() ?? []);
}

// Add decimal measurements in whole units of their smallest place. Only use a
// scale that preserves both operands exactly and keeps the sum a safe integer.
export function decimalAdd(a: number, b: number): number {
  if (Number.isInteger(a) && Number.isInteger(b)) return a + b;
  const places = (n: number) => {
    const text = String(n);
    if (text.includes('e')) return Infinity;
    const dot = text.indexOf('.');
    return dot < 0 ? 0 : text.length - dot - 1;
  };
  const digits = Math.max(places(a), places(b));
  if (digits > 15) return a + b;
  const scale = 10 ** digits;
  const x = Math.round(a * scale);
  const y = Math.round(b * scale);
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(x + y)
    || x / scale !== a || y / scale !== b) return a + b;
  return (x + y) / scale;
}

export const decimalSubtract = (a: number, b: number): number => decimalAdd(a, -b);

export const sum = <T>(list: readonly T[], value: (item: T) => Maybe<number>): number =>
  list.reduce((total, item) => decimalAdd(total, value(item) ?? 0), 0);

type Read<T, V> = (item: T) => Maybe<V>;
const given = <T, V>(list: readonly T[], value: Read<T, V>): V[] => list.map(value).filter((one): one is V => one !== null && one !== undefined);

export const avg = <T>(list: readonly T[], value: Read<T, number>): number | null => {
  const all = given(list, value);
  return all.length ? all.reduce(decimalAdd, 0) / all.length : null;
};

/** Numbers by value; days and times as written, which sorts them by time. */
export const lowest = <T, V extends string | number>(list: readonly T[], value: Read<T, V>): V | null =>
  given(list, value).reduce<V | null>((best, one) => (best === null || one < best ? one : best), null);

export const highest = <T, V extends string | number>(list: readonly T[], value: Read<T, V>): V | null =>
  given(list, value).reduce<V | null>((best, one) => (best === null || one > best ? one : best), null);

/** What the checker saw to be there: a `first` or a `max` of a list counted as not empty. */
export const sure = <T>(value: T | null): T => {
  if (value === null) throw new Error('There is nothing in a list that was counted');
  return value;
};

export const first = <T>(list: readonly T[]): T | null => list[0] ?? null;

/** Dividing by zero gives 0. */
export const divide = (a: number, b: number): number => (b === 0 ? 0 : a / b);

/** Money to 2 decimals, halves away from zero. The server's `roundMoney`, so both work out the same amount. */
export function cents<T extends number | null | undefined>(value: T): T {
  if (typeof value !== 'number') return value;
  const whole = Math.round(Number((Math.abs(value) * 100).toPrecision(15)));
  return ((Math.sign(value) * whole) / 100 || 0) as T;
}

/** The nearest whole number, halves away from zero. */
export const whole = (value: number): number => Math.sign(value) * Math.round(Math.abs(value)) || 0;

const midnight = (value: string): number => {
  const [year, month, date] = day(value).split('-').map(Number);
  return new Date(0).setUTCFullYear(year!, month! - 1, date!);
};

/** Local calendar days from one date to another; negative when `to` is the earlier. */
export const days = (from: string, to: string): number => Math.round((midnight(to) - midnight(from)) / 86_400_000);

export const hours = (from: string, to: string): number => (instant(to) - instant(from)) / 3_600_000;

/** A copy with only these fields; `none` stays `none`. */
export function pick<T extends object | null | undefined, K extends keyof NonNullable<T>>(
  value: T,
  keys: readonly K[],
): Pick<NonNullable<T>, K> | Extract<T, null | undefined> {
  if (value === null || value === undefined) return value as Extract<T, null | undefined>;
  return Object.fromEntries(keys.map((key) => [key, (value as NonNullable<T>)[key]])) as Pick<NonNullable<T>, K>;
}

/** `{ [key]: value }`, typed as a change to `R`, for records with a field such as `constructor`. */
export function only<R, K extends keyof R>(key: K, value: R[K]): Partial<R> {
  const patch: Partial<R> = {};
  patch[key] = value;
  return patch;
}

let LABELS: ReadonlyMap<string, string> = new Map();

/** The labels the types of a project give their choice values, shown in place of the words made of them. */
export const labels = (given: Record<string, string>): void => {
  LABELS = new Map(Object.entries(given));
};

/** A choice as words: `onRoute` is "On route", unless its type gives it a label. */
export function words(value: Maybe<string>): string {
  if (value === null || value === undefined || value === '') return '';
  const label = LABELS.get(value);
  if (label !== undefined) return label;
  const spaced = value
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export const choices = <T extends string>(values: readonly T[]): { value: T; label: string }[] =>
  values.map((value) => ({ value, label: words(value) }));

export const show = (value: Maybe<string | number>): string => (value === null || value === undefined ? '' : String(value));

/** A number without floating point noise; a dash if it is too large to be one. */
export const number = (value: Maybe<number>): string => {
  if (value === null || value === undefined) return '';
  return Number.isFinite(value) ? String(Math.round(value * 1e10) / 1e10) : '–';
};

/** `plural(n, "flow")`: `1 flow`, `14 flows`. */
export function pluralOf(count: number, one: string, many?: string): string;
export function pluralOf(count: Maybe<number>, one: string, many?: string): string | null;
export function pluralOf(count: Maybe<number>, one: string, many = `${one}s`): string | null {
  return count === null || count === undefined ? null : `${number(count)} ${count === 1 ? one : many}`;
}

export const yesNo = (value: Maybe<boolean>): string => (value === null || value === undefined ? '' : value ? 'Yes' : 'No');

/** Shows nothing for `none`. */
export const blankable =
  <T>(format: (value: T) => string) =>
  (value: Maybe<T>): string =>
    value === null || value === undefined ? '' : format(value);

/** Half a character (a surrogate alone) cannot be put in an address: it becomes U+FFFD. */
const sound = (text: string): string => Array.from(text, (one) => (one.length === 1 && one >= '\ud800' && one <= '\udfff' ? '\ufffd' : one)).join('');

/**
 * A value as one part of an address, whatever was stored. A whole `.` or `..` also becomes U+FFFD, as it
 * would be taken out of a path however it is written.
 */
export function urlPart(value: unknown): string {
  const text = String(value);
  return encodeURIComponent(text === '.' || text === '..' ? '\ufffd' : sound(text));
}

type QueryValue = string | number | boolean;

/** A list repeats its query key. Missing values and empty lists omit the pair. */
export function path(strings: TemplateStringsArray, ...values: Maybe<QueryValue | readonly QueryValue[]>[]): string {
  const missing = '\u0000';
  const url = strings.reduce((out, part, index) => {
    const value = values[index - 1];
    if (Array.isArray(value)) {
      const key = /[?&]([A-Za-z][A-Za-z0-9_]*)=$/.exec(out)?.[1];
      if (!key || !out.includes('?') || (part && !part.startsWith('&'))) throw new Error('Use a whole query value for a list, as in `?ids={picked}`.');
      const items = value.map(item => encodeURIComponent(sound(String(item))));
      return out + (items.length ? items.join(`&${key}=`) : missing) + part;
    }
    // Dots matter only in the path: a search for ".." is a search for "..".
    return out + (value === null || value === undefined ? missing : out.includes('?') ? encodeURIComponent(sound(String(value))) : urlPart(value)) + part;
  });
  if (!url.includes(missing)) return url;
  const [before, query = ''] = url.split('?');
  const kept = query.split('&').filter((pair) => !pair.includes(missing));
  return kept.length ? `${before}?${kept.join('&')}` : before!;
}

// Form inputs hold text, a Date or ''; these turn them into values.

export const toNumber = (text: string): number | null => {
  // A comma is the decimal sign, as on a phone whose keypad has no point, unless three digits follow it: that
  // could be a thousand. With a point beside it, or a second comma, it is not a number.
  const comma = /^\s*([+-]?\d*),(\d{1,2}|\d{4,})\s*$/.exec(text);
  const value = Number(comma ? `${comma[1]}.${comma[2]}` : text);
  return text.trim() === '' || Number.isNaN(value) ? null : value;
};

export const toDate = (value: Maybe<string>): Date | undefined => (value ? new Date(instant(value)) : undefined);

export const dayOf = (date: Date | undefined): string | null => (date ? isoDay(date) : null);

/** The moment a date and time field holds, as it is stored. */
export const momentOf = (date: Date | undefined): string | null => (date ? date.toISOString() : null);

/** The ways a value is typed, and shown with `as "..."`. */
export type Written = 'DD MMM YYYY' | 'DD/MM/YYYY' | 'MM/YYYY' | 'm:ss' | 'H:mm' | 'HH:mm';

const EXAMPLES: Record<Written, string> = { 'DD MMM YYYY': '07 Mar 2027', 'DD/MM/YYYY': '07/03/2027', 'MM/YYYY': '03/2027', 'm:ss': '3:45', 'H:mm': '1:30', 'HH:mm': '09:30' };

/** The year, month and day that a box holds, in its format or as `YYYY-MM-DD`; a day 0 is the month's last. */
function dayParts(text: string, format?: Written): [number, number, number] | undefined {
  const given = text.trim();
  if (format === 'DD MMM YYYY') {
    const found = /^(\d{2}) ([A-Za-z]{3}) (\d{4})$/.exec(given);
    if (!found) return undefined;
    const month = shortMonths.indexOf(found[2]!) + 1;
    return month ? [Number(found[3]), month, Number(found[1])] : undefined;
  }
  if (format === 'DD/MM/YYYY') {
    const found = /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(given);
    return found ? [Number(found[3]), Number(found[2]), Number(found[1])] : undefined;
  }
  if (format === 'MM/YYYY') {
    const found = /^(\d\d?)\/(\d{4})$/.exec(given);
    return found ? [Number(found[2]), Number(found[1]), 0] : undefined;
  }
  const found = /^(\d{4})-(\d\d)-(\d\d)$/.exec(given);
  return found && Number(found[3]) > 0 ? [Number(found[1]), Number(found[2]), Number(found[3])] : undefined;
}

/** What a box for a `typed` date holds as a day, `YYYY-MM-DD`; `null` while it is empty or is no day. */
export function typedDay(text: string, format?: Written, was?: Maybe<string>): string | null {
  // A month left as it was opened keeps the day that was stored, which the box does not show.
  if (was && format === 'MM/YYYY' && text.trim() === dayAs(was, format)) return was.slice(0, 10);
  const [year, month, day] = dayParts(text, format) ?? [];
  if (!year || !(month! >= 1 && month! <= 12) || (day === 0 && format !== 'MM/YYYY')) return null;
  const date = new Date(2000, 0, 1, 12);
  // Set apart: the constructor takes a year below 100 for one in the 1900s. A day there is not rolls over, and
  // the day 0 of the month after is the last of this one.
  date.setFullYear(year, day === 0 ? month! : month! - 1, day!);
  if (date.getMonth() !== month! - 1 || (day !== 0 && date.getDate() !== day)) return null;
  return `${String(year).padStart(4, '0')}-${pad(month!)}-${pad(date.getDate())}`;
}

/** What is wrong with a `typed` date; nothing while it is empty, which `required` speaks of. */
export function dayProblem(text: string, format?: Written): string | undefined {
  if (text.trim() === '' || typedDay(text, format)) return undefined;
  if (dayParts(text, format)) return 'There is no such day';
  return format ? `Use ${format}, for example ${EXAMPLES[format]}` : 'Type the date as YYYY-MM-DD, such as 2026-12-30';
}

export const isDay = (format?: Written) => (text: string): string | undefined => dayProblem(text, format);

/** A rule of a date, for one that is typed. */
export const onDay =
  (check: (date: Date | undefined) => string | undefined, format?: Written) =>
  (text: string): string | undefined =>
    check(toDate(typedDay(text, format)));

/** A day in a numeric input format or with an abbreviated month for display. */
export function dayAs(value: Maybe<string>, format: Written): string {
  if (!value) return '';
  const [year, month, date] = day(value).split('-');
  if (format === 'DD MMM YYYY') return `${date} ${monthName(value)} ${year}`;
  return format === 'MM/YYYY' ? `${month}/${year}` : `${date}/${month}/${year}`;
}

/** What a box for a length or a time of day holds as a number: seconds for `m:ss`, else minutes. */
export function typedClock(text: string, format: Written): number | null {
  const found = (format === 'HH:mm' ? /^([01]?\d|2[0-3]):([0-5]\d)$/ : /^(\d{1,7}):([0-5]\d)$/).exec(text.trim());
  return found ? Number(found[1]) * 60 + Number(found[2]) : null;
}

/** A number as it is typed: 225 seconds is `3:45`; 570 minutes is `09:30`. */
export function clockAs(value: Maybe<number>, format: Written): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  const all = Math.round(Math.abs(value));
  const first = Math.floor(all / 60);
  return `${value < 0 && all ? '-' : ''}${format === 'HH:mm' ? pad(first) : first}:${pad(all % 60)}`;
}

export const isClock =
  (format: Written) =>
  (text: string): string | undefined =>
    text.trim() === '' || typedClock(text, format) !== null ? undefined : `Use ${format}, for example ${EXAMPLES[format]}`;

export const minClock =
  (format: Written, min: number) =>
  (text: string): string | undefined => {
    const value = typedClock(text, format);
    return value !== null && value < min ? `Must be at least ${clockAs(min, format)}` : undefined;
  };

export const maxClock =
  (format: Written, max: number) =>
  (text: string): string | undefined => {
    const value = typedClock(text, format);
    return value !== null && value > max ? `Must be at most ${clockAs(max, format)}` : undefined;
  };

/** A rule in words of its own, from `else "..."`. The rule keeps the type of value it takes. */
export const sayInstead = <Check extends (value: never) => string | undefined>(words: string, check: Check): Check =>
  ((value: never) => (check(value) === undefined ? undefined : words)) as Check;

export const chosen = <T extends string>(value: T | ''): T | null => (value === '' ? null : value);

export const isNumber =
  () =>
  (text: string): string | undefined =>
    text.trim() !== '' && toNumber(text) === null ? 'Enter a number' : undefined;

/** A number with nothing past the pennies, as the server asks of money. */
export const isMoney =
  () =>
  (text: string): string | undefined => {
    const value = toNumber(text);
    if (value === null) return isNumber()(text);
    return Math.abs(Math.round(value * 100) / 100 - value) > Math.abs(value) * 4 * Number.EPSILON ? 'At most 2 decimal places' : undefined;
  };

export const isWhole =
  () =>
  (text: string): string | undefined => {
    const value = toNumber(text);
    return value !== null && !Number.isInteger(value) ? 'Must be a whole number' : undefined;
  };

export const minNumber =
  (min: number) =>
  (text: string): string | undefined => {
    const value = toNumber(text);
    return value !== null && value < min ? `Must be at least ${min}` : undefined;
  };

export const maxNumber =
  (max: number) =>
  (text: string): string | undefined => {
    const value = toNumber(text);
    return value !== null && value > max ? `Must be at most ${max}` : undefined;
  };

export const minLength =
  (min: number, exact = false) =>
  (text: string): string | undefined =>
    text.trim() !== '' && textLength(exact ? text : text.trim()) < min ? `Use at least ${min} characters` : undefined;

/** A day as people read it, such as "30 Dec 2026". */
const readable = (value: string): string => new Date(`${value}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

export const minDay =
  (min: string) =>
  (date: Date | undefined): string | undefined =>
    date && isoDay(date) < day(min) ? `Must be ${readable(day(min))} or later` : undefined;

/** A field to the minute: `min now` must not refuse the time just picked. */
const minute = (time: number) => Math.floor(time / 60_000);

export const minTime =
  (min: string) =>
  (date: Date | undefined): string | undefined =>
    date && minute(date.getTime()) < minute(instant(min)) ? 'Choose a later time' : undefined;

export const maxTime =
  (max: string) =>
  (date: Date | undefined): string | undefined =>
    date && minute(date.getTime()) > minute(instant(max)) ? 'Choose an earlier time' : undefined;

export const maxDay =
  (max: string) =>
  (date: Date | undefined): string | undefined =>
    date && isoDay(date) > day(max) ? `Must be ${readable(day(max))} or earlier` : undefined;

/** `round(x, 2)`: that many decimals, halves away from zero. */
export function roundTo(value: number, digits: number): number {
  const scale = 10 ** Math.min(Math.max(whole(digits), 0), 10);
  const scaled = Math.round(Number((Math.abs(value) * scale).toPrecision(15)));
  return (Math.sign(value) * scaled) / scale || 0;
}

/** The most numbers `range` builds. */
const RANGE_LIMIT = 10_000;

/** The whole numbers from `from` to `to`, both included. */
export function rangeOf(from: number, to: number): number[] {
  const first = Math.ceil(from);
  const length = Math.max(Math.floor(to) - first + 1, 0) || 0;
  if (length <= RANGE_LIMIT) return Array.from({ length }, (_, index) => first + index);
  const told = onPage();
  const why = `range(${from}, ${to}) is longer than ${RANGE_LIMIT}`;
  if (!told) throw new RangeTooLong(why);
  told(`${why}: cut at the limit`);
  return Array.from({ length: RANGE_LIMIT }, (_, index) => first + index);
}

/** The local days from `from` to `to`, both included. */
export function datesOf(from: string, to: string): string[] {
  const first = day(from);
  let last = days(first, day(to));
  if (last >= RANGE_LIMIT) {
    const told = onPage();
    const why = `dates(${from}, ${to}) is longer than ${RANGE_LIMIT}`;
    if (!told) throw new RangeTooLong(why);
    told(`${why}: cut at the limit`);
    last = RANGE_LIMIT - 1;
  }
  return rangeOf(0, last).map((count) => shiftDays(first, count));
}

/** The same text for values that hold the same, whatever the order their fields were written in. */
const spelled = (value: unknown): string =>
  JSON.stringify(value ?? null, (_, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );

/** The first of each value. Items of a table are the same when their `id` is, which holding the same is. */
export function uniqueOf<T>(list: Maybe<readonly T[]>): T[] {
  const seen = new Map<unknown, T>();
  for (const value of list ?? []) {
    const key = value !== null && typeof value === 'object' ? spelled(value) : (value ?? null);
    if (!seen.has(key)) seen.set(key, value);
  }
  return [...seen.values()];
}

/** Monday is 1, Sunday 7. */
export const dayOfWeek = (value: string): number => ((new Date(instant(value)).getDay() + 6) % 7) + 1;
export const yearOf = (value: string): number => new Date(instant(value)).getFullYear();
export const monthOf = (value: string): number => new Date(instant(value)).getMonth() + 1;
export const hourOf = (value: string): number => new Date(instant(value)).getHours();
export const minuteOf = (value: string): number => new Date(instant(value)).getMinutes();

export const textLength = (text: string): number => {
  if (!/[^\x00-\x7f]|\r\n/.test(text)) return text.length;
  if (/(?<!\p{M})\p{M}{33}/u.test(text)) return Infinity; // More than 32 marks in a row is not text: see `piled` on the server.
  return text.normalize('NFC').match(CHARACTER)?.length ?? 0;
};
/**
 * One character as people see it: an accented letter, a flag, a family of emoji. Spelt out and not left to
 * `Intl.Segmenter`, which a phone lacks: the server, the page and the phone must count alike.
 */
const CHARACTER = /\r\n|[\u{1F1E6}-\u{1F1FF}]{2}|[^](?:[\p{M}\u200C\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]|\u200D[^])*/gu;

/** An `https` address whose host has a dot: no spaces or control characters, no name before an `@` to pass it off as another, no host in `%`. */
export const isUrl = (value: string): boolean => value.length <= 2000 && /^https:\/\/[^\s\p{Cc}/?#@\\.:%][^\s\p{Cc}/?#@\\:%]*\.[^\s\p{Cc}/?#@\\:%]+(?::(?:\d{1,4}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d\d|655[0-2]\d|6553[0-5]))?(?:[/?#][^\s\p{Cc}]*)?$/iu.test(value);
export const lowerCase = (value: string): string => value.toLowerCase();
export const upperCase = (value: string): string => value.toUpperCase();
/** Every `from` in the text, as written: no patterns. Nothing to look for changes nothing. */
export const replaceText = (value: string, from: string, to: string): string => (from === '' ? value : value.split(from).join(to));
/** Omit the separator for words. An empty separator uses the same characters as length. */
export function splitText(value: Maybe<string>, separator?: string): string[] {
  if (value == null) return [];
  if (separator === undefined) return value.match(/\S+/gu) ?? [];
  if (separator === '') return value.normalize('NFC').match(CHARACTER) ?? [];
  return value.split(separator);
}
export const joinText = (parts: readonly string[], separator: string): string => parts.join(separator);

// Match the server's Email input when an app needs to choose the order of checks.
const EMAIL = /^[^\s\p{Cc}@<>(),;:"\\]+@[^\s\p{Cc}@<>(),;:"\\.]+(\.[^\s\p{Cc}@<>(),;:"\\.]+)+$/u;
export const validEmail = (value: string): boolean => {
  const text = value.trim();
  if (/\p{Surrogate}/u.test(text) || /(?<!\p{M})\p{M}{33}/u.test(text)) return false;
  const email = text.normalize('NFC').toLowerCase().normalize('NFC');
  return email.length <= 254 && EMAIL.test(email);
};

/** Only a-z, A-Z and 0-9, and at least one: for codes. */
export const alphanumeric = (value: string): boolean => textLength(value) < Infinity && /^[A-Za-z0-9]+$/.test(value);
export const onlyLetters = (value: string): boolean => textLength(value) < Infinity && /^[A-Za-z]+$/.test(value);
export const onlyDigits = (value: string): boolean => textLength(value) < Infinity && /^[0-9]+$/.test(value);

/** Convert to whole units before parsing so extra fractional digits, even zeros, cannot disappear. */
export function readInteger(value: Maybe<string>, places = 0): number | null {
  if (value == null || !Number.isInteger(places) || places < 0 || places > 15) return null;
  const point = value.indexOf('.');
  const units = point < 0 ? value : value.slice(0, point);
  const fraction = point < 0 ? '' : value.slice(point + 1);
  if (!onlyDigits(units) || fraction.length > places || (point >= 0 && !onlyDigits(fraction))) return null;
  const parsed = Number(units + fraction.padEnd(places, '0'));
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/** `date + 1mo`: the same day of that month, or its last. */
export function shiftMonths(value: string, months: number): string {
  const date = new Date(instant(value));
  const wanted = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + months);
  const last = new Date(date);
  last.setMonth(last.getMonth() + 1, 0);
  date.setDate(Math.min(wanted, last.getDate()));
  return stamped(date, DAY.test(value));
}

/** As given. It keeps TypeScript from judging a `??` by how its left side is written. */
export const maybe = <T>(value: T): T => value;

/** Arithmetic with `none` gives `none`. */
export const lift = <A, R>(a: A | null | undefined, f: (a: A) => R): R | null => (a === null || a === undefined ? null : f(a));
export const lift2 = <A, B, R>(a: A | null | undefined, b: B | null | undefined, f: (a: A, b: B) => R): R | null =>
  a === null || a === undefined || b === null || b === undefined ? null : f(a, b);

// Of 0.7 * 10, which is 7.000000000000001, `ceil` is 7.
export const floorOf = (value: number): number => Math.floor(Number(value.toPrecision(15))) || 0;
export const sqrtOf = (value: number): number => Math.sqrt(Math.max(0, value));
export const ceilOf = (value: number): number => Math.ceil(Number(value.toPrecision(15))) || 0;

/** `round` of nothing is nothing. */
export const roundOrNone = (value: Maybe<number>, digits: number): number | null => (value === null || value === undefined ? null : roundTo(value, digits));
