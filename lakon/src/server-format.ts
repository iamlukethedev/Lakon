// `as money`, `as date` and the rest on the server, written as the app writes them. Copied into each build.
type Maybe<T> = T | null | undefined;

const MONEY = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
const PERCENT = new Intl.NumberFormat('en-GB', { style: 'percent', maximumFractionDigits: 0 });

/** A date-only string is a local calendar day; `new Date` would read it as UTC. */
function read(iso: string): Date {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(iso);
}

const blankable =
  <T>(format: (value: T) => string) =>
  (value: Maybe<T>): string =>
    // A date moved out of the years there are is the empty text, which is none too.
    value === null || value === undefined || value === '' ? '' : format(value);
/** What rounds to nothing is not shown as less than it. */
const numeric = (format: (value: number) => string) => blankable((value: number) => (Number.isFinite(value) ? format(value).replace(/^-(?=[^1-9]*$)/, '') : '–'));

export const money = numeric((value) => MONEY.format(value));
const WHOLE = new Intl.NumberFormat('en-GB', { style: 'currency', currency: MONEY.resolvedOptions().currency, minimumFractionDigits: 0, maximumFractionDigits: 0 });
/** Money without pennies where there are none: £40, and £40.50. */
export const moneyWhole = numeric((value) => (Math.round(value * 100) % 100 === 0 ? WHOLE : MONEY).format(value));
export const percent = numeric((value) => PERCENT.format(value));
const DECIMAL = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const decimal = numeric((value) => DECIMAL.format(value));
const plain = (places: number) => {
  const format = new Intl.NumberFormat('en-GB', { minimumFractionDigits: places, maximumFractionDigits: places, useGrouping: false });
  return numeric((value) => format.format(value));
};
export const decimal2 = plain(2);
export const decimal3 = plain(3);
export const date = blankable((value: string) => read(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }));
export const time = blankable((value: string) => read(value).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
export const dateTime = blankable((value: string) => `${date(value)}, ${time(value)}`);
export const ago = blankable((value: string) => {
  const difference = Date.now() - read(value).getTime();
  const minutes = Math.floor(Math.abs(difference) / 60_000);
  if (minutes < 1) return 'just now';
  const [count, unit] =
    minutes < 60 ? [minutes, 'minute'] : minutes < 60 * 24 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / (60 * 24)), 'day'];
  const words = `${count} ${unit}${count === 1 ? '' : 's'}`;
  return difference < 0 ? `in ${words}` : `${words} ago`;
});
