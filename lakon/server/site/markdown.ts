// Markdown, read in one pass over the lines and one over each run of text, so that no text is slow to read.
// What it does not know stays text: no HTML is ever passed through.
import { piled } from '../chars.ts';
import { el, join, safeUrl, type Child, type Html } from './html.ts';

export type Heading = { id: string; text: string; level: number };
/** How deep quotes, lists and emphasis go. Deeper marks are left as they are. */
const DEPTH = 8;
const COLUMNS = 30;
/**
 * How many blocks, cells and marks one document may make. What is after that stays words. With no more than
 * about 120 characters of HTML to each, a short text cannot make a long page.
 */
const PIECES = 20_000;
/** Headings past this have no address, and are not listed in the contents. */
const HEADINGS = 200;

/** The size of a picture at an address, where it is known. */
export type Sizes = (url: string) => [width: number, height: number] | undefined;
type State = { sizes: Sizes; headings: Heading[]; ids: Map<string, number>; used: Set<string>; base: number; last: number; first: number; pieces: number };

const indentOf = (line: string): number => {
  let n = 0;
  while (line[n] === ' ') n++;
  return n;
};
const FENCE = /^ {0,3}(```|~~~)/;
const RULE = (line: string) => {
  const mark = line.trim()[0];
  if (mark !== '-' && mark !== '*' && mark !== '_') return false;
  let n = 0;
  for (const c of line) {
    if (c === mark) n++;
    else if (c !== ' ') return false;
  }
  return n >= 3;
};
const ITEM = /^( *)(?:([-*+])|(\d{1,9})[.)])( +|$)/;
const HEADING = /^ {0,3}(#{1,6})(?: |$)/;
const QUOTE = /^ {0,3}>/;

/** `#` marks at the end of a heading, found from the end so that long runs of spaces cost nothing. */
function headingText(line: string, from: number): string {
  const text = line.slice(from).trim();
  let end = text.length;
  while (end && text[end - 1] === '#') end--;
  return end === text.length || (end && text[end - 1] !== ' ') ? text : text.slice(0, end).trimEnd();
}

function cells(line: string): string[] {
  const out: string[] = [];
  let cell = '';
  let code = false;
  for (let i = 0; i < line.length && out.length <= COLUMNS; i++) {
    const c = line[i]!;
    if (c === '\\' && line[i + 1] === '|') (cell += '|'), i++;
    else if (c === '|' && !code) out.push(cell), (cell = '');
    else {
      if (c === '`') code = !code;
      cell += c;
    }
  }
  out.push(cell);
  if (!out[0]!.trim()) out.shift();
  if (out.length && !out.at(-1)!.trim()) out.pop();
  return out.map((s) => s.trim());
}

const isDivider = (line: string) => line.includes('-') && line.includes('|') && cells(line).every((c) => /^:?-+:?$/.test(c));
const starts = (line: string) => FENCE.test(line) || HEADING.test(line) || QUOTE.test(line) || ITEM.test(line) || RULE(line);

export const slugOf = (text: string): string =>
  (piled(text) ? '' : text).toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 80).replace(/\p{Surrogate}|^-|-$/gu, '') || 'section';

function anchor(state: State, text: string): string {
  const base = slugOf(text);
  let n = state.ids.get(base) ?? 1;
  let id = n === 1 ? base : `${base}-${n}`;
  while (state.used.has(id)) id = `${base}-${++n}`;
  state.ids.set(base, n + 1);
  state.used.add(id);
  return id;
}

/** What is inside each paragraph, for a list item that is only one. */
const WORDS = new WeakMap<Html, Html>();

function blocks(lines: string[], state: State, depth: number): Html[] {
  const out: Html[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    if (state.pieces <= 0) {
      out.push(el('p', null, lines.slice(i).join('\n')));
      break;
    }
    state.pieces--;
    const fence = FENCE.exec(line)?.[1];
    if (fence) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith(fence); i++) code.push(lines[i]!);
      i++;
      out.push(el('pre', { tabindex: 0 }, el('code', null, code.join('\n'))));
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const inside = inline(headingText(line, heading[0].length), state);
      const hashes = heading[1]!.length;
      // The first heading sits right under the page's own, and no heading jumps a level.
      if (!state.first) state.first = hashes;
      const level = Math.min(6, Math.max(state.base, Math.min(state.last + 1, state.base + hashes - state.first)));
      state.last = level;
      const id = state.headings.length < HEADINGS ? anchor(state, inside.text) : null;
      if (id) state.headings.push({ id, text: inside.text, level });
      out.push(el(`h${level}`, { id }, inside.html));
      i++;
      continue;
    }
    if (RULE(line)) {
      out.push(el('hr'));
      i++;
      continue;
    }
    if (depth < DEPTH && QUOTE.test(line)) {
      const inner: string[] = [];
      for (; i < lines.length; i++) {
        const next = lines[i]!;
        if (QUOTE.test(next)) inner.push(next.slice(next.indexOf('>') + 1).replace(/^ /, ''));
        // A line with no mark goes on with the quoted paragraph.
        else if (next.trim() && inner.at(-1)?.trim() && !starts(next)) inner.push(next);
        else break;
      }
      out.push(el('blockquote', null, blocks(inner, state, depth + 1)));
      continue;
    }
    if (depth < DEPTH && ITEM.test(line)) {
      i = list(lines, i, state, depth, out);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isDivider(lines[i + 1]!)) {
      const head = cells(line).slice(0, COLUMNS);
      const align = cells(lines[i + 1]!).map((c) => (c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : null));
      const rows: Html[] = [];
      for (i += 2; i < lines.length && lines[i]!.includes('|') && state.pieces > 0; i++) {
        // A short row is left short: filled out, a line of one mark would become thirty cells.
        const row = cells(lines[i]!).slice(0, head.length);
        state.pieces -= 1 + row.length;
        rows.push(el('tr', null, row.map((cell, column) => el('td', { class: align[column] }, inline(cell, state).html))));
      }
      state.pieces -= head.length;
      const headRow = el('tr', null, head.map((cell, column) => el('th', { scope: 'col', class: align[column] }, inline(cell, state).html)));
      out.push(el('div', { class: 'table', tabindex: 0 }, el('table', null, el('thead', null, headRow), el('tbody', null, rows))));
      continue;
    }
    const paragraph = [line];
    for (i++; i < lines.length && lines[i]!.trim() && !starts(lines[i]!) && !(lines[i]!.includes('|') && isDivider(lines[i + 1] ?? '')); i++) paragraph.push(lines[i]!);
    const words = join(inline(paragraph.map((p) => p.trimStart()).join('\n').trimEnd(), state).html);
    const block = el('p', null, words);
    WORDS.set(block, words);
    out.push(block);
  }
  return out;
}

/** One list from line `i`: its items, and under each what is set further in. */
function list(lines: string[], i: number, state: State, depth: number, out: Html[]): number {
  const first = ITEM.exec(lines[i]!)!;
  const indent = first[1]!.length;
  const ordered = first[3] !== undefined;
  const items: Html[] = [];
  while (i < lines.length && state.pieces > 0) {
    state.pieces--;
    const mark = ITEM.exec(lines[i]!);
    if (!mark || mark[1]!.length !== indent || (mark[3] !== undefined) !== ordered) break;
    const width = mark[0].length;
    const inner = [lines[i]!.slice(width)];
    let loose = false;
    for (i++; i < lines.length; i++) {
      const next = lines[i]!;
      if (!next.trim()) {
        inner.push('');
        continue;
      }
      const set = indentOf(next);
      if (set > indent) inner.push(next.slice(Math.min(set, width)));
      else if (!starts(next) && inner.at(-1)) inner.push(next.trimStart());
      else break;
    }
    while (inner.at(-1) === '') inner.pop(), (loose = true);
    const made = blocks(inner, state, depth + 1);
    // A short item is just its words, with no paragraph round them.
    const only = made.filter((block) => WORDS.has(block)).length === 1 ? WORDS.get(made[0]!) : undefined;
    items.push(el('li', null, only ? [only, ...made.slice(1)] : made));
    // Blank lines between items do not end the list.
    if (loose && !ITEM.test(lines[i] ?? '')) break;
  }
  const start = ordered && first[3] !== '1' ? Number(first[3]) : null;
  out.push(el(ordered ? 'ol' : 'ul', { start }, items));
  return i;
}

type Token = { kind: 'text' | 'mark' | 'code' | 'break' | 'image' | 'open' | 'close'; text: string; url?: string; tag?: string };

const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const WORD = /[\p{L}\p{N}]/u;

/** Words, with `code`, emphasis, links and pictures. Each mark is matched against the last of its own kind. */
function inline(source: string, state: State): { html: Child[]; text: string } {
  const tokens: Token[] = [];
  let text = '';
  const flush = () => {
    if (text) tokens.push({ kind: 'text', text }), (text = '');
  };
  /** A mark, code, picture or break. */
  const add = (token: Token) => (state.pieces--, tokens.push(token));
  /** Characters looked at for the ends of addresses, which in all is kept to a few times the text. */
  let looked = 0;
  // Where each length of backtick run occurs, so that finding the closing one is one step.
  const ticks = new Map<number, number[]>();
  for (const match of source.matchAll(/`+/g)) {
    let found = ticks.get(match[0].length);
    if (!found) ticks.set(match[0].length, (found = []));
    found.push(match.index);
  }
  const passed = new Map<number, number>();
  /** Open marks, by kind: where each is among the tokens. */
  const open: Record<string, number[]> = { '*': [], '**': [], _: [], __: [], '[': [] };
  /** Forgets marks opened inside what has just been closed: they cannot reach out of it. */
  const forget = (after: number) => {
    for (const stack of Object.values(open)) while (stack.length && stack.at(-1)! > after) stack.pop();
  };
  let depth = 0;
  for (let i = 0; i < source.length; i++) {
    if (state.pieces <= 0) {
      text += source.slice(i);
      break;
    }
    const c = source[i]!;
    if (c === '\\' && PUNCTUATION.test(source[i + 1] ?? '')) text += source[++i];
    else if (c === ' ') {
      // A run of spaces at once. Two or more at the end of a line break it, and one is dropped.
      let end = i + 1;
      while (source[end] === ' ') end++;
      if (source[end] !== '\n') text += source.slice(i, end);
      else if (end - i >= 2) flush(), add({ kind: 'break', text: '' });
      i = end - 1;
    } else if (c === '`') {
      let n = 1;
      while (source[i + n] === '`') n++;
      const at = ticks.get(n) ?? [];
      let next = passed.get(n) ?? 0;
      while (next < at.length && at[next]! < i + n) next++;
      passed.set(n, next);
      const end = at[next];
      if (end === undefined) text += source.slice(i, i + n);
      else {
        flush();
        let code = source.slice(i + n, end).replace(/\n/g, ' ');
        if (code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
        add({ kind: 'code', text: code });
        i = end;
      }
      i += n - 1;
    } else if (c === '*' || c === '_') {
      const mark = source[i + 1] === c ? c + c : c;
      const before = source[i - 1] ?? ' ';
      const after = source[i + mark.length] ?? ' ';
      const inWord = c === '_' && WORD.test(before) && WORD.test(after);
      const stack = open[mark]!;
      flush();
      if (!inWord && stack.length && !/\s/.test(before) && stack.at(-1)! < tokens.length - 1 && depth < 1000) {
        const from = stack.pop()!;
        forget(from);
        const tag = mark.length === 2 ? 'strong' : 'em';
        tokens[from] = { kind: 'open', text: mark, tag };
        add({ kind: 'close', text: mark, tag });
        depth++;
      } else {
        if (!inWord && !/\s/.test(after) && stack.length < 100) stack.push(tokens.length);
        add({ kind: 'mark', text: mark });
      }
      i += mark.length - 1;
    } else if (c === '[' || (c === '!' && source[i + 1] === '[')) {
      flush();
      const image = c === '!';
      if (open['[']!.length < 100) open['[']!.push(tokens.length);
      add({ kind: 'mark', text: image ? '![' : '[' });
      if (image) i++;
    } else if (c === ']' && source[i + 1] === '(' && open['[']!.length && looked < 4 * source.length + 10_000) {
      // An address is short and has no space: looked for in a limited stretch.
      let end = i + 2;
      let level = 0;
      for (; end < source.length && end - i < 2000; end++) {
        const d = source[end]!;
        if (d === '(') level++;
        else if (d === ')' && level-- === 0) break;
        else if (d === '\n') break;
      }
      looked += end - i;
      if (source[end] !== ')') {
        text += c;
        continue;
      }
      flush();
      const from = open['[']!.pop()!;
      forget(from);
      const url = source.slice(i + 2, end).trim().split(' ')[0]!;
      if (tokens[from]!.text === '![') {
        const alt = tokens.splice(from).slice(1).map((token) => token.text).join('');
        tokens.push({ kind: 'image', text: alt, url });
      } else {
        // No link inside a link.
        open['[']!.length = 0;
        tokens[from] = { kind: 'open', text: '', tag: 'a', url };
        tokens.push({ kind: 'close', text: '', tag: 'a' });
      }
      i = end;
    } else text += c;
  }
  flush();

  let plain = '';
  const stack: { token?: Token; inside: Child[] }[] = [{ inside: [] }];
  for (const token of tokens) {
    const top = stack.at(-1)!.inside;
    if (token.kind === 'open') stack.push({ token, inside: [] });
    else if (token.kind === 'close') {
      const done = stack.pop()!;
      // Deeper than this, the words are kept and the marks dropped.
      const made = stack.length > 16 ? done.inside : done.token!.tag === 'a'
        ? safeUrl(done.token!.url) ? el('a', { href: done.token!.url }, done.inside) : done.inside
        : el(done.token!.tag!, null, done.inside);
      stack.at(-1)!.inside.push(Array.isArray(made) ? join(made) : made);
    } else if (token.kind === 'code') top.push(el('code', null, token.text)), (plain += token.text);
    else if (token.kind === 'break') top.push(el('br'));
    else if (token.kind === 'image') {
      const [width, height] = state.sizes(token.url!) ?? [];
      top.push(safeUrl(token.url) ? el('img', { src: token.url, alt: token.text, width, height, loading: 'lazy', decoding: 'async' }) : token.text);
    } else top.push(token.text), (plain += token.text);
  }
  return { html: stack[0]!.inside, text: plain.trim() };
}

type Read = { html: Html; headings: Heading[] };
const unknown: Sizes = () => undefined;

/** Documents already read, kept while their source and HTML fit in `max` characters. One for each site. */
export class Memo {
  held = 0;
  #kept = new Map<string, { read: Read; size: number }>();
  #max: number;
  constructor(max: number) {
    this.#max = max;
  }
  get(key: string): Read | undefined {
    const found = this.#kept.get(key);
    // Used now, so the last to go.
    if (found) this.#kept.delete(key), this.#kept.set(key, found);
    return found?.read;
  }
  set(key: string, read: Read): void {
    const size = key.length + String(read.html).length + 200;
    if (size > this.#max) return;
    this.held += size;
    this.#kept.set(key, { read, size });
    for (const [oldest, one] of this.#kept) {
      if (this.held <= this.#max) break;
      this.#kept.delete(oldest);
      this.held -= one.size;
    }
  }
}

function read(source: string, base: number, sizes: Sizes, memo?: Memo): Read {
  const key = memo ? `${base}\n${source}` : '';
  let found = memo?.get(key);
  if (found) return found;
  const state: State = { sizes, headings: [], ids: new Map(), used: new Set(), base, last: base - 1, first: 0, pieces: PIECES };
  const html = join(blocks(source.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n'), state, 0));
  found = { html, headings: state.headings };
  memo?.set(key, found);
  return found;
}

/** `base` is the level of the first heading: 2, right under the page's own. */
export const markdown = (source: string, base = 2, sizes: Sizes = unknown, memo?: Memo): Html => read(source, base, sizes, memo).html;
export const headings = (source: string, base = 2, sizes: Sizes = unknown, memo?: Memo): Heading[] => read(source, base, sizes, memo).headings;
