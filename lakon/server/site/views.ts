// The views of a page. Each is a function that draws itself, knowing where it is: how deep its headings are,
// how many pictures came before it, and what the page's state holds.
import { createHash } from 'node:crypto';
import { el, join, safeUrl, type Child, type Html } from './html.ts';
import { icon, type IconName } from './icons.ts';
import { headings, markdown, type Memo, type Sizes } from './markdown.ts';
import { wellFormed } from '../schema.ts';

export type Scalar = string | number | boolean | null;
/** One `state` of a page, kept in the address. With `choices`, one of them; else of the default's type. */
export type StateSpec = { default: Scalar; choices?: readonly string[] };

export type Drawing = {
  path: string;
  spec: Record<string, StateSpec>;
  values: Record<string, Scalar>;
  /** Headings above this point. */
  level: number;
  h1: boolean;
  images: number;
  forms: number;
  /** In a list with `-> go`: the address of this item, until something has taken it. */
  cover: string | null;
  /** In a `grid`: how many across. */
  grid: number;
  /** In the `aside`: the address being shown, so that a link to it says so. */
  here?: string;
  /** The `aside`, drawn: it stands beside everything else, so `draw` places it. */
  aside?: Html;
  sizes?: Sizes;
  memo?: Memo;
  /** Told of stored data that could not be drawn as it is. */
  warn?: (line: string) => void;
  /** The buttons and forms drawn, by their key: what each does. */
  sends: Map<string, Sending>;
  /** After a button or form was sent without the script: what to say by it. */
  answer?: Answer;
  /** What the page may still draw in its lists. */
  room: { items: number; chars: number };
  /** In one form with the other searches and menus beside it. */
  filtering?: boolean;
  /** Inside a row of a list. */
  inRow?: boolean;
  /**
   * What to put where a view, or a row, could not be drawn, told why. Without it the fault is the caller's:
   * it is thrown on.
   */
  lost?: (error: unknown) => Html | null;
};

/**
 * The most rows, bars and choices one page draws, and characters in its rows. Stored values can ask for any
 * number: what is past this is left out, and said in the log.
 */
export const PAGE_ITEMS = 5000;
export const PAGE_CHARS = 5_000_000;
/** Choices from data, which are not the page's items: a long row of them must not cost it its list. */
const CHOICES = 500;
/** And the characters of them that one select draws, of the page's. */
const CHOICE_CHARS = PAGE_CHARS / 5;
/** And one list inside a row of another, so that one row's value does not take the page from the rows after it. */
const INNER_ITEMS = 1000;

export type Sending = Omit<Send, 'toast'> & { toast?: (string | { from: string })[]; types: Record<string, string> };
export type Answer = {
  /** Which button or form. */
  key: string;
  message?: string;
  /** It went: say what the form says when it does. */
  sent?: boolean;
  /** When refused: what was wrong with each field, and what was typed. */
  failed?: { fields: Record<string, string>; typed: Record<string, string> };
};

export type View = (at: Drawing) => Html | null;
export type Views = View | null | undefined | false | readonly Views[];
/** Words, and the dates in them. */
export type Words = string | number | null | undefined | View | readonly Words[];

export type Tone = 'muted' | 'success' | 'warning' | 'danger';
export type TextOptions = { style?: 'title' | 'heading' | 'small' | 'bold'; tone?: Tone; spread?: boolean; clamp?: number };

/** What a button or a form does: go somewhere, or ask an api to change something. */
export type Send = {
  send: string;
  method?: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: Record<string, unknown>;
  /** Stays beside what was pressed. A part `{ from: 'ref' }` is read from the reply. */
  toast?: string | (string | { from: string })[];
  confirm?: string;
  go?: string;
};
export type Action = { go: string } | { open: string } | Send;

export type Field = {
  name: string;
  type: 'text' | 'email' | 'url' | 'number' | 'money' | 'bool' | 'date' | 'dateTime' | 'choice' | 'item';
  /** Without one the field is not shown, only sent. */
  label?: string;
  value?: Scalar;
  required?: boolean;
  min?: number | string;
  max?: number | string;
  whole?: boolean;
  lines?: number;
  choices?: readonly string[];
  options?: readonly { value: string; label: string }[];
};

export function drawAll(views: Views, at: Drawing): Html[] {
  if (!views) return [];
  if (typeof views === 'function') {
    const made = attempt(at, () => views(at));
    return made ? [made] : [];
  }
  if (!Array.isArray(views)) throw new TypeError('Only views can be drawn');
  const all = (views as unknown[]).flat(8 as 1).filter(Boolean) as View[];
  const made: Html[] = [];
  for (let from = 0, to = 0; from < all.length; from = to) {
    while (to < all.length && (FILTERS.has(all[to]!) || FILTER_ROWS.has(all[to]!))) to++;
    const run = all.slice(from, to).flatMap((one) => FILTER_ROWS.get(one) ?? one);
    if (run.length && asMenus(run, at)) made.push(filtering(run, at));
    else {
      to = Math.max(to, from + 1);
      for (const one of all.slice(from, to)) made.push(...drawAll(one, at));
    }
  }
  return made;
}

/** A `row` of nothing but searches, selects and toggles, which stands with those beside it. */
const FILTER_ROWS = new WeakMap<View, View[]>();

/** The searches and selects: a select's state and how many it has to choose from. */
type Filter = { name: string; kind: 'search' | 'select' | 'toggle'; choices?: (at: Drawing) => number };
const FILTERS = new WeakMap<View, Filter>();
const filter = (made: View, one: Filter): View => (FILTERS.set(made, one), made);

/** Short rows of chips show every choice; long ones, or many rows of them, would take the screen from the page. */
const SHORT_CHOICES = 6;
function asMenus(run: View[], at: Drawing): boolean {
  const counts = run.flatMap((one) => FILTERS.get(one)!.choices?.(at) ?? []);
  return counts.length >= 3 || counts.some((count) => count > SHORT_CHOICES);
}

/** One form for searches and selects that stand together, so that it also works with no script. */
function filtering(run: View[], at: Drawing): Html {
  const names = new Set(run.map((one) => FILTERS.get(one)!.name));
  const searches = run.some((one) => FILTERS.get(one)!.kind === 'search');
  const rest = Object.entries(at.spec)
    .filter(([name, one]) => !names.has(name) && at.values[name] !== one.default)
    .map(([name]) => el('input', { type: 'hidden', name, value: String(at.values[name] ?? '') }));
  at.filtering = true;
  const inside = run.flatMap((one) => drawAll(one, at));
  at.filtering = false;
  return el('form', { class: 'filters', role: searches ? 'search' : null, method: 'get', action: at.path }, rest, inside, el('button', { class: 'button', type: 'submit' }, searches ? 'Search' : 'Apply'));
}

/** One view or row: if drawing it throws, the page goes on without it. */
function attempt(at: Drawing, work: () => Html | null): Html | null {
  const { level, cover, grid, h1, here } = at;
  try {
    return work();
  } catch (error) {
    if (!at.lost) throw error;
    Object.assign(at, { level, cover, grid, h1, here });
    return at.lost(error);
  }
}

/** As many of these as the page still has room for. */
function room<T>(at: Drawing, items: readonly T[]): readonly T[] {
  const kept = items.slice(0, Math.max(0, at.room.items));
  at.room.items -= kept.length;
  if (kept.length < items.length) at.warn?.(`${at.path} draws at most ${PAGE_ITEMS} items: the rest are left out`);
  return kept;
}

function words(value: Words, at: Drawing): Child {
  if (typeof value === 'function') return value(at);
  if (Array.isArray(value)) return value.map((one) => words(one, at));
  return value as string | number | null | undefined;
}

export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
/** A choice as words, as `words` of pure.ts has it: `onRoute` and `on_route` are "On route". */
let LABELS: ReadonlyMap<string, string> = new Map();
export const labels = (given: Record<string, string>): void => {
  LABELS = new Map(Object.entries(given));
};
export const choiceWords = (value: string): string => LABELS.get(value) ?? capital(value.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase());

const classes = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ') || null;

const heading = (at: Drawing, level: number, attrs: Record<string, string | null>, inside: Child): Html => {
  if (level === 1) at.h1 = true;
  return el(`h${Math.min(6, level)}`, attrs, inside);
};

/** The path an address names, however its letters are written. */
const place = (address: string): string => {
  const path = address.split(/[?#]/)[0]!;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};
const current = (at: Drawing, href: string): 'page' | null => (at.here !== undefined && place(href) === place(at.here) ? 'page' : null);

/** The item's link, taken by the first words that can hold it. */
function covered(at: Drawing, inside: Child): Child {
  const href = at.cover;
  if (!href) return inside;
  at.cover = null;
  return el('a', { class: 'cover', href, 'aria-current': current(at, href) }, inside);
}

const text = (value: Words, options: TextOptions = {}): View => (at) => {
  const { style, tone, spread, clamp } = options;
  const lines = clamp ? `clamp c${Math.min(6, Math.max(1, Math.round(clamp)))}` : null;
  const attrs = { class: classes(style && `t-${style}`, tone, spread && 'spread', lines) };
  const inside = covered(at, words(value, at));
  if (style === 'title') return heading(at, at.h1 ? 2 : 1, attrs, inside);
  if (style === 'heading') return heading(at, at.level + 1, attrs, inside);
  return el('p', attrs, inside);
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const formats = {
  date: new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
  time: new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }),
  datetime: new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
};
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * A date or a moment, `as date`, `time`, `datetime` or `ago`. Written as a date by the server's clock, which
 * does not go stale in a kept page; the page's script rewrites it for the reader's.
 */
const time = (value: string | null | undefined, as: 'date' | 'time' | 'datetime' | 'ago'): View => () => {
  const moment = typeof value === 'string' ? Date.parse(value) : NaN;
  if (Number.isNaN(moment)) return join(value);
  const shown = DAY.test(value!) ? day.format(moment) : formats[as === 'ago' ? 'date' : as].format(moment);
  return el('time', { datetime: value, 'data-as': as }, shown);
};

const TONES = { muted: 'muted', success: 'success', warning: 'warning', danger: 'danger' };

const badge = (value: Words, options: { tone?: Tone } = {}): View => (at) =>
  el('span', { class: classes('badge', options.tone && TONES[options.tone]) }, words(value, at));

const stat = (label: Words, value: Words, options: { tone?: Tone } = {}): View => (at) =>
  el('dl', { class: 'stat' }, el('dt', null, words(label, at)), el('dd', { class: options.tone ?? null }, words(value, at)));

const bars = (all: readonly { label: Words; value: number }[]): View => (at) => {
  const rows = room(at, all);
  const most = rows.reduce((largest, row) => Math.max(largest, row.value), 0) || 1;
  const drawn: Html[] = [];
  for (const row of rows) {
    const made = el(
      'li',
      null,
      el('span', { class: 'label' }, words(row.label, at)),
      // Widths are attributes of a drawing: the page's policy allows no style of its own.
      el('svg', { class: 'bar', width: '100%', height: 8, 'aria-hidden': 'true' }, el('rect', { width: `${Math.round((Math.max(0, row.value) / most) * 1000) / 10}%`, height: 8, rx: 4 })),
      el('span', { class: 'value' }, row.value),
    );
    const size = String(made).length;
    if (size > at.room.chars) {
      at.warn?.(`${at.path} draws at most ${PAGE_CHARS} characters of rows and bars: the rest are left out`);
      break;
    }
    at.room.chars -= size;
    drawn.push(made);
  }
  return el('ul', { class: 'bars' }, drawn);
};

/** A bar filled to `value` of `goal`, full at most. With no goal there is nothing to fill. */
const progress = (value: number, goal: number, options: { tone?: Tone } = {}): View => () => {
  const share = goal > 0 ? Math.min(1, Math.max(0, value / goal)) : 0;
  const now = Math.floor(share * 100);
  return el(
    'svg',
    { class: classes('bar', 'progress', options.tone && TONES[options.tone]), width: '100%', height: 8, role: 'progressbar', 'aria-label': 'Progress', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': now },
    el('rect', { width: `${now}%`, height: 8, rx: 4 }),
  );
};

/** What the script is told, after checking the address: only an api of this site, with no way up out of it. */
function sending(at: Drawing, action: Send, types: Record<string, string> = {}): { key: string; told: string } | null {
  const { send, method = 'POST', body, toast, confirm, go } = action;
  // Another site's address is the author's mistake. A path that cannot be sent to is most often a stored value
  // in it, such as `..` or nothing at all (`//like`): then that one button or form is off, and the page stands.
  if (typeof send !== 'string' || !send.startsWith('/')) {
    throw new Error(`A button or form sends to an api of this site, not ${JSON.stringify(send)}`);
  }
  if (send.startsWith('//') || safeUrl(send) !== send || /(^|\/)(\.|%2e){1,2}(\/|\?|#|$)/i.test(send)) {
    at.warn?.(`A button or form of ${at.path} is off: ${JSON.stringify(send.slice(0, 100))} is not an address of an api`);
    return null;
  }
  const parts = typeof toast === 'string' ? [toast] : toast;
  const told = JSON.stringify({ send, method, body, toast: parts, confirm, go: go === undefined ? undefined : (safeUrl(go) ?? undefined) });
  // The same action has the same key on every drawing, so a form sent later is found again.
  const key = hash(told);
  at.sends.set(key, { send, method, body, toast: parts, confirm, go, types });
  return { key, told };
}

const hash = (text: string): string => createHash('sha256').update(text).digest('base64url').slice(0, 12);

/** Without the script, a form can be posted: only to make, and with nothing to ask first. */
const posts = (action: Send) => (action.method ?? 'POST') === 'POST' && !action.confirm;
const NEEDS_SCRIPT = () => el('noscript', null, el('p', { class: 'note' }, 'This needs JavaScript, which is off or did not load.'));
const hidden = (key: string) => el('input', { type: 'hidden', name: '_send', value: key });
const said = (at: Drawing, key: string, tag: 'span' | 'p') => {
  const answer = at.answer?.key === key ? at.answer : undefined;
  const toast = answer?.sent ? at.sends.get(key)?.toast?.filter((part) => typeof part === 'string').join('') : undefined;
  return el(tag, { class: answer?.failed ? 'said danger' : 'said', role: 'status' }, answer?.message ?? toast);
};

const button = (label: Words, action: Action | null, options: { danger?: boolean; disabled?: boolean } = {}): View => (at) => {
  const { danger, disabled } = options;
  const class_ = classes('button', danger && 'danger');
  const inside = words(label, at);
  if (action && !('send' in action) && !disabled) return el('a', { class: class_, href: 'go' in action ? action.go : action.open }, inside);
  const off = () => el('button', { class: class_, type: 'button', disabled: true }, inside);
  if (!action || !('send' in action) || disabled) return off();
  const made = sending(at, action);
  if (!made) return off();
  const { key, told } = made;
  if (!posts(action)) return el('span', { class: 'act' }, el('button', { class: class_, type: 'button', 'data-send': told }, inside), said(at, key, 'span'), NEEDS_SCRIPT());
  return el('form', { class: 'act', method: 'post' }, hidden(key), el('button', { class: class_, type: 'submit', 'data-send': told }, inside), said(at, key, 'span'));
};

/** The links, for a `row` that may be the way to the one before and the one after. */
const LINKS = new WeakMap<View, { label: Words; action: { go: string } | { open: string } }>();

const linked = (label: Words, action: { go: string } | { open: string }): View => (at) => {
  const external = 'open' in action;
  const href = external ? action.open : action.go;
  return el('p', null, el('a', { class: 'link', href, rel: external && /^https?:/i.test(href) ? 'noopener noreferrer' : null, 'aria-current': external ? null : current(at, href) }, words(label, at), external && icon('arrow')));
};
const link = (label: Words, action: { go: string } | { open: string }): View => {
  const made = linked(label, action);
  LINKS.set(made, { label, action });
  return made;
};

/** The address of this page with its state so, leaving out what is as it starts. */
export function addressOf(path: string, spec: Record<string, StateSpec>, values: Record<string, Scalar>): string {
  const query = Object.entries(spec)
    .filter(([name, one]) => (values[name] ?? null) !== one.default)
    .map(([name]) => `${encodeURIComponent(name)}=${encodeURIComponent(wellFormed(String(values[name] ?? '')))}`)
    .join('&');
  return query ? `${path}?${query}` : path;
}

function state(at: Drawing, name: string): StateSpec {
  if (!Object.hasOwn(at.spec, name)) throw new Error(`${at.path}: no state ${name}`);
  return at.spec[name]!;
}

const search = (name: string, placeholder: string): View => (at) => {
  state(at, name);
  const box = [
    el('label', { class: 'hidden', for: `s-${name}` }, placeholder),
    icon('search'),
    el('input', { id: `s-${name}`, type: 'search', name, value: String(at.values[name] ?? ''), placeholder, maxlength: 200, autocomplete: 'off', enterkeyhint: 'search' }),
  ];
  if (at.filtering) return el('div', { class: 'find' }, box);
  const rest = Object.entries(at.spec)
    .filter(([other, one]) => other !== name && at.values[other] !== one.default)
    .map(([other]) => el('input', { type: 'hidden', name: other, value: String(at.values[other] ?? '') }));
  return el(
    'form',
    { class: 'search', role: 'search', method: 'get', action: at.path },
    rest,
    box,
    el('button', { class: 'button', type: 'submit' }, 'Search'),
  );
};

const chip = (at: Drawing, name: string, value: Scalar, label: Child, on: boolean): Html =>
  el('a', { class: 'chip', href: addressOf(at.path, at.spec, { ...at.values, [name]: value }), 'aria-current': on ? 'true' : null }, label);

/** How many choices from data are shown before the rest are folded away. */
const DOZEN = 12;

/** `from` is the choices when they come from data; else the state's own. */
const select = (name: string, label: string, from?: readonly (string | null | undefined)[]): View => (at) => {
  const { choices = [], default: start } = state(at, name);
  const value = at.values[name] ?? null;
  const all = start === null ? [chip(at, name, null, 'All', value === null)] : [];
  const one = (c: string) => chip(at, name, c, from ? c : choiceWords(c), value === c);
  const list = from ? [...new Set(from.filter((c): c is string => typeof c === 'string' && c !== ''))] : [...choices];
  if (from && list.length > CHOICES) {
    at.warn?.(`${at.path} shows at most ${CHOICES} choices of ${label}: the rest are left out`);
    list.length = CHOICES;
  }
  // Choices can be stored values, as long as anyone made them: what is drawn of them counts.
  let left = CHOICE_CHARS;
  const fitting = (some: readonly string[], draw: (c: string) => Html) =>
    some.flatMap((c) => {
      const made = draw(c);
      const size = String(made).length;
      // The chosen one is shown whatever its size.
      if (c !== value && size > Math.min(left, at.room.chars)) {
        at.warn?.(`${at.path} draws only the choices of ${label} that fit: the rest are left out`);
        return [];
      }
      left -= size;
      at.room.chars -= size;
      return [made];
    });
  if (at.filtering) {
    // The chosen one is there to be seen, also when the data no longer has it.
    if (typeof value === 'string' && value !== '' && !list.includes(value)) list.push(value);
    const option = (v: string, shown: string) => el('option', { value: v, selected: v === (value ?? '') }, shown);
    return el('label', { class: 'pick' }, el('span', null, label), el('select', { id: `f-${name}`, name, autocomplete: 'off' }, start === null ? option('', 'All') : null, fitting(list, (c) => option(c, from ? c : choiceWords(c)))));
  }
  // Said in view too: two rows that both start with "All" are told apart by it. The `nav` says it to a screen reader.
  const named = el('span', { class: 'chips-label', 'aria-hidden': 'true' }, label);
  if (!from) return el('nav', { class: 'chips', 'aria-label': label }, named, all, fitting(list, one));
  let shown = list.slice(0, DOZEN);
  // The chosen one is always in view, also when the data no longer has it.
  if (typeof value === 'string' && value !== '' && !shown.includes(value)) shown = [...shown.slice(0, list.length > DOZEN ? DOZEN - 1 : DOZEN), value];
  const front = fitting(shown, one);
  const rest = fitting(list.filter((c) => !shown.includes(c)), one);
  const more = rest.length ? el('details', { class: 'more' }, el('summary', { class: 'chip' }, `${rest.length} more`), el('div', { class: 'chips' }, rest)) : null;
  return el('nav', { class: 'chips', 'aria-label': label }, named, all, front, more);
};

const toggle = (name: string, label: string): View => (at) => {
  const { default: start } = state(at, name);
  const on = at.values[name] === true;
  // In the form of its neighbours it is a box to tick. What is not ticked is not sent, so one that starts
  // ticked says `false` after itself: the first of the two is read.
  if (at.filtering) {
    return el('label', { class: 'chip' }, el('input', { type: 'checkbox', name, value: 'true', checked: on, autocomplete: 'off' }), label, start === true ? el('input', { type: 'hidden', name, value: 'false' }) : null);
  }
  return el('p', { class: 'chips' }, chip(at, name, !on, [on && icon('check'), label], on));
};

const column = (children: Views): View => (at) => el('div', { class: 'column' }, drawAll(children, at));
/**
 * A `row spread` of one or two links within the site, each with an arrow pointing back or on, is the way to
 * the neighbouring pages, and is drawn as `pager` is. Anything else is left as a row.
 */
function neighbours(children: Views, at: Drawing): Html | null {
  const all = ([children] as unknown[]).flat(8 as 1).filter(Boolean) as View[];
  if (all.length < 1 || all.length > 2) return null;
  const found: { way: 'previous' | 'next'; href: string; label: string }[] = [];
  for (const one of all) {
    const link = LINKS.get(one);
    if (!link || !('go' in link.action)) return null;
    const parts = ([link.label] as unknown[]).flat(8 as 1);
    if (!parts.every((part) => typeof part === 'string' || typeof part === 'number')) return null;
    const label = parts.join('').trim();
    const way = label.startsWith('←') ? 'previous' : label.endsWith('→') ? 'next' : null;
    if (!way || found.some((other) => other.way === way)) return null;
    found.push({ way, href: link.action.go, label });
  }
  return el(
    'nav',
    { class: 'pager', 'aria-label': 'More' },
    found.map(({ way, href, label }) => {
      // `Previous: Its title` is what kind of link it is, over the title.
      const [, kind, title] = /^([^:]+): (.+)$/s.exec(label) ?? [];
      const inside = title === undefined ? label : way === 'next' ? [el('span', null, `${kind} →`), title.endsWith('→') ? title.slice(0, -1).trimEnd() : title] : [el('span', null, kind), title];
      return el('a', { class: way, href, rel: way === 'next' ? 'next' : 'prev', 'aria-current': current(at, href) }, inside);
    }),
  );
}

const row = (children: Views, options: { spread?: boolean } = {}): View => {
  const made: View = (at) => (options.spread ? neighbours(children, at) : null) ?? el('div', { class: classes('row', options.spread && 'spread') }, drawAll(children, at));
  const inside = ([children] as unknown[]).flat(8 as 1).filter(Boolean) as View[];
  if (inside.length && inside.every((one) => FILTERS.has(one))) FILTER_ROWS.set(made, inside);
  return made;
};
const card = (children: Views): View => (at) => el('article', { class: 'card' }, drawAll(children, at));

/** The views that are lists, which a grid may lay across. */
const LISTS = new WeakSet<View>();

const grid = (across: number, children: Views): View => (at) => {
  const inside = [children].flat(8 as 1).filter(Boolean) as View[];
  const n = Math.min(4, Math.max(1, Math.round(across)));
  // A grid that holds one list is that list, laid across; a list further in is an ordinary one.
  const single = inside.length === 1 && LISTS.has(inside[0]!);
  const outer = at.grid;
  at.grid = single ? n : 0;
  const made = drawAll(children, at);
  at.grid = outer;
  return single ? join(made) : el('div', { class: `grid g${n}` }, made);
};

const section = (title: Words, children: Views, options: { line?: Words; go?: string } = {}): View => (at) => {
  const { line, go } = options;
  const level = at.level + 1;
  const inner = words(title, at);
  const top = heading(at, level, { class: 't-section' }, inner);
  at.level = level;
  const inside = drawAll(children, at);
  at.level = level - 1;
  if (!line && !go) return el('section', { class: 'section' }, top, inside);
  // "See all" says of what to someone who only hears the links.
  const all = go ? el('a', { class: 'link', href: go }, 'See all', el('span', { class: 'hidden' }, ' of ', inner), icon('arrow')) : null;
  return el('section', { class: 'section' }, el('div', { class: 'section-head' }, el('div', null, top, line ? el('p', { class: 'muted' }, words(line, at)) : null), all), inside);
};

const list = <T>(items: readonly T[] | null | undefined, options: { numbered?: boolean; go?: (item: T) => string; empty?: string }, each: (item: T) => Views): View => {
  const made: View = (at) => drawList(at, items, options, each);
  LISTS.add(made);
  return made;
};

const drawList = <T>(at: Drawing, items: readonly T[] | null | undefined, options: { numbered?: boolean; go?: (item: T) => string; empty?: string }, each: (item: T) => Views): Html | null => {
  if (!items?.length) return options.empty ? el('p', { class: 'empty' }, options.empty) : null;
  const across = at.grid;
  at.grid = 0;
  const outer = at.cover;
  const rows: (Html | null)[] = [];
  /** A list of nothing but badges flows as tags do, whatever it was laid in. */
  let tags = true;
  const inner = at.inRow;
  let drawn = 0;
  for (const item of items) {
    if (inner && drawn++ === INNER_ITEMS) {
      at.warn?.(`${at.path} draws at most ${INNER_ITEMS} items of a list inside a row: the rest are left out`);
      break;
    }
    if (at.room.items <= 0 || at.room.chars <= 0) {
      at.warn?.(`${at.path} draws at most ${PAGE_ITEMS} items and ${PAGE_CHARS} characters of them: the rest are left out`);
      break;
    }
    at.room.items--;
    at.inRow = true;
    const row = attempt(at, () => {
      at.cover = options.go ? safeUrl(options.go(item)) : null;
      const linked = at.cover !== null;
      const inside = drawAll(each(item), at);
      tags &&= inside.length === 1 && String(inside[0]).startsWith('<span class="badge');
      const left = at.cover ? el('a', { class: 'cover', href: at.cover, 'aria-current': current(at, at.cover) }, el('span', { class: 'hidden' }, 'Open')) : null;
      return el('li', { class: linked ? 'linked' : null }, inside, left);
    });
    at.inRow = inner;
    at.room.chars -= String(row ?? '').length;
    rows.push(row);
  }
  at.cover = outer;
  at.grid = across;
  return el(options.numbered ? 'ol' : 'ul', { class: classes(tags && !options.numbered ? 'flow' : across ? `grid g${across}` : 'list', options.numbered && 'numbered') }, rows);
};

/** What a view is, for the ones a `hero` places by itself. */
const KINDS = new WeakMap<View, 'badge' | 'image' | 'emblem' | 'search' | 'stat'>();
const as = (kind: 'badge' | 'image' | 'emblem' | 'search' | 'stat', made: View): View => (KINDS.set(made, kind), made);

type Picture = { round?: boolean; wide?: boolean; small?: boolean; square?: boolean; blank?: boolean };
const image = (src: string | null | undefined, alt: string, options: Picture = {}): View => as(options.small || options.round ? 'emblem' : 'image', (at) => {
  const { round, wide, small, square, blank } = options;
  if (!safeUrl(src)) return blank && !src ? el('span', { class: classes('picture blank', round && 'round', wide && 'wide', small && 'small', square && 'square'), 'aria-hidden': 'true' }) : null;
  const [width, height] = round ? [400, 400] : square ? [600, 600] : wide ? [960, 540] : [800, 600];
  // A small picture, such as an author's face, is not one of the first that matter.
  const nth = small ? at.images : at.images++;
  return el('img', {
    class: classes('picture', round && 'round', wide && 'wide', small && 'small', square && 'square'),
    src,
    alt,
    width,
    height,
    loading: nth < 2 ? null : 'lazy',
    fetchpriority: nth === 0 ? 'high' : null,
    decoding: 'async',
  });
});

/** Under this much, a title and a line beside a picture would look lost: they go under it, in the middle. */
const SHORT = 80;
const lengthOf = (html: Child): number => String(join(html)).replace(/<[^>]*>/g, '').length;

/**
 * The opening of a page. Badges sit over the title; search, buttons and figures under the line. A picture goes
 * beside them, or above all of it in the middle when it is small or round, or there is little to say.
 */
const hero = (title: Words, line?: Words, children?: Views): View => (at) => {
  const level = at.h1 ? 2 : 1;
  const inner = words(title, at);
  const lead = line ? words(line, at) : null;
  const top = heading(at, level, {}, inner);
  const all = ([children ?? []].flat(8 as 1) as unknown[]).filter(Boolean) as View[];
  const drawn = (...kinds: (string | undefined)[]) => all.filter((one) => kinds.includes(KINDS.get(one))).flatMap((one) => drawAll(one, at));
  const badges = drawn('badge');
  const pictures = drawn('image', 'emblem');
  const searches = drawn('search');
  const actions = drawn(undefined);
  const stats = drawn('stat');
  const centred = pictures.length > 0 && (all.some((one) => KINDS.get(one) === 'emblem') || lengthOf(inner) + lengthOf(lead) <= SHORT);
  const art = pictures.length ? el('div', { class: 'hero-art' }, pictures) : null;
  const text = el(
    'div',
    { class: 'hero-text' },
    badges.length ? el('div', { class: 'row tags' }, badges) : null,
    top,
    lead === null ? null : el('p', { class: 'lead' }, lead),
    searches,
    actions.length ? el('div', { class: 'row' }, actions) : null,
    stats.length ? el('div', { class: 'stats' }, stats) : null,
  );
  return el('header', { class: classes('hero', art && (centred ? 'centred' : 'split')) }, centred ? [art, text] : [text, art]);
};

/**
 * A block at the side of a page, such as the list of its neighbours. On a narrow screen it folds away above the
 * content: a checkbox opens it, so it needs no script, and a wide screen shows it whatever the box says.
 */
const aside = (title: string, children: Views): View => (at) => {
  const { h1, here } = at;
  // Its own headings come under the page's, which is still to come.
  at.h1 = true;
  at.here = at.path;
  const inside = drawAll(children, at);
  at.h1 = h1;
  at.here = here;
  at.aside = el(
    'aside',
    { class: 'aside', 'aria-label': title },
    el('input', { type: 'checkbox', id: 'aside-open', class: 'aside-toggle', autocomplete: 'off' }),
    el('label', { for: 'aside-open', class: 'aside-title' }, title),
    el('div', { class: 'fold' }, inside),
  );
  return null;
};

const prose = (source: string | null | undefined): View => (at) => el('div', { class: 'prose' }, markdown(source ?? '', at.level + 1, at.sizes, at.memo));

type Neighbour = { label: string; href: string } | null | undefined;
/** At the end of an article: the one before and the one after. */
const pager = (previous: Neighbour, next: Neighbour): View => () => {
  if (!previous && !next) return null;
  const one = (to: Neighbour, way: string, rel: string, label: string) => (to ? el('a', { class: way, href: to.href, rel }, el('span', null, label), ' ', to.label) : null);
  return el('nav', { class: 'pager', 'aria-label': 'More' }, one(previous, 'previous', 'prev', 'Previous'), one(next, 'next', 'next', 'Next'));
};

const contents = (source: string | null | undefined): View => (at) => {
  const found = headings(source ?? '', at.level + 1, at.sizes, at.memo);
  if (!found.length) return null;
  // One at a time: a function can be given only so many.
  const top = found.reduce((least, h) => Math.min(least, h.level), 6);
  return el(
    'nav',
    { class: 'contents', 'aria-label': 'Contents' },
    el('p', null, 'On this page'),
    el('ul', null, found.filter((h) => h.level <= top + 1).map((h) => el('li', { class: h.level > top ? 'sub' : null }, el('a', { href: `#${h.id}` }, h.text)))),
  );
};

const quote = (value: Words, who?: Words): View => (at) =>
  el('figure', { class: 'quote' }, el('blockquote', null, el('p', null, words(value, at))), who ? el('figcaption', null, words(who, at)) : null);

const code = (value: Words): View => (at) => el('pre', { class: 'code', tabindex: 0 }, el('code', null, words(value, at)));

const iconView = (name: IconName): View => () => icon(name);

function field(one: Field, at: Drawing, form: number, failed: Answer['failed']): Html {
  const { name, type, label, required, min, max, whole, lines, choices, options } = one;
  const id = `f${form}-${name}`;
  // What was typed comes back after a refusal; what the form itself sends does not.
  const typed = failed && label !== undefined ? (failed.typed[name] ?? '') : undefined;
  const value = typed === undefined ? one.value : type === 'bool' ? typed !== '' : typed;
  const shown = value === null || value === undefined ? '' : String(value);
  if (label === undefined) return el('input', { type: 'hidden', name, value: shown, 'data-type': type });
  const wrong = failed && Object.hasOwn(failed.fields, name) ? failed.fields[name] : undefined;
  const error = el('p', { class: 'error', id: `${id}-error` }, wrong);
  const described = { 'aria-describedby': `${id}-error`, 'aria-invalid': wrong ? 'true' : null };
  if (type === 'choice') {
    const radios = (choices ?? []).map((c) => el('label', { class: 'chip' }, el('input', { type: 'radio', name, value: c, checked: c === value, required }), choiceWords(c)));
    return el('fieldset', { class: 'field', 'data-field': name }, el('legend', null, label), el('div', { class: 'chips' }, radios), error);
  }
  if (type === 'bool') {
    const input = el('input', { ...described, id, type: 'checkbox', role: 'switch', name, checked: value === true });
    return el('div', { class: 'field check', 'data-field': name }, input, el('label', { for: id }, label), error);
  }
  const common = { ...described, id, name, 'data-type': type };
  let input: Html;
  if (type === 'item') {
    const list = (options ?? []).map((o) => el('option', { value: o.value, selected: o.value === shown }, o.label));
    input = el('select', { ...common, required }, el('option', { value: '' }, 'Choose'), list);
  } else if (lines && lines > 1) {
    input = el('textarea', { ...common, rows: lines, required }, shown);
  } else {
    const number = type === 'number' || type === 'money';
    const kind = number ? 'number' : type === 'dateTime' ? 'datetime-local' : type;
    // A length of text is the server's to count, as people see characters; the browser counts otherwise.
    const limits = number || type === 'date' || type === 'dateTime' ? { min: min ?? null, max: max ?? null, step: type === 'money' ? '0.01' : number ? (whole ? '1' : 'any') : null } : {};
    input = el('input', { ...common, type: kind, value: shown, ...limits, required, autocomplete: type === 'email' ? 'email' : null });
  }
  return el('div', { class: 'field', 'data-field': name }, el('label', { for: id }, label, !required && el('span', { class: 'muted' }, ' (optional)')), input, error);
}

const form = (label: string, action: Send, fields: readonly Field[]): View => (at) => {
  const n = ++at.forms;
  const made = sending(at, action, Object.fromEntries(fields.map((one) => [one.name, one.type])));
  const key = made?.key ?? '';
  // A date and time has no time zone without the script.
  const without = made !== null && posts(action) && !fields.some((one) => one.type === 'dateTime');
  if (!without) at.sends.delete(key);
  const failed = made && at.answer?.key === key ? at.answer.failed : undefined;
  return el(
    'form',
    // Never by address, whatever happens to the script: a `post` keeps what was typed out of it.
    { class: 'form', method: 'post', 'data-send': made?.told },
    without ? hidden(key) : null,
    fields.map((one) => field(one, at, n, failed)),
    el('div', { class: 'row' }, el('button', { class: 'button', type: 'submit', disabled: !made }, label), said(at, key, 'p')),
    without || !made ? null : NEEDS_SCRIPT(),
  );
};

export const view = {
  text, time, stat: (...given: Parameters<typeof stat>) => as('stat', stat(...given)), badge: (...given: Parameters<typeof badge>) => as('badge', badge(...given)),
  search: (name: string, placeholder: string) => filter(as('search', search(name, placeholder)), { name, kind: 'search' }),
  select: (name: string, label: string, from?: readonly (string | null | undefined)[]) =>
    filter(select(name, label, from), { name, kind: 'select', choices: (at) => (from ? new Set(from.filter(Boolean)).size : (at.spec[name]?.choices?.length ?? 0)) }),
  toggle: (name: string, label: string) => filter(toggle(name, label), { name, kind: 'toggle' }),
  bars, progress, button, link, row, column, card, grid, section, list, image, hero,
  markdown: prose, contents, quote, code, icon: iconView, form, pager, aside,
};
