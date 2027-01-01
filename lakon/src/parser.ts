import type { FunctionName, AppDecl, ContentDecl, SiteDecl, Declaration, Entry, Expr, Field, Name, Program, Query, Screen, Step, Style, TypeDecl, TypeRef, View, ViewDecl } from './ast.ts';
import { ICON_NAMES } from './icons.ts';
import { closest, type Diagnostics, type Fix, type Span } from './diagnostics.ts';
import { parseApi, parseFlow, parseTable } from './parse-server.ts';
import { HTTP_METHODS, tokenize, type Line, type StringPart, type Token } from './lexer.ts';

export class Abort extends Error {}

/** Views that only a `page` has. */
export const PAGE_VIEWS = ['hero', 'markdown', 'contents', 'link', 'quote', 'code', 'aside'];
export const STYLE_WORDS = ['title', 'heading', 'small', 'bold', 'muted', 'success', 'warning', 'danger', 'spread', 'round', 'wide', 'square', 'numbered', 'quiet'];
export const VIEW_WORDS = ['text', 'badge', 'icon', 'image', 'stat', 'bars', 'progress', 'button', 'search', 'select', 'toggle', 'date', 'pick', 'tick', 'row', 'column', 'card', 'grid', 'section', 'list', 'use', 'form', ...PAGE_VIEWS];
const SCREEN_WORDS = ['title', 'data', 'state', 'shared', 'let', ...VIEW_WORDS];
const TOP_WORDS = ['app', 'type', 'screen', 'view', 'table', 'api', 'flow', 'site', 'page', 'content'];
const ACTION_WORDS = ['go', 'back', 'refresh', 'set', 'confirm', 'toast', 'signIn', 'signOut', 'open', ...HTTP_METHODS];
const RULE_WORDS = ['required', 'min', 'max', 'whole', 'lines', 'typed', 'confirm', 'first', 'last', 'exact', 'noSpaces', 'ascii', 'alnum', 'when', 'from'];
export const RESERVED = new Set(['and', 'or', 'not', 'if', 'else', 'in', 'contains', 'as', 'when', 'where', 'sort', 'desc', 'then', 'none', 'now', 'today', 'true', 'false']);
const PROTO = '`__proto__` means something of its own to what is emitted: take another name.';
export const LITERAL_WORDS = ['none', 'now', 'today', 'true', 'false'];
/** Words that also name a field, an input or a state: where a value ends is where one of them cannot be the word. */
const SOFT_WORDS = ['sort', 'when', 'then', 'where', 'desc', 'as', 'contains', 'in'];
/** Views that may end with `icon name`. */
const ICONED = ['button', 'badge', 'stat', 'section'];
/** What may follow a value, so that the word before it was one. */
const AFTER_VALUE = ['==', '!=', '<', '<=', '>', '>=', '+', '-', '*', '/', ',', ')', '}', ']', ':', '??', '->', 'limit', ...SOFT_WORDS, 'and', 'or', 'not', 'is', 'if', 'else', 'required', 'min', 'max', 'lines', 'from', 'whole', 'typed'];
const COMPARISONS = ['==', '!=', '<', '<=', '>', '>=', 'in', 'contains', 'startsWith', 'endsWith'];

/** Cursor over the tokens of one line. */
export class Cursor {
  private index = 0;
  /** Item names retained by earlier filtered lists in this server block. */
  listItems?: ReadonlyMap<string, string>;
  readonly tokens: Token[];
  readonly diagnostics: Diagnostics;

  readonly line: Line;

  constructor(tokens: Token[], diagnostics: Diagnostics, line: Line) {
    this.line = line;
    this.tokens = tokens;
    this.diagnostics = diagnostics;
  }

  /** Set where a `=` after an expression starts what follows it, and is not a mistyped `==`. */
  equalsEnds = false;

  get peek(): Token {
    return this.tokens[this.index]!;
  }

  ahead(count: number): Token {
    return this.tokens[Math.min(this.index + count, this.tokens.length - 1)]!;
  }

  get done(): boolean {
    return this.peek.kind === 'end';
  }

  mark(): number {
    return this.index;
  }

  reset(index: number): void {
    this.index = index;
  }

  next(): Token {
    const token = this.peek;
    if (token.kind !== 'end') this.index++;
    return token;
  }

  is(value: string): boolean {
    const token = this.peek;
    return (token.kind === 'punct' || token.kind === 'word') && token.value === value;
  }

  take(value: string): Token | undefined {
    return this.is(value) ? this.next() : undefined;
  }

  fail(message: string, token: Span = this.peek, expected?: string[], mend?: { fix: Fix[]; safe: boolean }): never {
    this.diagnostics.report('syntax', token, message, mend ? { expected, ...mend } : { expected });
    throw new Abort();
  }

  expect(value: string, message = `Expected \`${value}\` here.`): Token {
    const found = this.take(value);
    if (found) return found;
    if (value === ')' || value === ']' || value === '}') this.needsItem();
    return this.fail(message);
  }

  /** `items limit 1`, `items sort at`: the two that end a list go with a name for each item. */
  needsItem(before = this.index): void {
    const word = this.tokens[this.index]?.value;
    if (word !== 'limit' && word !== 'sort') return;
    let start = before - 1;
    while (start >= 2 && this.tokens[start - 1]?.value === '.' && this.tokens[start - 2]?.kind === 'word') start -= 2;
    if (this.tokens[start]?.kind !== 'word') return;
    const source = this.tokens.slice(start, before).map((token) => token.value).join('');
    const item = source === 'x' ? 'y' : 'x';
    const after = this.tokens[this.index + 1];
    const rest = word === 'limit' ? (after?.kind === 'number' ? after.value : '10') : after?.kind === 'word' && after.value !== item ? `${item}.${after.value}` : `${item}.name`;
    // Sure only where the line says how many, or by what.
    const sure = word === 'limit' ? after?.kind === 'number' : after?.kind === 'word' && after.value !== item && this.tokens[this.index + 2]?.value !== '.';
    const named: Fix[] = [{ line: this.tokens[start]!.line, column: this.tokens[start]!.column, length: 0, replacement: `${item} in ` }];
    if (word === 'sort' && sure) named.push({ line: after!.line, column: after!.column, length: 0, replacement: `${item}.` });
    this.fail(`\`${word}\` goes with a name for each item of the list. Write \`${item} in ${source} ${word} ${rest}\`.`, undefined, undefined, sure ? { fix: named, safe: true } : undefined);
  }

  word(what: string): Name {
    const token = this.peek;
    if (token.kind !== 'word') this.fail(`Expected ${what} here.`);
    this.next();
    return { name: token.value, span: token };
  }

  /** A name being declared. A field, an input or a state may also be one of `SOFT_WORDS`. */
  declare(what: string, soft = false): Name {
    const name = this.word(what);
    if (RESERVED.has(name.name) && !(soft && SOFT_WORDS.includes(name.name))) {
      this.diagnostics.report('reserved-name', name.span, `\`${name.name}\` is a word of the language and cannot be used as a name.`);
    }
    if (name.name === '__proto__') this.diagnostics.report('reserved-name', name.span, PROTO);
    return name;
  }

  /** What is written from the start of `from` to the end of `to`. */
  source(from: Span, to: Span): string {
    const line = this.line.continuation?.find(row => row.number === from.line) ?? this.line;
    const at = (column: number) => column - 1 - line.offset;
    return line.text.slice(at(from.column), from.line === to.line ? at(to.column) + to.length : undefined);
  }

  /** Reports and takes a `,` that does not separate anything. */
  comma(): boolean {
    if (!this.is(',')) return false;
    const trailing = this.ahead(1).kind === 'end';
    const message = trailing ? 'Lines do not end with `,`.' : 'Parts of a line are separated by spaces, not `,`.';
    this.diagnostics.report('foreign-syntax', this.next(), message, { replace: '', safe: true });
    return true;
  }

  end(): void {
    while (this.comma() && !this.done);
    if (this.done) return;
    const { value } = this.peek;
    if (value === '{' || value === '}') this.fail('Lakon has no braces here. Indent children by 2 spaces; inside quotes, `{value}` inserts a value.');
    if (value === '=') this.fail('There is no `=` here: leave it out, or use `==` to compare.');
    this.needsItem();
    this.fail(`Unexpected \`${value}\`. One statement per line.`);
  }
}

export function join(from: Span, to: Span): Span {
  if (from.line !== to.line) return from;
  return { ...from, length: to.column + to.length - from.column };
}

/** `a ?? b`: `b` where `a` is `none`. */
function fallback(c: Cursor): Expr {
  const value = disjunction(c);
  if (!c.take('??')) return value;
  const otherwise = fallback(c);
  return { kind: 'else', value, otherwise, span: join(value.span, otherwise.span) };
}

function formatted(c: Cursor): Expr {
  const operand = fallback(c);
  if (!c.take('as')) return operand;
  const format = formatName(c, 'a format after `as`');
  const value: Expr = { kind: 'as', operand, format, span: join(operand.span, format.span) };
  // A fallback before the format supplies a raw value. After it, supply display text.
  if (!c.take('??')) return value;
  const otherwise = formatted(c);
  return { kind: 'else', value, otherwise, span: join(value.span, otherwise.span) };
}

/** The whole of an expression: `as` binds tighter than `if else`. */
export function expression(c: Cursor): Expr {
  const then = formatted(c);
  if (c.is('?')) return ternary(c, then);
  if (c.is('elif')) c.fail(NO_ELIF);
  if (!c.take('if')) return then;
  const condition = disjunction(c);
  if (c.is('elif')) c.fail(NO_ELIF);
  c.expect('else', '`a if condition` needs `else` and the other value.');
  if (c.is('if')) c.fail(NO_ELIF);
  const otherwise = expression(c);
  // `else x in list where ...` reads as a test of `x`, and the words after it would be a puzzle.
  if (otherwise.kind === 'binary' && otherwise.op === 'in' && (c.is('where') || c.is('sort') || c.is(':'))) {
    c.fail('A filtered or mapped list beside `if` goes in brackets: `[x in list where ...] if c else [...]`.');
  }
  return { kind: 'cond', then, condition, otherwise, span: join(then.span, otherwise.span) };
}

const NO_ELIF = 'There is no `else if` or `elif`. The value comes first each time: `a if c else b if d else e`.';

/** `c ? a : b`, read as `a if c else b` and reported with that line. */
function ternary(c: Cursor, condition: Expr): Expr {
  const mark = c.next();
  const then = expression(c);
  c.expect(':', 'There is no `? :`. Write `a if condition else b`.');
  const otherwise = expression(c);
  const written = (part: Expr) => (part.kind === 'cond' && !part.parens ? `(${c.source(part.span, part.span)})` : c.source(part.span, part.span));
  const replacement = `${written(then)} if ${written(condition)} else ${written(otherwise)}`;
  const span = join(condition.span, otherwise.span);
  c.diagnostics.report('foreign-syntax', mark, `There is no \`? :\`. Write \`${replacement}\`.`, {
    fix: [{ line: span.line, column: span.column, length: span.length, replacement }],
    safe: true,
  });
  return { kind: 'cond', then, condition, otherwise, span };
}

function binary(c: Cursor, ops: string[], operand: (c: Cursor) => Expr): Expr {
  let left = operand(c);
  while (ops.some((op) => c.is(op))) {
    const token = c.next();
    const right = operand(c);
    left = { kind: 'binary', op: token.value, opSpan: token, left, right, span: join(left.span, right.span) };
  }
  return left;
}

const disjunction = (c: Cursor): Expr => binary(c, ['or'], conjunction);
const conjunction = (c: Cursor): Expr => binary(c, ['and'], negation);

function negation(c: Cursor): Expr {
  const not = c.take('not');
  if (!not) return comparison(c);
  const operand = negation(c);
  return { kind: 'not', operand, span: join(not, operand.span) };
}

function comparison(c: Cursor): Expr {
  const left = additive(c);
  let token: Token;
  // `x not in list`, `x is none` and `x is not none` say what they mean.
  const not = c.is('not') && c.ahead(1).value === 'in' ? c.next() : undefined;
  if (not) {
    const op = c.next();
    const right = additive(c);
    const test: Expr = { kind: 'binary', op: 'in', opSpan: op, left, right, span: join(left.span, right.span) };
    return { kind: 'not', operand: test, span: test.span };
  }
  if (c.is('is')) {
    const is = c.next();
    token = { ...is, kind: 'punct', value: c.take('not') ? '!=' : '==' };
  } else if (c.is('=') && c.ahead(1).value !== '>' && !c.equalsEnds) {
    c.diagnostics.report('foreign-syntax', c.peek, 'Use `==` to compare.', { replace: '==', safe: true });
    token = { ...c.next(), kind: 'punct', value: '==' };
  } else if (COMPARISONS.some((op) => c.is(op))) token = c.next();
  else return left;
  const right = additive(c);
  // `x in list == false` asks for what is not in it.
  if (token.value === 'in' && c.is('==') && ['true', 'false'].includes(c.ahead(1).value)) {
    c.next();
    const wanted = c.next().value === 'true';
    const test: Expr = { kind: 'binary', op: 'in', opSpan: token, left, right, span: join(left.span, right.span), parens: true };
    return wanted ? test : { kind: 'not', operand: test, span: test.span };
  }
  if (COMPARISONS.some((op) => c.is(op))) c.fail('Comparisons cannot be chained. Join two of them with `and`.');
  return { kind: 'binary', op: token.value, opSpan: token, left, right, span: join(left.span, right.span) };
}

const additive = (c: Cursor): Expr => binary(c, ['+', '-'], multiplicative);
const multiplicative = (c: Cursor): Expr => binary(c, ['*', '/'], unary);

function unary(c: Cursor): Expr {
  const minus = c.take('-');
  if (!minus) return postfix(c);
  const operand = unary(c);
  return { kind: 'negate', operand, span: join(minus, operand.span) };
}

function separated(left: Span, right: Span): boolean {
  return left.line !== right.line || left.column + left.length < right.column;
}

function postfix(c: Cursor, paired = false): Expr {
  let value = primary(c, paired);
  if (c.is('[') && c.ahead(1).kind === 'number' && c.ahead(2).value === ']') {
    const list = c.source(value.span, value.span);
    c.fail(c.ahead(1).value === '0' ? `There is no index. The first item is \`first(${list})\`.` : 'There is no index into a list. Sort it and take `first(...)`, or show it with `list`.');
  }
  while (c.take('.')) {
    const member = c.word('a field name after `.`');
    if (c.is('(') && !(paired && separated(member.span, c.peek))) {
      const same = oneMeaning(c, value, member);
      if (same) {
        value = same;
        continue;
      }
      const open = c.next();
      let close = open;
      for (let depth = 1; depth && !c.done; ) {
        close = c.next();
        if (close.kind === 'punct' && close.value === '(') depth++;
        else if (close.kind === 'punct' && close.value === ')') depth--;
      }
      const given = c.source(open, close).slice(1, -1).trim();
      const of = c.source(value.span, value.span);
      // `x.count()` can only be `count(x)`: what else means one thing was read above.
      const mend = member.name === 'count' && !given && close.value === ')' ? { fix: [{ line: value.span.line, column: value.span.column, length: close.column + close.length - value.span.column, replacement: `count(${of})` }], safe: true } : undefined;
      c.fail(method(member.name, of, given), member.span, undefined, mend);
    }
    value = { kind: 'member', object: value, member, span: join(value.span, member.span) };
  }
  return value;
}

/** A method of another language that says what Lakon's own words say, read as those; else `undefined`. */
function oneMeaning(c: Cursor, of: Expr, member: Name): Expr | undefined {
  const { name } = member;
  const compares = name === 'startsWith' || name === 'endsWith' || name === 'includes';
  if (!compares && !['length', 'toLowerCase', 'toUpperCase', 'trim'].includes(name)) return undefined;
  const start = c.mark();
  c.next();
  // One value to compare with, or none: anything else is left to the message.
  const given = compares && !c.is(')') ? expression(c) : undefined;
  const close = (!compares || given) && c.take(')');
  if (!close) {
    c.reset(start);
    return undefined;
  }
  const span = join(of.span, close);
  if (given) return { kind: 'binary', op: name === 'includes' ? 'contains' : name, opSpan: member.span, left: of, right: given, span, parens: true, ...(name === 'includes' ? { includes: true as const } : {}) };
  if (name === 'length') return { kind: 'member', object: of, member, span };
  return { kind: 'func', fn: name === 'trim' ? 'trim' : name === 'toLowerCase' ? 'lower' : 'upper', args: [of], span };
}

/** A condition or value of the other language, in Lakon's words. */
const inWords = (code: string) =>
  code.replace(/===?/g, '==').replace(/!==?/g, '!=').replace(/\s*&&\s*/g, ' and ').replace(/\s*\|\|\s*/g, ' or ').replace(/!(?!=)/g, 'not ').replace(/'/g, '"');

/** What to write instead of a method call: the Lakon form, of what was called and with what was given. */
function method(name: string, of: string, given: string): string {
  const args = inWords(given);
  const arrow = /^\(?\s*(\w+)\s*(?:,\s*\w+\s*)?\)?\s*=>\s*(.+)$/.exec(args);
  const [item, body] = arrow ? [arrow[1]!, arrow[2]!] : ['x', undefined];
  const where = body ?? 'x.done';
  const written: Record<string, string> = {
    startsWith: `${of} startsWith ${args}`,
    endsWith: `${of} endsWith ${args}`,
    includes: /^"/.test(args) ? `${of} contains ${args}` : `${args} in ${of}\` for a list, or for text \`${of} contains ${args}`,
    trim: of,
    toLowerCase: `lower(${of})`,
    lower: `lower(${of})`,
    toUpperCase: `upper(${of})`,
    upper: `upper(${of})`,
    replace: `replace(${of}, ${args})`,
    length: `length(${of})\` for text, or \`count(${of})`,
    count: `count(${of})`,
    toFixed: `round(${of}, ${args || '0'})`,
    filter: `${item} in ${of} where ${where}`,
    find: `first(${item} in ${of} where ${where})`,
    some: `any(${item} in ${of} where ${where})`,
    every: `count(${item} in ${of} where not (${where})) == 0`,
    map: `${item} in ${of}: ${body ?? 'x.name'}`,
    forEach: `list ${item} in ${of}`,
    join: `list x in ${of}`,
    reduce: `sum(x in ${of}: x.amount)`,
    sum: `sum(x in ${of}: x.amount)`,
    sort: `x in ${of} sort x.name`,
    slice: `x in ${of} limit ${args.split(',').at(-1)!.trim() || '5'}`,
    push: `[a, b]`,
  };
  written.contains = written.includes!;
  written.replaceAll = written.replace!;
  written.take = written.limit = written.slice!;
  const code = Object.hasOwn(written, name) ? written[name]! : of;
  const note: Record<string, string> = {
    trim: ' What is typed is already trimmed.',
    join: ' Show each on its own line, with views indented under it.',
    map: ` To show them, \`list ${item} in ${of}\` with views indented under it.`,
    slice: ' `limit n` ends a list.',
    take: ' `limit n` ends a list.',
    forEach: ' Put its views indented under it.',
    push: ' A list is written out; an api stores an item with `add`: `add x: Type = {...}`.',
  };
  return `There are no methods, so no \`.${name}()\`. Write \`${code}\`.${Object.hasOwn(note, name) ? note[name] : ''}`;
}

function primary(c: Cursor, paired = false): Expr {
  const token = c.peek;
  if (c.is('<')) c.fail(NOT_JSX);
  if (c.is('{')) return braced(c);
  if (token.kind === 'number') {
    c.next();
    return duration(c, token) ?? { kind: 'number', value: token.value, span: token };
  }
  if (token.kind === 'string') {
    c.next();
    return { kind: 'string', parts: parts(c, token.parts), span: token };
  }
  if (token.kind === 'word') {
    if (c.ahead(1).value === '(' && (FUNCTIONS.includes(token.value) || textComparison(token.value))) return call(c);
    if ((token.value === 'any' || token.value === 'exists') && c.ahead(1).value === '(') return some(c);
    // After a label, a separate parenthesis starts the next value. Known calls still win.
    if (c.ahead(1).value === '(' && !RESERVED.has(token.value) && !(paired && separated(token, c.ahead(1)))) {
      if (token.value === 'day' || token.value === 'date') c.fail(`There is no function \`${token.value}\`. A \`DateTime\` compares with a \`Date\` by its day; to keep that day as a \`Date\`, write \`first(dates(at, at)) ?? today\`, with your value for \`at\`.`, token);
      c.diagnostics.unknown('unknown-name', token, `There is no function \`${token.value}\`.`, token.value, FUNCTIONS);
      throw new Abort();
    }
    // `in` where a value is wanted is a choice word, as in `state: in | out`.
    const after = c.ahead(1);
    const named = SOFT_WORDS.includes(token.value) && (after.kind === 'end' || ((after.kind === 'punct' || after.kind === 'word') && AFTER_VALUE.includes(after.value)));
    if (RESERVED.has(token.value) && !LITERAL_WORDS.includes(token.value) && token.value !== 'in' && !named) {
      c.fail(`Expected a value before \`${token.value}\`.`);
    }
    c.next();
    return { kind: 'name', name: token.value, span: token };
  }
  if (c.take('(')) {
    const open = token;
    const inner = listInParens(c) ?? expression(c);
    const close = c.expect(')', 'This `(` is never closed with `)`.');
    if (inner.kind === 'query' && !inner.map && c.take(':')) return mapped(c, inner);
    return { ...inner, parens: true, span: join(open, close) };
  }
  const open = c.take('[');
  if (open) {
    const bracketed = listInBrackets(c, open);
    if (bracketed) return bracketed;
    const items: Expr[] = [];
    while (!c.is(']')) {
      items.push(c.is('{') ? object(c) : expression(c));
      if (!c.take(',')) break;
    }
    const close = c.expect(']', 'This `[` is never closed with `]`.');
    return { kind: 'list', items, span: join(open, close) };
  }
  return c.fail('Expected a value here.');
}

/** The word after `as`. `[T]` says of a list what `T` says of it. */
export function formatName(c: Cursor, what: string): Name {
  // `as "m:ss"`: shown as it is typed. The name keeps its quotes, so that it is no other format.
  if (c.peek.kind === 'string') {
    const token = c.peek;
    const written = plainText(c, 'a format after `as`');
    return { name: `"${written}"`, span: token };
  }
  if (!(c.is('[') && /^[A-Z]/.test(c.ahead(1).kind === 'word' ? (c.ahead(1) as { value: string }).value : '') && c.ahead(2).value === ']')) {
    const word = c.word(what);
    if (word.name === 'decimal2') c.fail('Two decimals are written `as decimal 2`.');
    if (word.name === 'decimal3') c.fail('Three decimals are written `as decimal 3`.');
    // `money whole`: no pennies where there are none.
    if (word.name === 'money' && c.is('whole')) {
      const whole = c.next();
      return { ...word, name: 'moneyWhole', span: join(word.span, whole) };
    }
    // An explicit precision omits the comma between thousands.
    if (word.name !== 'decimal' || c.peek.kind !== 'number') return word;
    if (c.peek.value !== '2' && c.peek.value !== '3') c.fail('`as decimal` has one decimal, `as decimal 2` has two and `as decimal 3` has three.');
    const places = c.peek;
    c.next();
    return { ...word, name: `decimal${places.value}`, span: join(word.span, places) };
  }
  c.next();
  const name = c.word(what);
  c.next();
  return { ...name, list: true };
}

/** The value of a field of an object: it may be a list, or another object. */
export const fieldValue = (c: Cursor): Expr => (c.is('{') ? objectValue(c) : project(c, listOr(c, true)));

/** Reuse only the name retained by this list, including inside a nested object. */
export function project(c: Cursor, value: Expr): Expr {
  const item = value.kind === 'name' && c.listItems?.get(value.name);
  if (!item || !c.is(':')) return value;
  c.next();
  const map = c.is('{') ? objectValue(c) : expression(c);
  return { kind: 'query', item: { name: item, span: value.span }, source: value, sort: [], map, span: join(value.span, map.span) };
}

/** An object, or `{...} if cond else none`. */
export function objectValue(c: Cursor): Expr {
  const then = object(c);
  if (!c.take('if')) return then;
  const condition = disjunction(c);
  c.expect('else', '`{...} if condition` needs `else` and the other value, such as `none`.');
  const otherwise = c.is('{') ? objectValue(c) : expression(c);
  return { kind: 'cond', then, condition, otherwise, span: join(then.span, otherwise.span) };
}

/** `{name: value, ...}` as a value. */
function object(c: Cursor): Expr {
  const open = c.peek;
  const fields = entries(c, 'A field', fieldValue);
  const close = c.tokens[c.mark() - 1]!;
  if (!fields.length) c.fail('An object needs at least one field: `{name: value}`.', join(open, close));
  const made: Expr = { kind: 'object', entries: fields, span: join(open, close) };
  // `{...} as Type`, wherever the object stands.
  const next = c.ahead(1);
  if (!c.is('as') || !((next.kind === 'word' && /^[A-Z]/.test(next.value)) || next.value === '[')) return made;
  c.next();
  const format = formatName(c, 'a type');
  return { kind: 'as', operand: made, format, span: join(made.span, format.span) };
}

/** Time words of other languages, and how many of Lakon's unit each one is. */
export const LONG_UNITS: Record<string, [number, string]> = {
  day: [1, 'd'], days: [1, 'd'], week: [1, 'w'], weeks: [1, 'w'], month: [1, 'mo'], months: [1, 'mo'], year: [1, 'y'], years: [1, 'y'],
  hour: [1, 'h'], hours: [1, 'h'], hr: [1, 'h'], hrs: [1, 'h'],
  min: [1, 'm'], mins: [1, 'm'], minute: [1, 'm'], minutes: [1, 'm'],
  sec: [1, 's'], secs: [1, 's'], second: [1, 's'], seconds: [1, 's'],
};
export const UNITS = ['s', 'm', 'h', 'd', 'w', 'mo', 'y'] as const;

/** `7d`: a number with its unit against it. */
function duration(c: Cursor, number: Token): Expr | undefined {
  const next = c.peek;
  if (next.kind !== 'word') return undefined;
  const unit = UNITS.find((entry) => entry === next.value);
  const long = Object.hasOwn(LONG_UNITS, next.value) ? LONG_UNITS[next.value] : undefined;
  if (!unit && !long) return undefined;
  // Apart from its number a word can be something else, as `min` is in `= 1 min 1`: it is only
  // taken for a unit where a length of time was plainly being added or taken away.
  const adjacent = next.column === number.column + number.length;
  const before = c.tokens[c.mark() - 2];
  if (!adjacent && (next.value === 'min' || (before?.value !== '+' && before?.value !== '-'))) return undefined;
  c.next();
  const span = join(number, next);
  if (!/^\d+$/.test(number.value)) c.fail('A length of time is a whole number, such as `36h`.', span);
  const amount = long ? Number(number.value) * long[0] : Number(number.value);
  const letter = (long ? long[1] : unit) as (typeof UNITS)[number];
  if (long || !adjacent) {
    c.diagnostics.report('foreign-syntax', span, `A length of time is written \`${amount}${letter}\`: \`s\`, \`m\`, \`h\` or \`d\` right after the number.`, { replace: `${amount}${letter}`, safe: true });
  }
  return { kind: 'duration', amount, unit: letter, span };
}

/** `{value}` outside quotes: the braces are dropped. */
function braced(c: Cursor): Expr {
  if (startsObject(c)) c.fail(OBJECTS);
  const open = c.next();
  const inner = expression(c);
  const close = c.expect('}', 'Values are written without braces. Inside quotes, `{value}` inserts one.');
  c.diagnostics.report('foreign-syntax', open, 'Values are written without braces, as in `text order.total`. Inside quotes, `{value}` inserts one.', {
    fix: [open, close].map((brace) => ({ line: brace.line, column: brace.column, length: 1, replacement: '' })),
    safe: true,
  });
  return inner;
}

function parts(c: Cursor, list: StringPart[]): (string | Expr)[] {
  return list.map((part) => {
    if ('text' in part) return part.text;
    const inner = new Cursor(part.tokens, c.diagnostics, c.line);
    if (inner.done) c.fail('Put a value between `{` and `}`.', part.span);
    const value = listValue(inner);
    inner.end();
    return value;
  });
}

/** The functions of values, with what each takes. */
const OF_VALUES: Record<string, string> = {
  random: 'list',
  days: 'from, to',
  hours: 'from, to',
  round: 'x',
  floor: 'x',
  ceil: 'x',
  sqrt: 'x',
  range: 'from, to',
  dates: 'from, to',
  weekday: 'date',
  year: 'date',
  month: 'date',
  hour: 'time',
  minute: 'time',
  codepoints: 'text',
  integer: 'text',
  lower: 'text',
  upper: 'text',
  replace: 'text, from, to',
  split: 'text',
  join: 'texts, separator',
  validEmail: 'text',
  alphanumeric: 'text',
  letters: 'text',
  digits: 'text',
  length: 'text',
  readingTime: 'text',
  plural: 'count, "word"',
  flat: 'x in list: x.tags',
};
const FUNCTIONS = ['count', 'sum', 'avg', 'min', 'max', 'first', 'unique', ...Object.keys(OF_VALUES)];

const OBJECTS =
  'There are no objects inside a value here: `{name: value}` is written as an item of a list, `[{name: value}]`, after `let x =`, `set x =`, `add x: Type =`, `return` and a request, and before `if cond else none`.';

/** `{name: ...` or `{...item`, where the braces are an object's and not ones to drop. */
export const startsObject = (c: Cursor): boolean => c.ahead(1).value === '...' || (c.ahead(1).kind === 'word' && c.ahead(2).value === ':');

/** The value of a `let`, which may be an object. */
export function letValue(c: Cursor): Expr {
  return c.is('{') && startsObject(c) ? objectValue(c) : listOr(c);
}

/** `(x in list where ...)`, when the parentheses hold a list. */
function listInParens(c: Cursor): Expr | undefined {
  if (!startsQuery(c) || LITERAL_WORDS.includes(c.peek.value)) return undefined;
  const start = c.mark();
  const result = query(c);
  if (c.take(':')) return mapped(c, result);
  if (c.is(')')) return result;
  c.reset(start);
  return undefined;
}

/**
 * `[x in list where ...]`, the list itself. `[x in a, b]` stays a list written out, of whether `x` is
 * in `a` and of `b`; `[x in a]` is the list, so that it is never a lone true or false by mistake.
 */
function listInBrackets(c: Cursor, open: Span): Expr | undefined {
  if (!startsQuery(c) || LITERAL_WORDS.includes(c.peek.value)) return undefined;
  const start = c.mark();
  let result = query(c);
  if (c.take(':')) result = mapped(c, result);
  else if (!result.where && !result.sort.length && !result.limit && !c.is(']')) {
    c.reset(start);
    return undefined;
  }
  const close = c.expect(']', 'This `[` is never closed with `]`.');
  return { ...result, parens: true, bracketed: true, span: join(open, close) };
}

/** `x in list ...` where a list may be wanted, otherwise an ordinary expression. */
export function listOr(c: Cursor, inObject = false): Expr {
  if (startsQuery(c) && !LITERAL_WORDS.includes(c.peek.value)) {
    const start = c.mark();
    const result = query(c, inObject);
    if (c.take(':')) return mapped(c, result, inObject);
    if (c.done || c.is('when') || c.is('then') || c.is('disabled') || c.is('}') || c.is(',') || c.is(')') || c.is(']')) return result;
    const word = c.take('as');
    if (word) return { kind: 'as', operand: result, format: formatName(c, 'a type'), span: join(result.span, word) };
    c.reset(start);
  }
  return expression(c);
}

/**
 * A value that may also be a filtered, sorted or mapped list without brackets. A bare `x in y` stays
 * the question whether `x` is in `y`.
 */
export function listValue(c: Cursor): Expr {
  const start = c.mark();
  const value = listOr(c, true);
  if (value.kind !== 'query' || value.bracketed || value.where || value.sort.length || value.limit || value.map) return value;
  c.reset(start);
  return expression(c);
}

/** `c in list: c.name` after `from`: the items to choose among, and what each is called. */
function items(c: Cursor, titled = false): Query {
  const source = query(c);
  // Keep the item in scope for the cells even when the title is missing.
  if (titled && c.done) {
    c.diagnostics.report('syntax', c.peek, 'After the list comes `:` and what to show for each item: `from c in list: c.name`.');
    source.map = { kind: 'string', parts: [], span: c.peek };
    return source;
  }
  // Under `rows`, a title in quotes can only be the title, with the `:` or without.
  if (!titled || c.peek.kind !== 'string') c.expect(':', 'After the list comes `:` and what to show for each item: `from c in list: c.name`.');
  c.equalsEnds = true;
  source.map = expression(c);
  c.equalsEnds = false;
  source.span = join(source.span, source.map.span);
  return source;
}

/** `: expr` after a list, which builds a new one. */
function mapped(c: Cursor, source: Query, inObject = false): Query {
  source.map = c.is('{') ? objectValue(c) : listOr(c, inObject);
  source.span = join(source.span, source.map.span);
  return source;
}

const mappedOr = (c: Cursor, source: Query): Query => (c.take(':') ? mapped(c, source) : source);

/** `any(x in list where ...)`: whether there is one. */
function some(c: Cursor): Expr {
  const fn = c.next();
  c.expect('(');
  const source = startsQuery(c) ? query(c) : expression(c);
  const close = c.expect(')');
  const span = join(fn, close);
  const count: Expr = { kind: 'count', source, span, any: true };
  return { kind: 'binary', op: '>', opSpan: fn, left: count, right: { kind: 'number', value: '0', span }, span, parens: true };
}

// A single list argument stands for selecting each value in that list.
// The internal item name cannot conflict with a source identifier.
function listTotal(fn: Token, values: Expr, close: Token): Expr {
  const item = { name: '$value', span: values.span };
  const source: Query = { kind: 'query', item, source: values, sort: [], span: values.span };
  const body: Expr = { kind: 'name', ...item };
  const op = fn.value as 'min' | 'max' | 'avg' | 'sum';
  return { kind: 'sum', ...(op === 'sum' ? {} : { fn: op }), source, body, span: join(fn, close) };
}

/** `max(a, b)` of values written out: the larger of them. */
function extreme(c: Cursor, fn: Token): Expr {
  let result = expression(c);
  let count = 1;
  while (c.take(',')) {
    const other = expression(c);
    const span = join(result.span, other.span);
    const condition: Expr = { kind: 'binary', op: fn.value === 'max' ? '>=' : '<=', extreme: fn.value as 'min' | 'max', opSpan: fn, left: result, right: other, span };
    result = { kind: 'cond', then: result, condition, otherwise: other, span };
    count++;
  }
  const close = c.expect(')');
  if (count === 1) return listTotal(fn, result, close);
  return { ...result, span: join(fn, close), parens: true };
}

/**
 * `sum(e.price in items)` names no item: the line to write. Without a `where`, `count(a.b in list)` and
 * its like may be asking whether `a.b` is there, which the checker tells apart by knowing `a`.
 */
function nameEachItem(c: Cursor, fn: Token): Expr | undefined {
  const start = c.mark();
  if (c.peek.kind !== 'word' || c.ahead(1).value !== '.') return undefined;
  const item = c.next();
  let last = item;
  while (c.is('.') && c.ahead(1).kind === 'word') {
    c.next();
    last = c.next();
  }
  const totals = ['sum', 'avg', 'min', 'max'].includes(fn.value);
  if (c.take('in') && (totals || fn.value === 'count' || fn.value === 'first' || fn.value === 'unique')) {
    const source = additive(c);
    const filter = c.take('where') ? expression(c) : undefined;
    // `unique(x.day in list)` can only be each item's `day`, once each.
    if (fn.value === 'unique' && c.is(')')) {
      const end = c.mark();
      c.reset(start);
      const name = c.declare('a name for each item', true);
      c.reset(start);
      const map = additive(c);
      c.reset(end);
      const close = c.next();
      const list: Query = { kind: 'query', item: name, source, ...(filter ? { where: filter } : {}), sort: [], map, span: join(name.span, map.span) };
      return { kind: 'func', fn: 'unique', args: [list], span: join(fn, close) };
    }
    if (totals || filter || (fn.value === 'unique' && c.is(':'))) {
      const where = filter ? ` where ${c.source(filter.span, filter.span)}` : '';
      const right = `${item.value} in ${c.source(source.span, source.span)}${where}: ${c.source(item, last)}`;
      const end = filter?.span ?? source.span;
      const mend = end.line === item.line && c.is(')') ? { fix: [{ line: item.line, column: item.column, length: c.peek.column - item.column, replacement: right }], safe: true } : undefined;
      c.fail(`Name each item before the list: \`${fn.value}(${right})\`.`, fn, undefined, mend);
    }
  }
  c.reset(start);
  return undefined;
}

function textComparison(name: string): name is 'startsWith' | 'endsWith' | 'contains' {
  return name === 'startsWith' || name === 'endsWith' || name === 'contains';
}

function call(c: Cursor): Expr {
  const fn = c.next();
  c.expect('(');
  const name = fn.value;
  if (textComparison(name)) {
    const written = `Write \`${name}(text, part)\`.`;
    if (c.is(')')) c.fail(written);
    const left = expression(c);
    c.expect(',', written);
    if (c.is(')')) c.fail(written);
    const right = expression(c);
    return { kind: 'binary', op: name, opSpan: fn, left, right, span: join(fn, c.expect(')', written)), parens: true };
  }
  const each = nameEachItem(c, fn);
  if (each) return each;
  if (name === 'sum' || name === 'avg' || name === 'min' || name === 'max') {
    const written = `\`${name}\` is written \`${name}(x in list: value)\`.`;
    const retained = c.peek.kind === 'word' && c.ahead(1).value === ':' && c.listItems?.get(c.peek.value);
    if (retained) {
      const list = c.next();
      c.next();
      const source: Query = { kind: 'query', item: { name: retained, span: list }, source: { kind: 'name', name: list.value, span: list }, sort: [], span: list };
      const body = expression(c);
      return { kind: 'sum', ...(name === 'sum' ? {} : { fn: name }), source, body, span: join(fn, c.expect(')')) };
    }
    if (!startsQuery(c)) {
      if (name === 'min' || name === 'max') return extreme(c, fn);
      const whole = expression(c);
      return listTotal(fn, whole, c.expect(')'));
    }
    const source = query(c);
    let body: Expr;
    if (c.is(')')) body = { kind: 'name', ...source.item };
    else {
      c.expect(':', written);
      body = expression(c);
    }
    const close = c.expect(')');
    return { kind: 'sum', ...(name === 'sum' ? {} : { fn: name }), source, body, span: join(fn, close) };
  }
  if (Object.hasOwn(OF_VALUES, name) && name !== 'flat') {
    const args = [(name === 'join' || name === 'random') && startsQuery(c) ? mappedOr(c, query(c)) : expression(c)];
    while (c.take(',')) args.push(expression(c));
    const close = c.expect(')');
    const wanted = OF_VALUES[name]!.split(',').length;
    // `round` and `integer` may also say how many decimals.
    // `plural` may also say the word for several.
    if (args.length !== wanted && !((name === 'round' || name === 'split' || name === 'integer') && args.length === 2) && !(name === 'plural' && args.length === 3)) {
      const takes = name === 'days' || name === 'hours' ? 'takes two dates' : 'is written';
      c.fail(`\`${name}\` ${takes}${takes === 'is written' ? '' : ':'} \`${name}(${OF_VALUES[name]})\`${name === 'round' ? ' or `round(x, decimals)`' : name === 'integer' ? ' or `integer(text, 3)`' : ''}.`, join(fn, close));
    }
    return { kind: 'func', fn: name as FunctionName, args, span: join(fn, close) };
  }
  const source = startsQuery(c) ? mappedOr(c, query(c)) : expression(c);
  if (source.kind !== 'query' && c.is('where')) c.fail(`Name each item: \`${name}(x in ${c.source(source.span, source.span)} where x....)\`.`);
  const close = c.expect(')');
  if (name === 'unique' || name === 'flat') return { kind: 'func', fn: name, args: [source], span: join(fn, close) };
  return { kind: name === 'first' ? 'first' : 'count', source, span: join(fn, close) };
}

export const startsQuery = (c: Cursor): boolean => c.peek.kind === 'word' && c.ahead(1).value === 'in';

/** `inObject` is set where `, name:` after a sort key starts the next field of an object. */
/** `x in (list where ...)`: the brackets change nothing, so the condition is this list's. */
function filteredSource(c: Cursor): { source: Expr; where: Expr; close: Span } | undefined {
  const start = c.mark();
  if (c.take('(')) {
    const source = additive(c);
    if (c.take('where')) {
      const where = expression(c);
      const close = c.take(')');
      if (close) return { source, where, close };
    }
    c.reset(start);
  }
  return undefined;
}

export function query(c: Cursor, inObject = false): Query {
  const written = 'A list is written `x in list`: a name for each item, then `in`, then the list.';
  if (c.is('in')) c.fail(written);
  const item = c.declare('a name for each item');
  if (!c.take('in')) {
    c.needsItem();
    c.fail(written);
  }
  const inside = filteredSource(c);
  const source = inside?.source ?? additive(c);
  const result: Query = { kind: 'query', item, source, sort: [], span: join(item.span, inside?.close ?? source.span) };
  if (inside) result.where = inside.where;
  const where = () => {
    const word = c.take('where');
    if (!word) return;
    const written = expression(c);
    result.where = result.where ? { kind: 'binary', op: 'and', opSpan: word, left: result.where, right: written, span: join(result.where.span, written.span) } : written;
    result.span = join(item.span, result.where.span);
    if (!inObject && c.is(',') && c.ahead(1).kind === 'word' && c.ahead(2).value !== ':') c.fail('Join conditions with `and`.');
  };
  where();
  // `order by` and `sort by` are `sort`.
  if (c.is('order') && c.ahead(1).value === 'by') c.next();
  if (c.take('sort') || c.take('by')) {
    if (c.is('by') && c.ahead(1).kind === 'word' && !['desc', 'asc', 'where'].includes(c.ahead(1).value)) c.next();
    do {
      const value = expression(c);
      const desc = c.take('desc');
      if (!desc) c.take('asc');
      if (['descending', 'ascending', 'DESC', 'ASC'].includes(c.peek.value)) {
        const word = c.peek;
        const up = /^asc/i.test(word.value);
        // Smallest first needs no word, so it goes with the space before it.
        const mend = desc ? undefined : { fix: [{ line: word.line, column: word.column - (up ? 1 : 0), length: word.length + (up ? 1 : 0), replacement: up ? '' : 'desc' }], safe: true };
        c.fail('Write `desc` after the value to sort largest first; smallest first needs no word.', word, undefined, mend);
      }
      result.sort.push({ value, desc: desc !== undefined });
      result.span = join(item.span, desc ?? value.span);
    } while (!(c.is(',') && (c.ahead(1).kind === 'end' || (inObject && c.ahead(1).kind === 'word' && c.ahead(2).value === ':'))) && c.take(','));
    if (!result.where) where();
    else if (c.is('where')) c.fail('This list already has a `where`: join conditions with `and`.');
  }
  if (c.take('limit')) {
    // `??` but not `as` or `if`, which are about the list.
    result.limit = fallback(c);
    result.span = join(item.span, result.limit.span);
    if (c.is('where') || c.is('sort')) c.fail('`limit` ends a list: write `where` and `sort` before it.');
  }
  return result;
}

/** A word as it shows without a label of its own, such as `onRoute` as "On route". */
const shownAs = (word: string) => {
  const spaced = word.replace(/([a-z0-9])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/** A quoted text after a choice word: how the word shows, everywhere in the project. */
function choiceLabel(c: Cursor, word: Name, token: Token = c.next()): void {
  const part = token.kind === 'string' && token.parts.length === 1 ? token.parts[0]! : undefined;
  if (!part || !('text' in part) || !part.text.trim()) {
    c.fail(`The label of a value is plain words in quotes, such as \`${word.name} "${word.name}"\`.`, token);
  }
  const before = c.diagnostics.labels.get(word.name);
  if (!before) c.diagnostics.labels.set(word.name, { text: part.text, span: token });
  else if (before.text !== part.text) {
    c.diagnostics.report('bad-choice', token, `\`${word.name}\` already shows as "${before.text}" (${before.span.file} line ${before.span.line}), and a word shows one way in the whole project. Write \`${word.name} "${before.text}"\` here too, or use another word.`);
  }
}

/** On a field line the final text can name the field itself. */
export function typeRef(c: Cursor, fieldName?: string): TypeRef {
  const first = c.peek;
  let result: TypeRef;
  if (c.take('[')) {
    const of = typeRef(c);
    const close = c.expect(']', 'A list type is written `[Type]`.');
    result = { kind: 'list', of, optional: false, span: join(first, close) };
  } else {
    const name = c.word('a type');
    const after = (value: string) => c.ahead(1).kind === 'punct' && c.ahead(1).value === value;
    if (c.is('|') || (c.peek.kind === 'string' && after('|'))) {
      const options = [name];
      const misplaced: { token: Token; word: Name }[] = [];
      const label = (word: Name) => {
        if (c.peek.kind !== 'string') return;
        if (!fieldName) return choiceLabel(c, word);
        // The last text on a field line is its label.
        if (after('|') || c.ahead(1).kind === 'string' || (after('?') && c.ahead(2).kind === 'string')) misplaced.push({ token: c.next(), word });
      };
      label(name);
      // `none` is read as the `?` it stands for, so that what uses the type is not reported too.
      while (c.take('|')) {
        options.push(c.is('none') ? c.word('a choice word') : c.declare('a choice word'));
        label(options.at(-1)!);
      }
      const last = options.at(-1)!;
      // After a gap in the labels, a matching field title belongs to the field.
      // With no gap the text could finish a fully labelled list. In that case
      // only accept repeats of labels already declared elsewhere.
      const gap = misplaced.length > 0 && misplaced.at(-1)!.word !== options.at(-2) && misplaced.at(-1)!.word !== last;
      const part = c.peek.kind === 'string' && c.peek.parts.length === 1 ? c.peek.parts[0] : undefined;
      const title = part && 'text' in part ? part.text : undefined;
      const repeated = misplaced.every(({ token, word }) => {
        const label = token.kind === 'string' && token.parts.length === 1 ? token.parts[0] : undefined;
        return label && 'text' in label && label.text === c.diagnostics.labels.get(word.name)?.text;
      });
      const ownTitle = fieldName && title === shownAs(fieldName) && title !== shownAs(last.name)
        && title !== c.diagnostics.labels.get(last.name)?.text && (gap || repeated);
      // With a default and all captions repeated exactly, no field label follows.
      // A new or partial set of captions still needs an explicit field label.
      const hidden = after('=') && title && title === c.diagnostics.labels.get(last.name)?.text &&
        misplaced.length === options.length - 1 && misplaced.at(-1)?.word !== last && repeated;
      if (hidden) choiceLabel(c, last);
      if (hidden || ownTitle || (misplaced.at(-1)?.word === last && c.peek.kind === 'string') || (c.is('?') && c.ahead(1).kind === 'string')) {
        for (const { token, word } of misplaced) choiceLabel(c, word, token);
      } else if (misplaced.length) {
        // Otherwise the last text may be the last value's or the field's: the line that keeps them all.
        const end = last.span.column - 1 - c.line.offset + last.span.length;
        const added = `"${c.diagnostics.labels.get(last.name)?.text ?? shownAs(last.name)}"${c.peek.kind === 'string' ? '' : ' "Label"'}`;
        const fixed = `${c.line.text.slice(0, end)} ${added}${c.line.text.slice(end)}`;
        c.diagnostics.report(
          'bad-field-rule',
          misplaced[0]!.token,
          `Write this line as \`${fixed}\`: with a label on the last value, the last text is plainly the field's. Or label the values where a \`type\` or an \`input\` declares them, as in \`input kind: check-up "Check-up" | visit\`.`,
          { fix: [{ line: last.span.line, column: c.line.offset + 1, length: c.line.text.length, replacement: fixed }], safe: false },
        );
      }
      const none = options.find((option) => option.name === 'none');
      if (none && c.diagnostics.once('none-choice')) {
        const rest = options.filter((option) => option !== none).map((option) => option.name);
        const instead = rest.length > 1 ? rest.join(' | ') : 'vegetarian | vegan';
        c.diagnostics.report('reserved-name', none.span, `\`none\` is not a choice word: it means no value. Make the type optional instead, as in \`${instead}?\`.`);
      }
      result = { kind: 'choice', options: options.filter((option) => option !== none), optional: none !== undefined, span: join(name.span, options.at(-1)!.span) };
    } else {
      result = { kind: 'named', name: name.name, optional: false, span: name.span };
    }
  }
  const mark = c.take('?');
  if (mark) result = { ...result, optional: true, span: join(result.span, mark) };
  return result;
}

function action(c: Cursor): Step[] {
  const steps = [step(c)];
  while (c.take('then')) steps.push(step(c));
  // A final public destination belongs to the new, signed-out navigator.
  // Only a name may cross that boundary, never values from the old session.
  const out = steps.at(-2);
  const target = steps.at(-1);
  if (out?.kind === 'signOut' && !out.screen && target?.kind === 'go' && !target.args.length) {
    out.screen = target.screen;
    steps.pop();
  }
  return steps;
}

function step(c: Cursor): Step {
  const token = c.peek;
  if (token.kind !== 'word') c.fail('Expected an action here.', token, ACTION_WORDS);
  c.next();
  if (HTTP_METHODS.includes(token.value)) {
    const path = c.peek;
    if (path.kind !== 'path') c.fail(`\`${token.value}\` needs a path that starts with \`/\`.`);
    c.next();
    const result: Step = { kind: 'request', method: token.value, path: parts(c, path.parts), span: join(token, path) };
    if (c.is('{')) result.body = entries(c, 'A body field', bodyField);
    if (c.take('as')) result.as = c.declare('a name for the reply');
    return result;
  }
  switch (token.value) {
    case 'go': {
      const screen = c.word('a screen name after `go`');
      const args: Expr[] = [];
      if (c.take('(')) {
        while (!c.is(')')) {
          args.push(expression(c));
          if (!c.take(',')) break;
        }
        c.expect(')', 'This `(` is never closed with `)`.');
      }
      return { kind: 'go', screen, args, span: join(token, screen.span) };
    }
    case 'back':
    case 'refresh':
    case 'signIn':
      return { kind: token.value, span: token };
    case 'signOut': {
      // Leave the button's styles and condition for the rest of the line.
      if (c.peek.kind !== 'word' || ['then', 'when', 'disabled', 'icon', ...STYLE_WORDS].includes(c.peek.value)) return { kind: 'signOut', span: token };
      const screen = c.word('a public screen name after `signOut`');
      return { kind: 'signOut', screen, span: join(token, screen.span) };
    }
    case 'set': {
      const target = c.word('a state name after `set`');
      c.expect('=', '`set` is written `set name = value`.');
      const value = letValue(c);
      return { kind: 'set', target, value, span: join(token, value.span) };
    }
    case 'open': {
      const url = expression(c);
      return { kind: 'open', url, span: join(token, url.span) };
    }
    case 'confirm':
    case 'toast': {
      if (token.value === 'confirm' && c.peek.kind !== 'string') c.fail('`confirm` needs a question: write `confirm "Continue?"`.');
      const message = token.value === 'toast' ? expression(c) : primary(c);
      if (token.value === 'confirm' && c.peek.kind === 'string') {
        const yes = primary(c);
        if (c.peek.kind !== 'string') {
          const [asked, said] = [message, yes].map((part) => c.source(part.span, part.span));
          c.fail(`\`confirm\` takes the question alone, or with both buttons: \`confirm ${asked} ${said} "Cancel"\`.`, yes.span);
        }
        const no = primary(c);
        return { kind: 'confirm', message, yes, no, span: join(token, no.span) };
      }
      return { kind: token.value, message, span: join(token, message.span) };
    }
    default:
      c.diagnostics.unknown('unknown-keyword', token, `\`${token.value}\` is not an action.`, token.value, ACTION_WORDS);
      throw new Abort();
  }
}

/** The value of a field of a request body, which may be an item with a field of its own: `{...item, ...}`. */
const bodyField = (c: Cursor): Expr => (c.is('{') && c.ahead(1).value === '...' ? objectValue(c) : listValue(c));

/** `{name: value, ...}`, where a value may also be a list `x in list ...` when `lists` is set. */
export function entries(c: Cursor, what: string, value: (c: Cursor) => Expr = expression): Entry[] {
  c.expect('{');
  const result: Entry[] = [];
  while (!c.is('}')) {
    const dots = c.take('...');
    if (dots) {
      result.push({ name: { name: '...', span: dots }, value: expression(c), spread: true });
      if (!c.take(',')) break;
      continue;
    }
    const name = c.word(what === 'A body field' ? 'a body field name' : 'a field name');
    c.expect(':', `${what} is written \`name: value\`.`);
    const given = value(c);
    if (c.is(':') && c.ahead(1).value === '{') unnamed(c, name, given);
    result.push({ name, value: given });
    if (!c.take(',')) break;
  }
  c.expect('}', what === 'A body field' ? 'This body is never closed with `}`.' : 'This `{` is never closed with `}`.');
  return result;
}

/** `{upcoming: upcoming: {…}}`: objects built from a list that names no item of it. */
function unnamed(c: Cursor, name: Name, list: Expr): never {
  const at = c.tokens.indexOf(c.peek);
  // The name the objects already read an item by.
  const named = (from: number) => c.tokens.slice(from).find((token, i, rest) => token.kind === 'word' && token.value !== 'user' && rest[i + 1]?.value === '.')?.value;
  const written = c.source(list.span, list.span);
  const found = [{ key: name.name, list: written, item: named(at) ?? written.charAt(0).toLowerCase(), span: list.span as Span }];
  // Any more of them on the line, so that they are all mended at once.
  for (let i = at + 1; i + 4 < c.tokens.length; i++) {
    const [key, first, source, second, brace] = c.tokens.slice(i, i + 5);
    if (key!.kind === 'word' && first!.value === ':' && source!.kind === 'word' && second!.value === ':' && brace!.value === '{') {
      found.push({ key: key!.value, list: source!.value, item: named(i + 4) ?? source!.value.charAt(0).toLowerCase(), span: source! });
    }
  }
  const say = (part: (entry: (typeof found)[number]) => string) => found.map((entry) => `\`${part(entry)}\``).join(' and ');
  c.diagnostics.report(
    'syntax',
    c.peek,
    `${say((e) => `${e.key}: ${e.list}: {…}`)} ${found.length > 1 ? 'build' : 'builds'} from a list without naming its item. Write ${say((e) => `${e.key}: ${e.item} in ${e.list}: {…}`)}.`,
    { fix: found.map((e) => ({ line: e.span.line, column: e.span.column, length: 0, replacement: `${e.item} in ` })), safe: true },
  );
  throw new Abort();
}

function styleItem(c: Cursor): Style {
  // `danger if a else (warning if b else muted)`.
  if (c.take('(')) {
    const inner = styleItem(c);
    c.expect(')', 'This `(` is never closed with `)`.');
    return inner;
  }
  const word = c.word('a style word');
  if (!STYLE_WORDS.includes(word.name)) {
    c.diagnostics.unknown('unknown-style', word.span, `\`${word.name}\` is not a style word.`, word.name, [...STYLE_WORDS, 'when']);
  }
  if (!c.take('if')) return { kind: 'word', word };
  const condition = disjunction(c);
  c.expect('else', 'A conditional style needs `else` and another style.');
  return { kind: 'cond', word, condition, otherwise: styleItem(c) };
}

const HANDLERS = ['onPress', 'onClick', 'onTap', 'onSubmit'];
const NO_HANDLERS = 'There is no `onPress`. Write the action at the end of the line, after `->`: `button "Save" -> POST /orders`.';

const MIDDLE_WHEN =
  '`when` goes at the end of the line and covers the whole action. For one step that depends on something, write two buttons, each with its own `when`.';

/** Style words, `when` and `-> action`, the last two in either order. */
function suffix(c: Cursor, view: View): void {
  const after = () => {
    if (view.action && c.is('then') && view.when) c.fail(MIDDLE_WHEN);
  };
  while (c.peek.kind === 'word' || c.is('->')) {
    if (HANDLERS.includes(c.peek.value)) {
      const handler = c.next();
      const mark = c.peek;
      if ((mark.value !== ':' && mark.value !== '=') || !ACTION_WORDS.includes(c.ahead(1).value)) c.fail(NO_HANDLERS, handler);
      c.next();
      c.diagnostics.report('foreign-syntax', { ...handler, length: mark.column + 1 - handler.column }, NO_HANDLERS, { replace: '->', safe: true });
      view.action = action(c);
    } else if (c.peek.value === 'disabled' && view.kind === 'button' && c.ahead(1).value !== 'if' && (c.ahead(1).value !== 'when' || (!view.action && !c.tokens.some((token) => token.kind === 'punct' && token.value === '->')))) {
      // Alone: a button that does nothing, such as "Full".
      const word = c.next();
      view.disabled = { kind: 'name', name: 'true', span: word };
      view.never = true;
      after();
    } else if (c.peek.value === 'disabled' && ['if', 'when'].includes(c.ahead(1).value)) {
      const word = c.next();
      if (view.kind !== 'button') c.fail('`disabled if` is only for a `button`: leave other views out with `when`.', word);
      const test = c.next();
      if (test.value === 'when') c.fail('Write `disabled if condition`.', word, undefined, { fix: [{ line: test.line, column: test.column, length: test.length, replacement: 'if' }], safe: true });
      view.disabled = disjunction(c);
      after();
    } else if (c.peek.value === 'clamp' && c.ahead(1).kind === 'number') {
      const word = c.next();
      const lines = c.next() as Token & { value: string };
      if (view.kind !== 'text') c.diagnostics.report('bad-style', word, '`clamp` shows a `text` in so many lines; it goes on `text` only.');
      else view.clamp = { span: join(word, lines), lines: Number(lines.value) };
      after();
    } else if (c.peek.value === 'icon' && c.ahead(1).kind === 'word') {
      const word = c.next();
      const name = c.word('an icon name');
      if (!ICONED.includes(view.kind)) c.diagnostics.report('bad-style', word, `\`icon\` goes on \`button\`, \`badge\`, \`stat\`, \`section\` and the names in \`tabs\`. Put \`icon ${name.name}\` on a line of its own.`);
      else if (view.icon) c.diagnostics.report('duplicate-name', word, 'This line already has an icon.');
      else view.icon = name;
      after();
    } else if (!view.action && !view.icon && ICONED.includes(view.kind) && c.peek.kind === 'word' &&
        !STYLE_WORDS.includes(c.peek.value) && (ICON_NAMES as readonly string[]).includes(c.peek.value)) {
      view.icon = c.word('an icon name');
      after();
    } else if (view.kind === 'form' && c.is('first')) {
      if (view.firstOnly) c.fail('Write `first` once, as in `form "Save" first -> POST /save`.');
      c.next();
      view.firstOnly = true;
      after();
    } else if (!view.action && c.take('->')) view.action = action(c);
    // After what a row does, `when` is that action's: every row is still there.
    else if (view.kind === 'list' && view.action && !view.tap && c.take('when')) {
      view.tap = expression(c);
      after();
    } else if (!view.when && c.take('when')) {
      view.when = expression(c);
      after();
    } else if (view.action && view.when && view.kind !== 'list' && c.is('when')) {
      // Said before the action and after it, the view is there where both hold.
      const word = c.next();
      const second = expression(c);
      view.when = { kind: 'binary', op: 'and', opSpan: word, left: view.when, right: second, span: second.span };
      after();
    } else if (view.action && !STYLE_WORDS.includes(c.peek.value)) break;
    else view.styles.push(styleItem(c));
  }
  c.end();
}

export function stringValue(c: Cursor, what: string, mode?: 'full' | 'paired'): Expr {
  if (what === 'a button label' || what === 'what the link says') bareWords(c, (next) => next.kind === 'end' || next.value === '->', () => false, what);
  // A name, a field or a function, such as `section s.name`, says what `"{s.name}"` does.
  if (c.is('(') || (c.peek.kind === 'word' && !RESERVED.has(c.peek.value) && c.peek.value !== 'from')) {
    const value = mode === 'full' ? expression(c) : postfix(c, mode === 'paired');
    if (value.kind === 'name') value.label = true;
    return { kind: 'string', parts: [value], span: value.span };
  }
  if (c.peek.kind !== 'string') {
    c.fail(`Expected ${what} in quotes here.`);
  }
  return mode === 'full' ? expression(c) : primary(c);
}

/** Words that do something in a line, so are not taken for part of a text written without quotes. */
const NOT_TEXT = new Set([...RULE_WORDS, ...RESERVED, ...STYLE_WORDS, ...HANDLERS, 'primary', 'secondary', 'large', 'center', 'icon', 'disabled', 'clamp', 'else']);

/**
 * `button Add item -> x`, `field name: Text First name`: two words or more, the first with a capital, where
 * only text can stand. One word alone may be a name, which the checker tells.
 */
function bareWords(c: Cursor, after: (next: Token) => boolean, stops: (next: Token) => boolean, what: string): void {
  if (c.peek.kind !== 'word' || !/^[A-Z][a-z]*$/.test(c.peek.value)) return;
  let count = 1;
  // A style word with a slip in it is not text either.
  const worded = (value: string) => /^[A-Za-z]+$/.test(value) && !NOT_TEXT.has(value) && !closest(value, STYLE_WORDS).near;
  while (c.ahead(count).kind === 'word' && worded(c.ahead(count).value)) count++;
  if ((count < 2 && what !== 'a label') || !(after(c.ahead(count)) || stops(c.ahead(count)))) return;
  const [first, last] = [c.peek, c.ahead(count - 1)];
  const text = `"${c.source(first, last)}"`;
  c.fail(`Expected ${what} in quotes here. Write \`${text}\`.`, first, undefined, { fix: [{ line: first.line, column: first.column, length: last.column + last.length - first.column, replacement: text }], safe: true });
}

/** `bars "Open" a, "Late" b`: the bars of a list written out. */
function namedBars(c: Cursor): { source: Query; label: Expr; value: Expr } {
  const written = '`bars` is written `bars x in list: label, value`, or names each bar: `bars "Open" a, "Late" b`.';
  const items: Expr[] = [];
  do {
    if (c.done) c.fail(written);
    const label = expression(c);
    if (c.done || c.is(',') || c.is('when')) c.fail(written, label.span);
    const value = expression(c);
    const span = join(label.span, value.span);
    const entry = (name: string, given: Expr) => ({ name: { name, span: given.span }, value: given });
    items.push({ kind: 'object', entries: [entry('label', label), entry('value', value)], span });
  } while (c.take(','));
  const span = join(items[0]!.span, items.at(-1)!.span);
  // `$` is in no Lakon name, so this one is never taken.
  const item = { name: 'bar$', span: items[0]!.span };
  const source: Query = { kind: 'query', item, source: { kind: 'list', items, span }, sort: [], span };
  const read = (name: string, at: Span): Expr => ({ kind: 'member', object: { kind: 'name', name: item.name, span: at }, member: { name, span: at }, span: at });
  const first = items[0] as Expr & { kind: 'object' };
  return { source, label: read('label', first.entries[0]!.value.span), value: read('value', first.entries[1]!.value.span) };
}

/**
 * `list account.loans`: the list, with no name for its items. Said once, with the name the lines under it
 * use, which also keeps each of them from being an error of its own.
 */
function unnamedItems(line: Line, c: Cursor): Query | undefined {
  if (c.peek.kind !== 'word' || c.ahead(1).value !== '.') return undefined;
  let dots = 1;
  while (c.ahead(dots).value === '.' && c.ahead(dots + 1).kind === 'word') dots += 2;
  const after = c.ahead(dots);
  if (after.kind !== 'end' && after.value !== 'when') return undefined;
  const first = c.peek;
  const source = expression(c);
  const texts = (at: Line): string[] => at.children.flatMap((child) => [child.text, ...texts(child)]);
  const used = texts(line).join(' ').match(/(?<![\w.])(?!user\.)[a-z]\w*(?=\.[a-zA-Z])/g)?.find((word) => word !== first.value) ?? 'x';
  const chain = line.text.slice(first.column - 1 - line.offset, source.span.column - 1 + source.span.length - line.offset);
  c.diagnostics.report('syntax', source.span, `A list is written \`x in list\`, with a name for each item: \`list ${used} in ${chain}\`.`, {
    fix: [{ line: first.line, column: first.column, length: 0, replacement: `${used} in ` }],
    safe: true,
  });
  return { kind: 'query', item: { name: used, span: first }, source, sort: [], span: source.span };
}

function view(line: Line, c: Cursor, keyword: Name): View {
  const base = { span: keyword.span, styles: [], children: [] as View[] };
  let result: View;
  switch (keyword.name) {
    case 'text':
    case 'badge':
      result = { ...base, kind: keyword.name, value: expression(c) };
      break;
    case 'stat':
      result = { ...base, kind: 'stat', label: stringValue(c, 'a label', 'paired'), value: expression(c) };
      break;
    case 'image': {
      const value = expression(c);
      result = { ...base, kind: 'image', value, label: stringValue(c, 'what the picture shows') };
      break;
    }
    case 'bars': {
      if (!startsQuery(c)) {
        result = { ...base, kind: 'bars', ...namedBars(c) };
        break;
      }
      const source = query(c);
      c.expect(':', '`bars` is written `bars x in list: label, value`.');
      const label = expression(c);
      c.expect(',', '`bars` needs a label and a value separated by `,`.');
      result = { ...base, kind: 'bars', source, label, value: expression(c) };
      break;
    }
    case 'progress': {
      const written = '`progress` is written `progress value, goal`, two numbers: `progress raised, goal`.';
      const value = expression(c);
      c.expect(',', written);
      result = { ...base, kind: 'progress', value, goal: expression(c) };
      break;
    }
    case 'icon':
      result = { ...base, kind: 'icon', name: c.word('an icon name after `icon`') };
      break;
    case 'button':
      if (c.is('icon')) c.fail('A button needs a label, which says what it does: `button "Delete" icon trash -> ...`.');
      result = { ...base, kind: 'button', label: stringValue(c, 'a button label') };
      if (c.is('if')) c.fail('A button has one label. Write two buttons, each with its own `when`.');
      break;
    case 'search':
    case 'select':
    case 'toggle':
    case 'date': {
      const state = c.word(`the state that \`${keyword.name}\` changes`);
      result = { ...base, kind: keyword.name, state, label: stringValue(c, 'a label') };
      if (keyword.name === 'select' && c.take('from')) result.from = listOr(c);
      while (keyword.name === 'date' && result.kind === 'date' && (c.is('typed') || c.is('min') || c.is('max'))) {
        const word = c.word('`typed`, `min` or `max`');
        if (word.name === 'typed') {
          result.typed = word;
          if (c.peek.kind === 'string') result.format = typedFormat(c);
        } else result[word.name as 'min' | 'max'] = expression(c);
      }
      break;
    }
    case 'tick': {
      const written = '`tick` is written `tick picked p.id "Label"`, in a `list`, where `state picked: [Id] = []`.';
      const state = c.word('the list state that `tick` changes');
      if (c.done || (c.peek.kind === 'string' && c.ahead(1).kind !== 'string')) c.fail(written);
      const value = expression(c);
      result = { ...base, kind: 'tick', state, value, label: stringValue(c, 'a label') };
      break;
    }
    case 'pick': {
      const state = c.word('the state that `pick` changes');
      const label = stringValue(c, 'a label');
      if (!c.take('from')) c.fail('`pick` is written `pick name "Label" from c in list: c.name`.');
      result = { ...base, kind: 'pick', state, label, from: items(c) };
      break;
    }
    case 'row':
    case 'column':
    case 'card':
      result = { ...base, kind: keyword.name };
      break;
    case 'grid': {
      const columns = c.peek;
      if (columns.kind !== 'number' || !/^[1-9]\d*$/.test(columns.value)) c.fail('`grid` needs a number of columns, such as `grid 2`.');
      c.next();
      result = { ...base, kind: 'grid', columns: Number(columns.value) };
      break;
    }
    case 'section':
      result = { ...base, kind: 'section', title: stringValue(c, 'a section title', 'full') };
      if (c.peek.kind === 'string') result.line = primary(c);
      break;
    case 'aside':
      result = { ...base, kind: 'aside', title: stringValue(c, 'what the side block is called') };
      break;
    case 'hero':
      result = { ...base, kind: 'hero', title: stringValue(c, 'a title', 'paired') };
      if (c.peek.kind === 'string' || c.is('(')) result.line = stringValue(c, 'a subtitle');
      break;
    case 'markdown':
    case 'contents':
    case 'code':
      result = { ...base, kind: keyword.name, value: expression(c) };
      break;
    case 'quote':
      result = { ...base, kind: 'quote', value: expression(c) };
      if (c.peek.kind === 'string') result.who = primary(c);
      break;
    case 'link':
      result = { ...base, kind: 'link', label: stringValue(c, 'what the link says') };
      break;
    case 'list':
      result = { ...base, kind: 'list', source: unnamedItems(line, c) ?? mappedOr(c, query(c)) };
      break;
    case 'use': {
      const component = c.word('a component name');
      const props: { name: Name; value: Expr }[] = [];
      if (c.take('(')) {
        while (!c.is(')')) {
          const name = c.word('a prop name');
          c.expect(':', 'A prop is written `name: value`.');
          props.push({ name, value: listValue(c) });
          if (!c.take(',')) break;
        }
        c.expect(')', 'This `(` is never closed with `)`.');
      }
      result = { ...base, kind: 'use', component, props };
      break;
    }
    default: {
      const form: View = { ...base, kind: 'form', label: stringValue(c, 'a button label'), fields: [] };
      suffix(c, form);
      if (!form.action) c.fail('A form is written `form "Label" -> action`.');
      return form;
    }
  }
  suffix(c, result);
  return result;
}

function field(line: Line, diagnostics: Diagnostics): Field | undefined {
  const c: Cursor = new Cursor(tokenize(line, diagnostics), diagnostics, line);
  let result: Field | undefined;
  try {
    const keyword = c.word('`field`');
    if (keyword.name !== 'field') {
      diagnostics.unknown('unknown-keyword', keyword.span, 'A form holds only `field` lines.', keyword.name, ['field']);
      if (c.peek.kind !== 'word') return undefined;
    }
    // `field "Name" name: Text`: the label follows the type.
    const early = c.peek.kind === 'string' && c.ahead(1).kind === 'word' && c.ahead(2).value === ':' ? c.peek : undefined;
    const said = early ? primary(c) : undefined;
    const name = c.declare('a field name', true);
    result = { name, label: { kind: 'string', parts: [], span: name.span }, within: [] };
    c.expect(':', 'A field is written `field name: Type "Label"`.');
    result.type = typeRef(c, name.name);
    if (early) {
      const before = c.tokens[c.mark() - 1]!;
      const written = c.source(early, early);
      c.diagnostics.report('syntax', early, `The label of a field follows its type: \`field ${name.name}: ${c.source(c.tokens[4]!, before)} ${written}\`.`, {
        fix: [{ line: early.line, column: early.column, length: name.span.column - early.column, replacement: '' }, { line: before.line, column: before.column + before.length, length: 0, replacement: ` ${written}` }],
        safe: true,
      });
    }
    // With no label, a whole number can still put its rule before the default.
    if (!said && c.is('whole') && c.ahead(1).value === '=') result.whole = c.word('whole');
    const label = c.peek;
    // As in a `type`, rules may follow the type at once; the label then stands among them.
    let unlabelled = label.kind === 'word' && RULE_WORDS.includes(label.value) && c.tokens.some((token) => token.kind === 'string');
    // A field with a starting value and no label is not shown: it sends its value, such as an item's id.
    if (said) result.label = said;
    else if (label.value === '=') result.unseen = true;
    else if (!unlabelled) {
      bareWords(c, (next) => next.kind === 'end', (next) => next.value === '=' || RULE_WORDS.includes(next.value), 'a label');
      if (label.kind !== 'string') c.fail('A field needs a label in quotes after its type.');
      result.label = primary(c);
    }
    /** What an `else` that comes next would speak of. */
    let last: Said | 'other' = unlabelled || result.unseen ? 'other' : 'label';
    const bounded = result.type.kind === 'named' && BOUNDED.has(result.type.name);
    const start = () => {
      result!.fallback = expression(c);
      if (bounded) swallowed(c, '=', result!.fallback);
      last = 'other';
    };
    if (c.take('=')) start();
    while (!c.done) {
      if (c.comma()) continue;
      if (unlabelled && c.peek.kind === 'string') {
        result.label = primary(c);
        unlabelled = false;
        last = 'label';
        continue;
      }
      if (c.is('else')) {
        message(c, result, last, c.next());
        continue;
      }
      if (c.take('=')) {
        if (result.fallback) c.fail('This field already has a starting value.');
        start();
        continue;
      }
      if (c.take('from')) {
        if (result.unseen) c.fail('A field that is not shown picks nothing: give it a label.');
        result.from = items(c);
        last = 'other';
        continue;
      }
      // `= 1 "Count"`: the label was meant, and it goes before the starting value.
      if (c.peek.kind === 'string' && result.unseen) {
        const late = c.peek;
        const start = c.tokens.find((token) => token.value === '=')!;
        const before = c.tokens[c.mark() - 1]!;
        const written = c.source(late, late);
        const end = before.column + before.length;
        c.fail(`A field's label comes before its starting value: write \`${written}\` before \`=\`.`, late, undefined, {
          fix: [{ line: start.line, column: start.column, length: 0, replacement: `${written} ` }, { line: late.line, column: end, length: late.column + late.length - end, replacement: '' }],
          safe: true,
        });
      }
      const rule = c.word('a field rule');
      // Password ordering does not start a new validation rule.
      if (rule.name !== 'first' && rule.name !== 'last') {
        last = rule.name === 'required' || rule.name === 'min' || rule.name === 'max' || rule.name === 'whole' || rule.name === 'typed' ? rule.name : 'other';
      }
      // In `max 30 = 0` the `=` starts the default.
      c.equalsEnds = true;
      if (rule.name === 'required') result.required = rule;
      else if (rule.name === 'clear') {
        if (result.clearOnFailure || result.type.kind !== 'named' || result.type.name !== 'Text') {
          c.fail('Use `clear` once on registration text, as in `field code: Text? "Invitation" clear`.', rule.span);
        }
        result.clearOnFailure = rule;
      } else if (rule.name === 'exact') {
        if (result.exact || result.type.kind !== 'named' || result.type.name !== 'Text') {
          c.fail('Use `exact` once on a Text field, as in `field code: Text "Code" exact`.', rule.span);
        }
        result.exact = rule;
      } else if (rule.name === 'last' || (rule.name === 'first' && result.passwordLast)) {
        if (result.passwordLast || result.passwordFirst || result.type.kind !== 'named' || result.type.name !== 'Password') {
          c.fail('Choose one position on a Password field, as in `field password: Password "Password" min 10 last`.', rule.span);
        }
        result.passwordLast = rule;
      } else if (rule.name === 'first') {
        if (result.passwordFirst || result.type.kind !== 'named' || result.type.name !== 'Password') {
          c.fail('Use `first` once on a Password field: write `field password: Password "Password" min 10 first`.', rule.span);
        }
        result.passwordFirst = rule;
      } else if (rule.name === 'ascii' || rule.name === 'alnum') {
        passwordChars(c, rule, result);
        last = 'passwordChars';
      } else if (rule.name === 'noSpaces') {
        if (result.noSpaces || result.type.kind !== 'named' || result.type.name !== 'Password') {
          c.fail('Write `noSpaces` once on a Password field, as in `field password: Password "Password" noSpaces`.', rule.span);
        }
        result.noSpaces = rule;
        last = 'noSpaces';
      } else if (rule.name === 'confirm') {
        if (result.confirm || result.type.kind !== 'named' || result.type.name !== 'Password') c.fail('Use `confirm "Repeat password"` once on a Password field.', rule.span);
        result.confirm = plainText(c, 'a confirmation label');
        if (!result.confirm.trim()) c.fail('Write `confirm "Repeat password"` with a visible label.', rule.span);
        last = 'confirm';
      } else if (rule.name === 'min' || rule.name === 'max') {
        result[rule.name] = { name: rule, value: expression(c) };
        swallowed(c, rule.name, result[rule.name]!.value);
      } else if (rule.name === 'whole') result.whole = rule;
      else if (rule.name === 'typed') {
        result.typed = rule;
        const token = c.peek;
        // Before the label, only what looks like a way to type is taken for one.
        if (token.kind === 'string' && (!unlabelled || FORMAT_LIKE.test(token.value.slice(1, -1)))) result.format = typedFormat(c);
      }
      else if (rule.name === 'lines') {
        const count = c.peek;
        if (count.kind !== 'number') c.fail('`lines` needs a number.');
        c.next();
        result.lines = { name: rule, value: Number(count.value) };
      } else if (rule.name === 'when') {
        result.when = expression(c);
        if (c.is('else')) c.fail('`when` goes last, and `else` is for the label or a rule: write the message there, as in `"Label" else "Say what it is." when ...`.');
        c.end();
      } else {
        diagnostics.unknown('unknown-keyword', rule.span, `\`${rule.name}\` is not a field rule.`, rule.name, RULE_WORDS);
        break;
      }
      c.equalsEnds = false;
    }
    if (unlabelled) c.fail('A field needs a label in quotes after its type.');
    if (line.children.length) reportChildren(line, diagnostics, 'A field');
  } catch (error) {
    if (!(error instanceof Abort)) throw error;
    if (result) result.type = undefined;
  }
  return result;
}

/** Text in quotes with nothing inserted into it. */
/** True allows visible ASCII. A string lists punctuation allowed alongside letters and digits. */
export function passwordChars(c: Cursor, rule: Name, target: Pick<Field, 'type' | 'passwordChars'>): void {
  if (target.passwordChars || target.type?.kind !== 'named' || target.type.name !== 'Password') {
    c.fail('Choose one Password rule, as in `Password ascii` or `Password alnum "!?"`.', rule.span);
  }
  const value = rule.name === 'ascii' ? true : c.peek.kind === 'string' ? plainText(c, 'extra punctuation') : '';
  if (value !== true && /[^!-~]|[a-zA-Z0-9]/.test(value)) {
    c.fail('Use only ASCII punctuation after `alnum`, as in `alnum "!?"`.', rule.span);
  }
  target.passwordChars = { rule, value: value === true ? true : [...new Set(value)].sort().join('') };
}

function plainText(c: Cursor, what: string): string {
  const token = c.peek;
  if (token.kind !== 'string') c.fail(`Expected ${what} in quotes here.`);
  c.next();
  const inserted = token.parts.find((part) => !('text' in part));
  if (inserted) c.fail('This is plain text: take the `{...}` out. For a message worked out from values, write `require cond else "..."` under the api.', token);
  return token.parts.map((part) => ('text' in part ? part.text : '')).join('');
}

type Said = keyof NonNullable<Field['messages']>;

/** `else "…"` after the label or after a rule. */
export function message(c: Cursor, field: Pick<Field, 'messages'>, last: Said | 'other', word: Token): void {
  const example = '`else "Say what it is."`';
  if (c.peek.kind !== 'string') c.fail(`\`else\` here is followed by the message in quotes: ${example}.`, word);
  const written = plainText(c, 'a message');
  const quoted = c.source(c.tokens[c.mark() - 1]!, c.tokens[c.mark() - 1]!);
  if (last === 'other') {
    c.fail(`A message goes right after the label, for anything wrong there, or after \`required\`, \`min\`, \`max\`, \`whole\` or \`typed\`, for that one. Move \`else ${quoted}\` to follow the label.`, word);
  }
  if (!written.trim()) c.fail(`An empty message says nothing: write one, as in ${example}, or take \`else\` out.`, word);
  if (field.messages?.[last]) c.fail(`This ${last === 'label' ? 'label' : `\`${last}\``} already has a message: keep one \`else\`.`, word);
  field.messages = { ...field.messages, [last]: written };
}

/**
 * `min 1 if c else "m"` reads as a choice between `1` and the text, never as a message: a bound, or the
 * start of a number or a date, is not text. So it is refused with the line that says both.
 */
function swallowed(c: Cursor, what: string, value: Expr): void {
  let last = value;
  while (last.kind === 'cond') last = last.otherwise;
  if (value.kind !== 'cond' || last.kind !== 'string') return;
  const source = (part: Expr) => c.source(part.span, part.span);
  let before = value;
  while (before.otherwise.kind === 'cond') before = before.otherwise;
  const bounds = `${source(value.then)} if ${source(value.condition)} else other`;
  const fix = what === '=' ? `This value needs one for when \`${source(before.condition)}\` is false: \`= ${bounds}\`. A message goes after the label: \`"Label" else ${source(last)}\`.`
    : `Say the bound for when \`${source(before.condition)}\` is false, then the message: \`${what} ${bounds} else ${source(last)}\`, with a value in place of \`other\`.`;
  c.fail(`Here \`else\` belongs to \`if\`, so ${source(last)} is read as the other value, not as a message. ${fix}`, value.span);
}

const BOUNDED = new Set(['Number', 'Money', 'Date', 'DateTime']);

/** A plain typed date already uses ISO order. */
function typedFormat(c: Cursor): string | undefined {
  const format = plainText(c, 'a format');
  return format === 'YYYY-MM-DD' ? undefined : format;
}

/** What can be a way to type a value, so that it is told from a label. */
const FORMAT_LIKE = /^[DMYHhms]+([:/. -][DMYHhms]+)+$/i;

const ROWS = 'Rows are written `rows products "Product" min 1 max 10`, with a `field` line indented under it for each value of a row.';

function rowsField(line: Line, c: Cursor, diagnostics: Diagnostics): Field {
  const name = c.declare('a name for the rows', true);
  const result: Field = { name, label: { kind: 'string', parts: [], span: name.span }, within: [], rows: [] };
  // Read on after it, so that the rows are still there for what names them.
  const early = c.is('required') ? c.next() : undefined;
  if (early) {
    const end = line.offset + line.text.replace(/\s+#[^"]*$/, '').trimEnd().length + 1;
    const moved = [{ line: early.line, column: early.column, length: c.peek.column - early.column, replacement: '' }, { line: early.line, column: end, length: 0, replacement: ' required' }];
    // Only rows `from` a list can be asked for so: without one, moving the word would not do.
    const listed = c.tokens.some((token) => token.value === 'from');
    diagnostics.report('syntax', early, `\`required\` goes at the end: \`rows ${name.name} from x in list: "{x.name}" required\`.`, listed ? { fix: moved, safe: true } : {});
  }
  if (c.take('from')) result.from = items(c, true);
  else {
    if (c.peek.kind !== 'string') c.fail(ROWS);
    result.label = primary(c);
    if (c.take('from')) result.from = items(c, true);
  }
  while (!c.done) {
    if (c.comma()) continue;
    if (c.is('else')) {
      diagnostics.report('bad-field-rule', c.peek, '`rows` say how many are wrong by themselves. Take `else "..."` off, and put it on the `field` lines under it.');
      c.next();
      if (c.peek.kind === 'string') c.next();
      continue;
    }
    const rule = c.word('`min` or `max`');
    if (rule.name === 'add' || rule.name === 'remove') {
      const written = plainText(c, `what its \`${rule.name}\` button says`);
      if (result.from) diagnostics.report('bad-field-rule', rule.span, `With \`from\` there is one row for each item, with nothing to add or remove: take \`${rule.name} "..."\` out.`);
      else if (!written.trim()) diagnostics.report('bad-field-rule', rule.span, `A button says what it does: \`${rule.name} "${rule.name === 'add' ? 'Add another' : '✕'}"\`.`);
      else result[rule.name] = written;
      continue;
    }
    if (result.from && (rule.name === 'min' || rule.name === 'max')) {
      diagnostics.report('bad-field-rule', rule.span, 'With `from` there is one row for each item, with nothing to add or remove: no `min` or `max`.');
      expression(c);
      continue;
    }
    if (rule.name === 'required') {
      if (result.from) result.required = rule;
      else diagnostics.report('bad-field-rule', rule.span, '`required` after `rows` goes with `from`, where each row stands for an item. Here `min 1` keeps a row, and `required` goes on the `field` lines that must be filled: take it off `rows`.');
      continue;
    }
    if (rule.name === 'typed') {
      diagnostics.report('bad-field-rule', rule.span, '`typed` goes on a `field` line under `rows`, after its label: `field day: Date "Day" typed`.');
      continue;
    }
    if (rule.name !== 'min' && rule.name !== 'max') c.fail(rule.name === 'when' ? '`rows` are always there: put `when` on a view around the whole form.' : ROWS, rule.span);
    result[rule.name as 'min' | 'max'] = { name: rule, value: expression(c) };
  }
  for (const child of line.children) {
    if (!/^field\b/.test(child.text)) {
      diagnostics.report('syntax', { file: child.file, line: child.number, column: child.offset + 1, length: child.text.length }, 'Under `rows` go only `field` lines, one for each value of a row.');
      continue;
    }
    const parsed = field(child, diagnostics);
    if (parsed) result.rows!.push(parsed);
  }
  if (!line.children.length) c.fail(ROWS, name.span);
  return result;
}

export function reportChildren(line: Line, diagnostics: Diagnostics, what: string): void {
  const child = line.children[0]!;
  diagnostics.report(
    'unexpected-indent',
    { file: child.file, line: child.number, column: child.offset + 1, length: child.text.length },
    `${what} cannot have lines indented under it.`,
  );
}

const NOT_JSX = 'Lakon is not JSX. A view is one line with no tags, such as `text "Hi"` or `button "Save" -> back`.';
const NO_IMPORTS = 'There are no imports: the files of a project see each other. Your own component is `use Name(prop: value)`.';
const NO_STATEMENTS = 'There are no `if` statements. Put `when condition` at the end of each view that depends on it.';

/**
 * Lines from other languages. Returns true when `line` is one; `once` keeps a block of them, such
 * as `if` and its `else`, to a single error.
 */
function foreignLine(line: Line, diagnostics: Diagnostics): boolean {
  const word = /^\w*/.exec(line.text)![0];
  const at = { file: line.file, line: line.number, column: line.offset + 1, length: word.length || 1 };
  if (line.text.startsWith('<')) {
    if (diagnostics.once(`jsx:${line.file}`)) diagnostics.report('foreign-syntax', at, NOT_JSX);
    return true;
  }
  if (word === 'import') {
    diagnostics.report('foreign-syntax', at, NO_IMPORTS, { fix: [{ ...at, length: line.text.length, replacement: '' }], safe: true });
    return true;
  }
  const chain = `if:${line.file}:${line.offset}`;
  if (word === 'if' || word === 'else' || word === 'elif') {
    if (word === 'if' || !diagnostics.asked(chain)) diagnostics.report('foreign-syntax', at, NO_STATEMENTS);
    diagnostics.once(chain);
    return true;
  }
  if (word === 'for') {
    diagnostics.report('foreign-syntax', at, 'There are no loops. Show each item with `list x in items` and put its views indented under it.');
    return true;
  }
  return false;
}

const CONTAINERS = new Set(['row', 'column', 'card', 'grid', 'section', 'hero', 'aside', 'list', 'form']);

/** What a view line is inside. */
interface Context {
  list?: boolean;
  /** How many lists it is in. */
  lists?: number;
  form?: boolean;
  /** A list inside a form, where there can be no fields. */
  repeated?: boolean;
}

interface Empty {
  value: Expr;
  when?: Expr;
  span: Span;
}

type Listing = View & { kind: 'list' | 'bars' };
const isListing = (view: View): view is Listing => view.kind === 'list' || view.kind === 'bars';
const listings = (views: View[]): Listing[] => views.flatMap((view) => (isListing(view) ? [view] : listings(view.children)));

/**
 * Gives an `empty` line to the `list` it belongs to: the one it is in, the one right before it, or the
 * only one of the section it ends. Otherwise it says where to put it.
 */
function attachEmpty(empty: Empty, siblings: View[], parent: View | undefined, last: boolean, diagnostics: Diagnostics): void {
  if (parent?.kind === 'broken') return;
  const before = siblings.at(-1);
  let target: Listing | undefined;
  // Inside a list, the indent says it is that list's, also right after a list within it.
  if (parent && isListing(parent)) target = parent;
  else if (before && isListing(before)) target = before;
  else if (parent?.kind === 'section' && last) {
    const inside = listings(parent.children);
    if (inside.length === 1) target = inside[0];
  }
  if (!target) {
    if (before?.kind !== 'broken') diagnostics.report('syntax', empty.span, '`empty` belongs to a `list`: put this line right after the `list` and the lines under it, at the indent of the `list`.');
  } else if (target.empty) diagnostics.report('duplicate-name', empty.span, 'This list already has an `empty` message.');
  else {
    target.empty = empty.value;
    if (empty.when) target.emptyWhen = empty.when;
  }
}

/** Parses a view line and its children; a line that fails still has its children checked. */
function viewLine(line: Line, diagnostics: Diagnostics, within: Context = {}): { view?: View; empty?: Empty } {
  if (foreignLine(line, diagnostics)) {
    const views = line.text.startsWith('<') ? [] : line.children.flatMap((child) => viewLine(child, diagnostics, within).view ?? []);
    const span = { file: line.file, line: line.number, column: line.offset + 1, length: line.text.length };
    return { view: { kind: 'broken', names: [], span, styles: [], children: views } };
  }
  const c: Cursor = new Cursor(tokenize(line, diagnostics), diagnostics, line);
  let result: View | undefined;
  let keyword: Name | undefined;
  try {
    keyword = c.word('a view');
    if (keyword.name === 'empty') {
      const value = stringValue(c, 'a message');
      const when = c.take('when') ? expression(c) : undefined;
      c.end();
      return { empty: { value, when, span: keyword.span } };
    }
    if (HANDLERS.includes(keyword.name)) c.fail(NO_HANDLERS, keyword.span);
    if (keyword.name === 'field') {
      if (!within.form) c.fail('A `field` belongs inside a `form`.', keyword.span);
      if (within.repeated) c.fail('A `list` inside a form cannot hold fields: it would repeat them.', keyword.span);
      const parsed = field(line, diagnostics);
      return parsed ? { view: { kind: 'field', field: parsed, span: keyword.span, styles: [], children: [] } } : {};
    }
    if (keyword.name === 'rows') {
      if (!within.form) c.fail('`rows` belongs inside a `form`.', keyword.span);
      if (within.repeated) c.fail('A `list` inside a form cannot hold fields: it would repeat them.', keyword.span);
      const parsed = rowsField(line, c, diagnostics);
      return { view: { kind: 'field', field: parsed, span: keyword.span, styles: [], children: [] } };
    }
    if (keyword.name === 'form' && within.form) c.fail('A form cannot be inside another form.', keyword.span);
    if (!VIEW_WORDS.includes(keyword.name)) {
      if (['title', 'data', 'state', 'let', 'about'].includes(keyword.name)) {
        c.fail(`\`${keyword.name}\` goes directly under \`screen\` or \`page\`, not inside a view.`, keyword.span);
      }
      const words = within.form ? [...VIEW_WORDS, 'field'] : VIEW_WORDS;
      diagnostics.unknown('unknown-view', keyword.span, `\`${keyword.name}\` is not a view.`, keyword.name, words);
      throw new Abort();
    }
    if (keyword.name === 'tick' && !within.lists) {
      c.fail('Write `tick picked p.id "Pick"` inside a `list`, once for each item.', keyword.span);
    }
    result = view(line, c, keyword);
  } catch (error) {
    if (!(error instanceof Abort)) throw error;
  }

  const names: string[] = [];
  if (!result) {
    // `list x in ...` still introduces `x`; a misspelt declaration still introduces its name.
    const [, first, second] = c.tokens;
    const loop = keyword?.name === 'list' || keyword?.name === 'bars';
    if (first?.kind === 'word' && second && (loop || ['in', ':', '='].includes(second.value))) names.push(first.value);
    result = { kind: 'broken', names, span: keyword?.span ?? c.peek, styles: [], children: [] };
  }

  const onlyEmpty = result.kind === 'bars' && line.children.every((child) => /^empty\b/.test(child.text));
  if (line.children.length && !CONTAINERS.has(result.kind) && result.kind !== 'broken' && !onlyEmpty) {
    reportChildren(line, diagnostics, `\`${result.kind}\``);
  }
  // A form whose own line is wrong still has fields, not stray lines.
  const form = within.form || keyword?.name === 'form';
  const lists = (within.lists ?? 0) + (result.kind === 'list' ? 1 : 0);
  const inside = { list: result.kind === 'list' || result.kind === 'broken', lists: result.kind === 'broken' ? 1 : lists, form, repeated: within.repeated || (form && result.kind === 'list') };
  line.children.forEach((child, index) => {
    const parsed = viewLine(child, diagnostics, inside);
    if (parsed.view) result.children.push(parsed.view);
    if (parsed.empty) attachEmpty(parsed.empty, result.children, result, index === line.children.length - 1, diagnostics);
  });
  if (result.kind === 'form') result.fields = fieldsOf(result.children, []);
  // The fields of a form whose own line is wrong are still declared for its other lines.
  if (result.kind === 'broken' && keyword?.name === 'form') result.names.push(...fieldsOf(result.children, []).map((entry) => entry.name.name));
  return { view: result };
}

/** The fields of a form's views, each told what is around it. */
function fieldsOf(views: View[], around: Expr[]): Field[] {
  return views.flatMap((view) => {
    if (view.kind === 'field') {
      view.field.within = around;
      return [view.field];
    }
    return fieldsOf(view.children, view.when ? [...around, view.when] : around);
  });
}

function guestPage(c: Cursor, page: Name): Name & { redirect?: Name } {
  if (!c.take('(')) return page;
  const redirect = c.word('a public screen, as in `Join guest(Denied)`');
  c.expect(')', 'Close the destination as in `Join guest(Denied)`.');
  return { ...page, redirect };
}

function screen(line: Line, c: Cursor, diagnostics: Diagnostics): Screen {
  const name = c.declare('a screen name');
  const result: Screen = { file: line.file, name, params: [], data: [], states: [], lets: [], views: [] };
  try {
    parameters(c, result.params, false);
    if (c.take('guest')) result.guest = guestPage(c, name);
    if (c.take('standalone')) result.standalone = true;
    if (!result.guest && c.take('guest')) result.guest = guestPage(c, name);
    c.end();
  } catch (error) {
    if (!(error instanceof Abort)) throw error;
  }

  for (const child of line.children) screenLine(child, result, diagnostics);
  return result;
}

function screenLine(line: Line, result: Screen, diagnostics: Diagnostics): void {
  // Before reading any tokens: a tag is not made of Lakon's.
  if (line.text.startsWith('<')) return void foreignLine(line, diagnostics);
  const tokens = tokenize(line, diagnostics);
  const c: Cursor = new Cursor(tokens, diagnostics, line);
  const shared = c.peek.value === 'shared';
  const keyword = shared ? 'state' : c.peek.value;

  if (!['title', 'data', 'state', 'let'].includes(keyword) && !(keyword === 'about' && result.page)) {
    // A misspelt `data`, `state` or `let` still declares its name.
    const [first, second, third] = tokens;
    if (first?.kind === 'word' && keyword !== 'field' && !VIEW_WORDS.includes(keyword) && second?.kind === 'word' && (third?.value === ':' || third?.value === '=')) {
      diagnostics.unknown('unknown-keyword', first, `\`${keyword}\` is not a statement.`, keyword, SCREEN_WORDS);
      result.lets.push({ name: { name: second.value, span: second } });
      return;
    }
    const parsed = viewLine(line, diagnostics);
    if (parsed.view) result.views.push(parsed.view);
    if (parsed.empty) attachEmpty(parsed.empty, result.views, undefined, false, diagnostics);
    return;
  }

  try {
    c.next();
    if (keyword === 'title') {
      if (result.title) diagnostics.report('duplicate-name', tokens[0]!, 'This screen already has a title.');
      const words = tokens.slice(1, -1);
      if (words.length > 1 && words.every((word) => word.kind === 'word' && !RESERVED.has(word.value))) {
        const text = c.source(words[0]!, words.at(-1)!);
        const span = join(words[0]!, words.at(-1)!);
        diagnostics.report('foreign-syntax', span, `A title that is text needs quotes: \`title "${text}"\`.`, { replace: `"${text}"`, safe: true });
        return;
      }
      result.title = expression(c);
      if (!result.page && c.take('when')) {
        const then = result.title;
        const condition = expression(c);
        const otherwise: Expr = { kind: 'string', parts: [], span: condition.span };
        result.title = { kind: 'cond', then, condition, otherwise, span: join(then.span, condition.span) };
      }
    } else if (keyword === 'about') {
      if (result.page!.about) diagnostics.report('duplicate-name', tokens[0]!, 'This page already has an `about`.');
      result.page!.about = expression(c);
    } else if (keyword === 'let') {
      const declaration: Screen['lets'][number] = { name: c.declare('a name after `let`') };
      result.lets.push(declaration);
      c.expect('=', '`let` is written `let name = value`.');
      declaration.value = letValue(c);
    } else {
      const declaration: Screen['data'][number] & Screen['states'][number] = { name: c.declare(`a name after \`${keyword}\``, keyword === 'state') };
      if (shared) declaration.shared = true;
      (keyword === 'data' ? result.data : result.states).push(declaration);
      // \`data\` may leave its type out: it is then what the api replies.
      if (keyword === 'state' || !c.is('=')) {
        c.expect(':', keyword === 'data' ? '`data` is written `data name = GET /path`.' : '`state` needs a type: `state name: Type = ...`.');
        declaration.type = typeRef(c);
      }
      // Which states may go without a value is the checker's to say.
      const bare = keyword === 'state' && c.done;
      if (!bare) c.expect('=', `\`${keyword}\` needs \`=\` and a ${keyword === 'data' ? 'request' : 'starting value'}.`);
      if (bare) {
        // Nothing more to read.
      } else if (keyword === 'data') {
        const method = c.word('`GET` and a path');
        if (method.name !== 'GET') c.fail('`data` loads with `GET`.', method.span, ['GET']);
        const path = c.peek;
        if (path.kind !== 'path') c.fail('`GET` needs a path that starts with `/`.');
        c.next();
        declaration.path = parts(c, path.parts);
        declaration.pathSpan = join(method.span, path);
        if (c.take('when')) {
          declaration.when = expression(c);
          if (c.take('else')) c.expect('none', 'A skipped request has no reply. Write `data item = GET /item when ready else none`.');
        }
      } else declaration.value = listValue(c);
    }
    c.end();
  } catch (error) {
    if (!(error instanceof Abort)) throw error;
  }
  if (line.children.length) reportChildren(line, diagnostics, `\`${keyword}\``);
}

/** `page Name(params) at "/address"`. */
function page(line: Line, c: Cursor, diagnostics: Diagnostics): Screen {
  const name = c.declare('a page name');
  const result: Screen = { file: line.file, name, params: [], data: [], states: [], lets: [], views: [], page: { span: name.span, address: [] } };
  try {
    parameters(c, result.params, false);
    const written = '`page` is written `page Name(params) at "/address"`.';
    c.expect('at', written);
    const token = c.peek;
    if (token.kind !== 'string') c.fail(written);
    c.next();
    result.page!.span = token;
    for (const part of token.parts) {
      if ('text' in part) {
        result.page!.address.push(part.text);
        continue;
      }
      const [first, end] = part.tokens;
      if (first?.kind !== 'word' || end?.kind !== 'end') c.fail('A value in an address is a single name, such as `{slug}`.', part.span);
      result.page!.address.push({ name: first.value, span: first });
    }
    c.end();
  } catch (error) {
    if (!(error instanceof Abort)) throw error;
  }
  for (const child of line.children) screenLine(child, result, diagnostics);
  return result;
}

function contentDecl(line: Line, c: Cursor, diagnostics: Diagnostics): ContentDecl {
  const written = '`content` is written `content guides: Guide from "guides/*.md"`.';
  const name = c.declare('a name for the content');
  const result: ContentDecl = { file: line.file, name };
  try {
    c.expect(':', written);
    result.type = typeRef(c);
    c.expect('from', written);
    const token = c.peek;
    const part = token.kind === 'string' && token.parts.length === 1 ? token.parts[0]! : undefined;
    if (!part || !('text' in part)) c.fail(written);
    c.next();
    result.from = { span: token, value: part.text };
    c.end();
  } catch (error) {
    if (!(error instanceof Abort)) throw error;
  }
  if (line.children.length) reportChildren(line, diagnostics, '`content`');
  return result;
}

const SITE_WORDS = ['theme', 'menu', 'footer', 'url', 'still'] as const;

function siteDecl(line: Line, diagnostics: Diagnostics): SiteDecl {
  const result: SiteDecl = { span: { file: line.file, line: line.number, column: line.offset + 1, length: 4 }, name: '', broken: false };
  const guard = (work: () => void) => {
    try {
      work();
    } catch (error) {
      if (!(error instanceof Abort)) throw error;
      result.broken = true;
    }
  };
  const text = (c: Cursor, written: string): string => {
    const token = c.peek;
    const part = token.kind === 'string' && token.parts.length === 1 ? token.parts[0]! : undefined;
    if (!part || !('text' in part) || !part.text.trim()) c.fail(written);
    c.next();
    return part.text;
  };
  guard(() => {
    const c: Cursor = new Cursor(tokenize(line, diagnostics), diagnostics, line);
    c.next();
    result.name = text(c, 'A site is written `site "Name"`.');
    c.end();
  });
  for (const child of line.children) {
    guard(() => {
      const c: Cursor = new Cursor(tokenize(child, diagnostics), diagnostics, child);
      const word = c.word('`theme`, `menu`, `footer`, `url` or `still`');
      const known = SITE_WORDS.find((entry) => entry === word.name);
      if (!known) {
        diagnostics.unknown('unknown-keyword', word.span, `\`${word.name}\` is not part of a \`site\`.`, word.name, SITE_WORDS);
        throw new Abort();
      }
      if (result[known]) c.fail(`There is already a \`${word.name}\` line.`, word.span);
      if (known === 'still') result.still = word.span;
      else if (known === 'url') result.url = { span: word.span, text: text(c, 'A url is written `url "https://example.com"`.') };
      else if (known === 'footer') result.footer = { span: word.span, text: text(c, 'A footer is written `footer "A line of text"`.') };
      else if (known === 'menu') {
        const pages: Name[] = [];
        do pages.push(c.word('a page name'));
        while (c.take(','));
        result.menu = { span: word.span, pages };
      } else {
        const color = c.peek;
        const value = text(c, 'A theme is one colour in quotes, such as `theme "#0f766e"`, then `soft` or `sharp` and `dark` or `light` if wanted.');
        const theme: NonNullable<SiteDecl['theme']> = { span: word.span, color: { span: color, value } };
        while (!c.done) {
          if (c.comma()) continue;
          const more = c.word('`soft`, `sharp`, `dark` or `light`');
          if ((more.name === 'soft' || more.name === 'sharp') && !theme.character) theme.character = more;
          else if ((more.name === 'dark' || more.name === 'light') && !theme.scheme) theme.scheme = more;
          else c.fail(`A theme takes one of \`soft\` and \`sharp\`, and one of \`dark\` and \`light\`, not \`${more.name}\` here.`, more.span);
        }
        result.theme = theme;
      }
      c.end();
      if (child.children.length) reportChildren(child, diagnostics, `\`${word.name}\``);
    });
  }
  return result;
}

const NOT_IN_VIEW = 'A `view` holds views and `let` lines. `data`, `state`, `shared` and `title` belong to a `screen`: pass what it shows as a parameter.';

/** `Name(a: Type, b: Type?)` after `screen`, `page` or `view`. */
function parameters(c: Cursor, into: Declaration[], ends = true): void {
  if (c.take('(')) {
    while (!c.is(')')) {
      const param: Declaration = { name: c.declare('a parameter name') };
      into.push(param);
      c.expect(':', 'A parameter is written `name: Type`.');
      param.type = typeRef(c);
      if (!c.take(',')) break;
    }
    c.expect(')', 'This `(` is never closed with `)`.');
  }
  if (ends) c.end();
}

function viewDecl(line: Line, c: Cursor, diagnostics: Diagnostics): ViewDecl {
  const result: ViewDecl = { file: line.file, name: c.declare('a view name'), params: [], lets: [], views: [] };
  try {
    parameters(c, result.params);
  } catch (error) {
    if (!(error instanceof Abort)) throw error;
  }
  // Read as a screen reads its lines, and then what only a screen has is refused.
  const screen: Screen = { file: line.file, name: result.name, params: [], data: [], states: [], lets: result.lets, views: result.views };
  for (const child of line.children) {
    const word = /^\w*/.exec(child.text)![0];
    if (word === 'data' || word === 'state' || word === 'shared' || word === 'title') {
      diagnostics.report('syntax', { file: child.file, line: child.number, column: child.offset + 1, length: word.length }, NOT_IN_VIEW);
      const name = /^\w+\s+(\w+)/.exec(child.text);
      if (name && word !== 'title') result.views.push({ kind: 'broken', names: [name[1]!], span: result.name.span, styles: [], children: [] });
    } else screenLine(child, screen, diagnostics);
  }
  return result;
}

function typeDecl(line: Line, c: Cursor, diagnostics: Diagnostics): TypeDecl {
  const result: TypeDecl = { name: c.declare('a type name'), fields: [] };
  try {
    c.end();
  } catch (error) {
    if (!(error instanceof Abort)) throw error;
  }
  for (const child of line.children) {
    const inner = new Cursor(tokenize(child, diagnostics), diagnostics, child);
    try {
      const dots = inner.take('...');
      if (dots) {
        const from = inner.word('a type after `...`');
        result.fields.push({ name: { name: '...', span: join(dots, from.span) }, from });
        inner.end();
        if (child.children.length) reportChildren(child, diagnostics, 'A type field');
        continue;
      }
      const entry: TypeDecl['fields'][number] = { name: inner.word('a field name') };
      if (entry.name.name === '__proto__') diagnostics.report('reserved-name', entry.name.span, PROTO);
      result.fields.push(entry);
      inner.expect(':', 'A type field is written `name: Type`.');
      entry.type = typeRef(inner);
      while (!inner.done) {
        if (inner.comma()) continue;
        const rule = inner.word('`min`, `max` or `whole`');
        if (rule.name === 'min' || rule.name === 'max') entry[rule.name] = { name: rule, value: expression(inner) };
        else if (rule.name === 'whole') {
          entry.whole = rule;
          if (!entry.type.optional && inner.take('?')) entry.type.optional = true;
        } else if (rule.name === 'public') entry.public = rule;
        // What every field without a `?` already is.
        else if (rule.name !== 'required' || entry.type.optional) {
          diagnostics.unknown('unknown-keyword', rule.span, `\`${rule.name}\` is not a rule of a type field.`, rule.name, ['min', 'max', 'whole']);
          throw new Abort();
        }
      }
      if (child.children.length) reportChildren(child, diagnostics, 'A type field');
    } catch (error) {
      if (!(error instanceof Abort)) throw error;
    }
  }
  return result;
}

const APP_WORDS = ['tabs', 'home', 'users', 'public', 'signOut', 'currency', 'theme', 'offline', 'errors'] as const;

function appDecl(line: Line, diagnostics: Diagnostics): AppDecl {
  const result: AppDecl = { span: { file: line.file, line: line.number, column: line.offset + 1, length: 3 }, name: '', broken: false };
  const guard = (work: () => void) => {
    try {
      work();
    } catch (error) {
      if (!(error instanceof Abort)) throw error;
      result.broken = true;
    }
  };
  guard(() => {
    const c: Cursor = new Cursor(tokenize(line, diagnostics), diagnostics, line);
    c.next();
    const name = c.peek;
    const text = name.kind === 'string' && name.parts.length === 1 ? name.parts[0]! : undefined;
    if (!text || !('text' in text) || !text.text.trim()) c.fail('An app is written `app "Name"`.');
    c.next();
    result.name = text.text;
    c.end();
  });
  for (const child of line.children) {
    guard(() => {
      const c: Cursor = new Cursor(tokenize(child, diagnostics), diagnostics, child);
      const word = c.word('`tabs`, `home`, `users`, `public`, `signOut`, `currency`, `offline`, `errors` or `theme`');
      const known = APP_WORDS.find((entry) => entry === word.name);
      if (!known) {
        diagnostics.unknown('unknown-keyword', word.span, `\`${word.name}\` is not part of an \`app\`.`, word.name, APP_WORDS);
        throw new Abort();
      }
      if (result[known]) c.fail(`There is already a \`${word.name}\` line.`, word.span);
      if (known === 'tabs' || known === 'public') {
        const screens: Name[] = [];
        const icons: (Name | undefined)[] = [];
        const visitorOnly: Name[] = [];
        const fresh: Name[] = [];
        const conditions: NonNullable<AppDecl['tabs']>['conditions'] = [];
        const guest: (Name & { redirect?: Name })[] = [];

        let inlineJoin: Name | undefined;
        let sharedLogin: true | [string, string] | undefined;
        let signInPage: Name | undefined;
        const labels: (string | undefined)[] = [];
        do {
          screens.push(c.word('a screen name'));
          if (known === 'public') {
            const page = screens.at(-1)!;
            const guestFirst = c.take('guest');
            if (guestFirst) guest.push(guestPage(c, page));
            if (c.take('inline')) {
              if (inlineJoin) c.fail('Choose one inline form, as in `public Shelf, Join inline`.');
              inlineJoin = page;
              if (c.take('shared')) sharedLogin = true;
              else if (c.take('switch')) {
                const label = () => {
                  const token = c.peek;
                  const part = token.kind === 'string' && token.parts.length === 1 ? token.parts[0] : undefined;
                  if (!part || !('text' in part) || !part.text.trim()) c.fail('Write `Join inline switch "Register" "Back"` with two plain labels or omit both labels.');
                  c.next();
                  return part.text;
                };
                sharedLogin = c.peek.kind === 'string' ? [label(), label()] : ['Register', 'Back'];
              }
            } else if (c.take('signIn')) {
              if (signInPage) c.fail('Choose one sign-in screen, as in `public Welcome signIn, Join`.');
              signInPage = page;
            }
            if (!guestFirst && c.take('guest')) guest.push(guestPage(c, page));
            if (c.is('guest') || c.is('inline') || c.is('signIn')) {
              c.fail('Use each option once and keep the two pages separate, as in `public Welcome signIn guest, Join inline guest`.');
            }
          }
          const said = known === 'tabs' && c.peek.kind === 'string' ? c.next() : undefined;
          if (said?.kind === 'string' && !(said.parts.length === 1 && 'text' in said.parts[0]! && said.parts[0].text.trim())) c.fail('The name of a tab is a few words in quotes, with no `{}`.', said);
          labels.push(said?.kind === 'string' ? (said.parts[0] as { text: string }).text : undefined);
          icons.push(known === 'tabs' && c.take('icon') ? c.word('an icon name after `icon`') : undefined);
          if (known === 'tabs' && c.take('fresh')) fresh.push(screens.at(-1)!);
          if (known === 'tabs' && c.take('when')) {
            const user = c.take('user') && c.take('.');
            // Every account has a role. Only a visitor lacks both a role and an id.
            const rolePresence = c.is('role') && ['==', '!='].includes(c.ahead(1).value) && c.ahead(2).value === 'none';
            if (user && c.take(rolePresence ? 'role' : 'id')) {
              if (c.take('==')) {
                c.expect('none', 'Write `when user.id == none` for a visitor tab on a public screen.');
                visitorOnly.push(screens.at(-1)!);
                continue;
              }
              if (!c.take('!=') || !c.take('none')) c.fail('Write `when user.id != none` for a signed-in tab.');
              if (!c.take('and')) {
                // Excluding no roles still checks users and data permissions.
                conditions.push({ screen: screens.at(-1)!, roles: [], exclude: true });
                continue;
              }
              // Role conditions already exclude visitors. Keep the role filter intact.
              if (!c.take('user') || !c.take('.')) {
                c.fail('Write a role test after sign-in, as in `when user.id != none and user.role == staff`.');
              }
            }
            if (!user || !c.take('role')) {
              c.fail('Write a role condition after the tab, as in `tabs Books, Desk when user.role == staff`.');
            }
            const screen = screens.at(-1)!;
            if (c.is('==') || c.is('!=')) {
              const exclude = c.next().value === '!=';
              const roles = [c.word('a role name after the comparison')];
              // A union of equalities or an intersection of exclusions is exactly one role list.
              while (c.is('or') || c.is('and')) {
                const example = exclude
                  ? 'List excluded roles as in `tabs Books, Desk when user.role not in [visitor, reader]`.'
                  : 'List allowed roles as in `tabs Books, Desk when user.role in [staff, manager]`.';
                if (!c.take(exclude ? 'and' : 'or') || !c.take('user') || !c.take('.') || !c.take('role') || !c.take(exclude ? '!=' : '==') || c.peek.kind !== 'word') c.fail(example);
                roles.push(c.word('a role name'));
              }
              conditions.push({ screen, roles, exclude });
            } else {
              const example = 'List the roles as in `tabs Books, Desk when user.role in [staff, manager]`.';
              const exclude = !!c.take('not');
              c.expect('in', example);
              c.expect('[', example);
              const roles: Name[] = [];
              do {
                if (c.peek.kind !== 'word') c.fail(example);
                roles.push(c.word('a role name'));
              } while (c.take(',') && !c.is(']'));
              c.expect(']', example);
              conditions.push({ screen, roles, exclude });
            }
          }
        } while (c.take(','));
        result[known] = { span: word.span, screens, ...(conditions.length ? { conditions } : {}), ...(icons.some(Boolean) ? { icons } : {}), ...(labels.some(Boolean) ? { labels } : {}) };
        if (fresh.length) result.tabs!.fresh = fresh;
        if (visitorOnly.length) result.tabs!.visitorOnly = visitorOnly;
        if (guest.length) result.public!.guest = guest;
        if (inlineJoin) result.public!.inlineJoin = inlineJoin;
        if (sharedLogin) result.public!.sharedLogin = sharedLogin;
        if (signInPage) result.public!.signInPage = signInPage;
        if (known === 'public' && c.take('else')) {
          if (c.take('signIn')) result.public!.homeAfterLogin = true;
          else if (c.peek.kind !== 'string') result.public!.visitorHome = c.word('a public screen, as in `public Shelf, Join else Shelf`');
          if (c.peek.kind === 'string') {
            const notice = plainText(c, 'a sign-in notice');
            if (!notice.trim()) c.fail('Write plain text such as `public Shelf else "Please sign in."`.');
            result.public!.privateNotice = notice;
          }
        }
      } else if (known === 'signOut') {
        result.signOut = c.word('a public screen, as in `signOut Welcome`');
      } else if (known === 'errors') {
        c.expect('above', 'Use `errors above` to put messages before the form.');
        result.errors = 'above';
      } else if (known === 'offline') {
        const message = c.peek;
        const part = message.kind === 'string' && message.parts.length === 1 ? message.parts[0]! : undefined;
        if (!part || !('text' in part) || !part.text.trim()) c.fail('Use plain text, as in `offline "No connection."`.');
        result.offline = part.text;
        c.next();
      } else if (known === 'currency') result.currency = { span: word.span, code: c.word('a currency code, such as `EUR`') };
      else if (known === 'theme') {
        const color = c.peek;
        const part = color.kind === 'string' && color.parts.length === 1 ? color.parts[0]! : undefined;
        if (!part || !('text' in part)) c.fail('A theme is one colour in quotes, such as `theme "#0f766e"`, then `soft` or `sharp` if wanted.');
        c.next();
        result.theme = { span: word.span, color: { span: color, value: part.text }, ...(c.done ? {} : { character: c.word('`soft` or `sharp`') }) };
      } else if (word.name === 'home') {
        const first = c.word('a screen name');
        if (c.take(':')) {
          const screen = c.word('a screen, as in `home staff: Desk`');
          result.home = { span: word.span, screen, byRoleOnly: true, overrides: [{ role: first, screen }] };
        } else result.home = { span: word.span, screen: first };
        while (c.take(',')) {
          const role = c.word('a role, as in `home Books, staff: Desk`');
          c.expect(':', 'Write the role before its screen, as in `home Books, staff: Desk`.');
          (result.home.overrides ??= []).push({ role, screen: c.word('a screen, as in `home Books, staff: Desk`') });
        }
      } else {
        const table = c.declare('a table name');
        c.expect(':', '`users` is written `users table: Type`.');
        result.users = { span: word.span, table, type: typeRef(c) };
        if (c.take('exact')) result.users.exactUsername = true;
        else if (c.take('spaces')) result.users.exactUsername = 'spaces';
        else if (c.take('distinct')) result.users.exactUsername = 'distinct';
        if (result.users.exactUsername && (c.is('spaces') || c.is('exact') || c.is('distinct'))) {
          const prefix = c.source(word.span, result.users.type!.span);
          if (result.users.exactUsername === 'distinct' || c.is('distinct')) {
            c.fail(`Only for separate case-sensitive accounts in a new database, use \`${prefix} distinct\` alone. Otherwise keep the original username rule.`);
          }
          c.fail(`Choose one username rule. Write \`${prefix} exact\` to preserve case and spaces, or \`${prefix} spaces\` to preserve spaces and ignore case.`);
        }
        const loginMessage = (example: string) => {
          const message = c.peek;
          const part = message.kind === 'string' && message.parts.length === 1 ? message.parts[0] : undefined;
          if (!part || !('text' in part) || !part.text.trim()) c.fail(example);
          c.next();
          return part.text;
        };
        const loginLabels = (): [string, string] => {
          const example = 'Write `users people: Person labels "Handle" "Enter"` with two plain labels in quotes.';
          const field = loginMessage(example);
          const submit = loginMessage(example);
          if (c.is('labels')) c.fail(example);
          return [field, submit];
        };
        if (c.take('labels')) result.users.labels = loginLabels();
        if (c.take('blank')) result.users.blank = loginMessage('Write `users people: Person blank "Fill both."` with plain text in quotes.');
        if (c.take('else')) result.users.failure = loginMessage('Write `users people: Person else "Sign-in failed."` with plain text in quotes.');
        if (c.take('lock')) {
          const example = 'Write `lock 10m "Wait ten minutes."` with 5 to 60 whole minutes and a plain message.';
          const minutes = c.peek;
          if (minutes.kind !== 'number' || !/^\d+$/.test(minutes.value) || +minutes.value < 5 || +minutes.value > 60) c.fail(example);
          c.next();
          if (!c.take('m')) c.fail(example);
          const message = c.peek;
          const part = message.kind === 'string' && message.parts.length === 1 ? message.parts[0] : undefined;
          if (!part || !('text' in part) || !part.text.trim()) c.fail(example);
          result.users.lock = { minutes: +minutes.value, message: part.text };
          c.next();
        }
        if (!result.users.labels && c.take('labels')) result.users.labels = loginLabels();
      }
      c.end();
      if (child.children.length) reportChildren(child, diagnostics, `\`${word.name}\``);
    });
  }
  return result;
}

export function parse(lines: Line[], diagnostics: Diagnostics, program: Program): void {
  for (const line of lines) {
    const first = /^\w*/.exec(line.text)![0];
    if ((line.text.startsWith('<') || first === 'import') && foreignLine(line, diagnostics)) continue;
    if (first === 'app') {
      program.apps.push(appDecl(line, diagnostics));
      continue;
    }
    if (first === 'site') {
      program.sites.push(siteDecl(line, diagnostics));
      continue;
    }
    if (first === 'api') {
      parseApi(line, diagnostics, program);
      continue;
    }
    if (first === 'flow') {
      parseFlow(line, diagnostics, program);
      continue;
    }
    if (first === 'table') {
      parseTable(line, diagnostics, program);
      continue;
    }
    const c: Cursor = new Cursor(tokenize(line, diagnostics), diagnostics, line);
    try {
      const keyword = c.word('`type` or `screen`');
      if (keyword.name === 'type') program.types.push(typeDecl(line, c, diagnostics));
      else if (keyword.name === 'screen') program.screens.push(screen(line, c, diagnostics));
      else if (keyword.name === 'view') program.views.push(viewDecl(line, c, diagnostics));
      else if (keyword.name === 'page') program.pages.push(page(line, c, diagnostics));
      else if (keyword.name === 'content') program.contents.push(contentDecl(line, c, diagnostics));
      else diagnostics.unknown('unknown-keyword', keyword.span, `\`${keyword.name}\` cannot start a declaration.`, keyword.name, TOP_WORDS);
    } catch (error) {
      if (!(error instanceof Abort)) throw error;
    }
  }
}
