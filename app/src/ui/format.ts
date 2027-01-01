const currencyFormat = (currency: string) => new Intl.NumberFormat('en-GB', { style: 'currency', currency });
let money = currencyFormat('GBP');
const wholeFormat = (currency: string) => new Intl.NumberFormat('en-GB', { style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: 0 });
let wholeMoney = wholeFormat('GBP');
const percent = new Intl.NumberFormat('en-GB', { style: 'percent', maximumFractionDigits: 0 });

/** A date-only string is a local calendar day; `new Date` would read it as UTC. */
function parse(iso: string): Date {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(iso);
}

/** What `formatMoney` shows amounts in; an app sets it once, as it starts. */
export const setCurrency = (currency: string) => {
  money = currencyFormat(currency);
  wholeMoney = wholeFormat(currency);
};
/** What rounds to nothing is not shown as less than it. */
const unsigned = (shown: string) => shown.replace(/^-(?=[^1-9]*$)/, '');
export const formatMoney = (amount: number) => unsigned(money.format(amount));
/** Money without pennies where there are none: £40, and £40.50. */
export const formatMoneyWhole = (amount: number) => unsigned((Math.round(amount * 100) % 100 === 0 ? wholeMoney : money).format(amount));
export const formatPercent = (ratio: number) => unsigned(percent.format(ratio));
const decimal = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const formatDecimal = (value: number) => unsigned(decimal.format(value));
const plain = (places: number) => {
  const format = new Intl.NumberFormat('en-GB', { minimumFractionDigits: places, maximumFractionDigits: places, useGrouping: false });
  return (value: number) => unsigned(format.format(value));
};
export const formatDecimal2 = plain(2);
export const formatDecimal3 = plain(3);

export const formatDate = (iso: string) =>
  parse(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

export const formatTime = (iso: string) =>
  parse(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export const formatWeekday = (iso: string) => parse(iso).toLocaleDateString('en-GB', { weekday: 'short' });

export function timeAgo(iso: string): string {
  const minutes = Math.floor((Date.now() - parse(iso).getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  const ago = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'} ago`;
  if (minutes < 60) return ago(minutes, 'minute');
  if (minutes < 60 * 24) return ago(Math.floor(minutes / 60), 'hour');
  return ago(Math.floor(minutes / (60 * 24)), 'day');
}

export function toISODate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
