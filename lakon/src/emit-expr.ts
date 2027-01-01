// Lakon expressions as TypeScript, shared by screens and the server.
import type { Expr, Only, Query } from './ast.ts';
import { children, namesRead, narrowedReads } from './walk.ts';
import { bare, category, type Type } from './types.ts';

const fallbackFormats = new Map([['choice', 'words'], ['Number', 'number'], ['Date', 'date'], ['DateTime', 'dateTime']]);

export const quote = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
export const templateText = (text: string) => text.replace(/[\\`]/g, '\\$&').replace(/\$\{/g, '\\${');
export const property = (name: string) => (/^[A-Za-z_]\w*$/.test(name) ? name : quote(name));

export interface Code {
  text: string;
  /** Higher binds tighter. */
  level: number;
}

export const atom = (text: string): Code => ({ text, level: 10 });
export const wrap = (code: Code, level: number) => (code.level < level ? `(${code.text})` : code.text);
const binaryCode = (left: Code, op: string, right: Code, level: number): Code => ({
  text: `${wrap(left, level)} ${op} ${wrap(right, level + 1)}`,
  level,
});

/** A name, a field of one, or a call: what says nothing by its form about being `null`. */
function opaque(code: string): boolean {
  const name = /^[A-Za-z_$][\w$]*(?:\??\.[\w$]+|!)*/.exec(code)?.[0];
  if (name === undefined || ['null', 'true', 'false'].includes(name)) return false;
  if (name === code) return true;
  if (code[name.length] !== '(') return false;
  // The call must be the whole of it, not the start of `f() + g()`.
  let depth = 0;
  for (let at = name.length; at < code.length; at++) {
    if (code[at] === '(') depth++;
    else if (code[at] === ')' && --depth === 0) return /^(?:\??\.[\w$]+|!)*$/.test(code.slice(at + 1));
  }
  return false;
}

/** Before another `??`, the `?? null` of a field read is one too many: TypeScript refuses it. */
export const unNulled = (code: string) => (code.startsWith('(') && code.endsWith(' ?? null)') ? `(${code.slice(1, -9)})` : code);

/** Whether the checker allows for `none` here; what it has narrowed is there. */
const maybeNone = (expr: Expr) => expr.type?.kind === 'optional';

/** Lakon name to the TypeScript that reads it. */
export type Scope = Map<string, string>;

const terms = (expr: Expr): Expr[] => (expr.kind === 'binary' && expr.op === 'and' ? [...terms(expr.left), ...terms(expr.right)] : [expr]);
const narrows = (expr: Expr): boolean => !!expr.narrowed || children(expr).some(narrows);

/**
 * The first term of a `where` that says which value a field of the item has, so that the list can be grouped by
 * that field once rather than gone through for every value. Only for what `===` or `eq` would compare as it stands.
 */
function grouping(where: Expr, item: string): { field: string; value: Expr; rest: Expr[] } | undefined {
  const all = terms(where);
  for (const [index, term] of all.entries()) {
    if (term.kind !== 'binary' || term.op !== '==') continue;
    for (const [own, value] of [[term.left, term.right], [term.right, term.left]] as const) {
      if (own.kind !== 'member' || own.object.kind !== 'name' || own.object.name !== item || namesRead(value).has(item)) continue;
      const plain = [own, value].every((side) => side.type && !['Date', 'DateTime', 'record', 'list', 'error', 'none'].includes(bare(side.type).kind) && !(side.kind === 'name' && side.name === 'none'));
      // What an earlier term makes sure of is not yet so where the value would be read.
      if (!plain || narrowedReads(term, true).length || (index > 0 && narrows(value))) continue;
      return { field: own.member.name, value, rest: all.filter((other) => other !== term) };
    }
  }
  return undefined;
}

export abstract class ExprEmitter {
  draws = false;
  /** Records that a helper is used and gives the name to call it by. */
  protected abstract helper(name: string): string;
  /** `now` or `today`. */
  protected abstract clock(name: 'now' | 'today'): Code;
  /** A Lakon name as one TypeScript can declare. */
  protected abstract safe(name: string): string;

  // Expressions

  protected js(expr: Expr, scope: Scope): Code {
    const code = this.raw(expr, scope);
    return (expr.narrowed || expr.filtered) && !code.text.endsWith('!') ? { text: `${wrap(code, 10)}!`, level: 10 } : code;
  }

  /** `code` with only the fields the api takes. `$` is in no Lakon name. */
  protected keeping(code: string, only: Only | undefined, name = 'row$'): string {
    if (!only) return code;
    if (only.maybe) return `((${name}) => (${name} === null || ${name} === undefined ? null : ${this.keeping(name, { ...only, maybe: false }, `${name}$`)}))(${code})`;
    if (only.pluck) return `${code}.map((${name}) => ${name}.${only.pluck})`;
    if (only.each) return `${code}.map((${name}) => ${this.keeping(name, only.each, `${name}$`)})`;
    // A name or a path of fields may be read more than once.
    const plain = /^[\w$.]+$/.test(code);
    const from = plain ? code : name;
    const object = `({ ${only.fields!.map(([field, inner]) => `${field}: ${this.keeping(`${from}.${field}`, inner, `${name}$`)}`).join(', ')} })`;
    return plain ? object : `((${name}) => ${object})(${code})`;
  }

  protected text(expr: Expr, scope: Scope): string {
    return this.js(expr, scope).text;
  }

  protected call(name: string, ...args: string[]): Code {
    return atom(`${this.helper(name)}(${args.join(', ')})`);
  }

  protected raw(expr: Expr, scope: Scope): Code {
    switch (expr.kind) {
      case 'number':
        // `007` would be an octal literal.
        return atom(expr.value.replace(/^0+(?=\d)/, ''));
      case 'string':
        return atom(this.template(expr.parts, scope));
      case 'name':
        if (expr.ref === 'var') {
          // In a list written out in a body, a hidden field is `none`: what was typed there is not sent.
          const shown = this.inList ? this.shownIf?.get(expr.name) : undefined;
          return atom(shown ? `(${shown} ? ${scope.get(expr.name)!} : null)` : scope.get(expr.name)!);
        }
        if (expr.ref === 'choice') return atom(quote(expr.name));
        if (expr.name === 'none') return atom('null');
        if (expr.name === 'now' || expr.name === 'today') return this.clock(expr.name);
        return atom(expr.name);
      case 'member': {
        const object = wrap(this.js(expr.object, scope), 10);
        // A field of an item that may be `none` is `null` without it.
        if (expr.object.type?.kind === 'optional') return atom(`(${object}?.${expr.member.name} ?? null)`);
        return atom(`${object}.${expr.member.name}`);
      }
      case 'not':
        return { text: `!${wrap(this.js(expr.operand, scope), 9)}`, level: 9 };
      case 'else': {
        const shown = expr.value.kind === 'name' && !this.inList ? this.shownIf?.get(expr.value.name) : undefined;
        let left = shown ? `(${shown} ? ${this.text(expr.value, scope)} : null)` : this.text(expr.value, scope);
        const kind = bare(expr.value.type!).kind;
        if (expr.otherwise.type!.kind === 'Text') {
          const format = fallbackFormats.get(kind);
          if (format) left = this.call('lift', left, this.helper(format)).text;
        }
        return { text: this.orElse(left, wrap(this.js(expr.otherwise, scope), 5)), level: 1 };
      }
      case 'negate':
        if (maybeNone(expr.operand)) return this.call('lift', this.text(expr.operand, scope), '(x: number) => -x');
        return { text: `-${wrap(this.js(expr.operand, scope), 10)}`, level: 9 };
      case 'binary':
        return this.binary(expr, scope);
      case 'cond': {
        const guard = expr.condition;
        if (guard.kind === 'binary' && guard.extreme) {
          if (expr.then.type?.kind === 'none') return this.js(expr.otherwise, scope);
          if (expr.otherwise.type?.kind === 'none') return this.js(expr.then, scope);
          if (maybeNone(expr.then) || maybeNone(expr.otherwise)) {
            const values = `[${this.text(expr.then, scope)}, ${this.text(expr.otherwise, scope)}]`;
            const best = this.call(guard.extreme === 'min' ? 'lowest' : 'highest', values, '(value) => value');
            return maybeNone(expr) ? best : this.call('sure', best.text);
          }
        }
        const branch = (part: Expr) => {
          const format = expr.type?.kind === 'Text' && fallbackFormats.get(part.type!.kind);
          return format ? this.call(format, this.text(part, scope)) : this.js(part, scope);
        };
        return {
          text: `${wrap(this.js(expr.condition, scope), 3)} ? ${wrap(branch(expr.then), 3)} : ${wrap(branch(expr.otherwise), 2)}`,
          level: 2,
        };
      }
      case 'as':
        return this.formatted(expr, scope);
      case 'duration':
        throw new Error('A length of time is only written after `+` or `-`');
      case 'list': {
        this.inList++;
        const list = `[${expr.items.map((item) => this.text(item, scope)).join(', ')}]`;
        this.inList--;
        const of = expr.type && bare(expr.type).kind === 'list' ? (bare(expr.type) as Type & { kind: 'list' }).of : undefined;
        // TypeScript would widen a choice written here to any text.
        const absent = expr.items.some((item) => item.type!.kind === 'optional' || item.type!.kind === 'none');
        return atom(of && this.chooses(of) ? `(${list} satisfies ${this.written(absent && of.kind !== 'optional' ? { kind: 'optional', of } : of)}[])` : list);
      }
      case 'object':
        return atom(`{ ${expr.entries.map(({ name, value }) => `${property(name.name)}: ${this.text(value, scope)}`).join(', ')} }`);
      case 'first': {
        const list = expr.source.kind === 'query' ? this.query(expr.source, scope).text : this.text(expr.source, scope);
        return this.ofLoaded(expr, scope, this.checkedFull(expr, this.call('first', maybeNone(expr.source) ? this.orElse(list, '[]') : list)));
      }
      case 'func': {
        const [first] = expr.args;
        const args = expr.args.map((arg) => (arg.kind === 'query' ? this.query(arg, scope).text : this.text(arg, scope)));
        // TypeScript otherwise infers only the first row shape, losing optional fields.
        if (expr.fn === 'flat' && expr.type?.kind === 'list' && expr.type.of.kind === 'record' && expr.type.of.name.startsWith('{')) {
          return atom(`${this.helper('flatOf')}<${this.written(expr.type.of)}>(${args[0]})`);
        }
        if (expr.fn === 'codepoints') {
          const text = maybeNone(first!) ? this.orElse(args[0]!, "''") : args[0]!;
          return atom(`Array.from(${text}, ch => ch.codePointAt(0) ?? 0)`);
        }
        // Only `.trim()` writes this: there is no function of that name.
        if (expr.fn === 'trim') return maybeNone(first!) ? this.call('lift', args[0]!, '(text) => text.trim()') : atom(`${wrap(this.js(first!, scope), 10)}.trim()`);
        if (expr.fn === 'random') {
          this.draws = true;
          return this.checkedFull(expr, atom(`randomItem(${args[0]})`));
        }
        if (expr.fn === 'floor' || expr.fn === 'ceil' || expr.fn === 'sqrt') {
          const helper = `${expr.fn}Of`;
          return maybeNone(first!) ? this.call('lift', args[0]!, this.helper(helper)) : this.call(helper, args[0]!);
        }
        if (expr.fn === 'round') {
          if (first!.type?.kind === 'optional') return this.call('roundOrNone', args[0]!, args[1] ?? '0');
          return this.call(args.length === 2 ? 'roundTo' : 'whole', ...args);
        }
        const helper = { days: 'days', hours: 'hours', unique: 'uniqueOf', range: 'rangeOf', dates: 'datesOf', weekday: 'dayOfWeek', year: 'yearOf', month: 'monthOf', hour: 'hourOf', minute: 'minuteOf', lower: 'lowerCase', length: 'textLength', upper: 'upperCase', replace: 'replaceText', split: 'splitText', join: 'joinText', validEmail: 'validEmail', alphanumeric: 'alphanumeric', letters: 'onlyLetters', digits: 'onlyDigits', integer: 'readInteger', readingTime: 'readingTime', plural: 'pluralOf', flat: 'flatOf' }[expr.fn];
        if (['days', 'hours', 'weekday', 'year', 'month', 'hour', 'minute'].includes(expr.fn) && expr.args.some(maybeNone)) {
          return this.call(args.length === 2 ? 'lift2' : 'lift', ...args, this.helper(helper));
        }
        if (['validEmail', 'alphanumeric', 'letters', 'digits'].includes(expr.fn) && maybeNone(first!)) {
          return this.call(helper, this.orElse(args[0]!, "''"));
        }
        const absent = (expr.fn === 'length' || expr.fn === 'lower' || expr.fn === 'upper' || expr.fn === 'replace') && maybeNone(first!);
        if (absent) return this.call('lift', args[0]!, args.length > 1 ? `(text) => ${this.helper(helper)}(text, ${args.slice(1).join(', ')})` : this.helper(helper));
        if ((expr.fn === 'unique' || expr.fn === 'join') && maybeNone(first!)) args[0] = this.orElse(args[0]!, '[]');
        if (expr.fn === 'join') {
          const list = bare(first!.type!);
          if (list.kind === 'list' && list.of.kind === 'Number') args[0] = `(${args[0]}).map(${this.helper('number')})`;
        }
        return this.call(helper, ...args);
      }
      case 'count': {
        const list = expr.source.kind === 'query' ? this.query(expr.source, scope) : this.js(expr.source, scope);
        return this.ofLoaded(expr, scope, atom(maybeNone(expr.source) ? `(${wrap(list, 10)}?.length ?? 0)` : `${wrap(list, 10)}.length`));
      }
      case 'sum': {
        const { inner, item } = this.itemScope(expr.source, scope);
        const helper = expr.fn === 'min' ? 'lowest' : expr.fn === 'max' ? 'highest' : (expr.fn ?? 'sum');
        const code = this.call(helper, this.query(expr.source, scope).text, `(${item}) => ${this.text(expr.body, inner)}`);
        return this.ofLoaded(expr, scope, this.checkedFull(expr, this.rounded(expr, code)));
      }
      case 'query':
        return this.query(expr, scope);
    }
  }

  private checkedFull(expr: Expr, code: Code): Code {
    return expr.sure ? this.call('sure', code.text) : code;
  }

  /** `code`, or `none` where the `data` it goes over was not loaded. */
  private ofLoaded(expr: Expr, scope: Scope, code: Code): Code {
    if (!expr.unloaded) return code;
    return { text: `${scope.get(expr.unloaded)} === undefined ? ${expr.any ? 0 : 'null'} : ${wrap(code, 2)}`, level: 1 };
  }

  /** While a form's body is written: what must hold for each field that may be hidden to be shown. */
  protected shownIf?: ReadonlyMap<string, string>;
  /** How many lists written out the code being written is in. */
  private inList = 0;

  /** The fields of a record that has no `type` line. */
  protected abstract fieldsOf(record: string): Map<string, Type>;

  private chooses(type: Type): boolean {
    const inner = bare(type);
    if (inner.kind === 'list') return this.chooses(inner.of);
    return inner.kind === 'choice' || (inner.kind === 'record' && inner.name.startsWith('{') && [...this.fieldsOf(inner.name).values()].some((field) => this.chooses(field)));
  }

  /** A record that has a `type` line, as TypeScript. */
  protected abstract named(record: string): string;

  /** A type of values written out, as TypeScript. */
  /** What a picture is where this code runs. */
  protected photoType = 'string';

  protected writtenField(type: Type): string {
    return this.written(type);
  }

  protected written(type: Type): string {
    if (type.kind === 'optional') return `(${this.written(type.of)} | null | undefined)`;
    if (type.kind === 'record' && (type.name.startsWith('{') || type.name.startsWith('('))) {
      return `{ ${[...this.fieldsOf(type.name)].map(([name, field]) => `${property(name)}: ${this.writtenField(field)}`).join('; ')} }`;
    }
    if (type.kind === 'list') return `${this.written(type.of)}[]`;
    if (type.kind === 'record') return this.named(type.name);
    if (type.kind === 'choice') return `(${type.options.map(quote).join(' | ')})`;
    if (type.kind === 'Number' || type.kind === 'Money') return 'number';
    if (type.kind === 'Bool') return 'boolean';
    if (type.kind === 'none' || type.kind === 'error') return 'null';
    if (type.kind === 'Photo') return this.photoType;
    return 'string';
  }

  /**
   * `left ?? right`. TypeScript refuses a `??` whose left side it can tell from how it is written is
   * always or never `null`, as a text or a choice between two is. Only a name, a field or a call says
   * nothing of that, so anything else is handed to `maybe`, which returns it unchanged.
   */
  protected orElse(left: string, right: string): string {
    let code = unNulled(left);
    // `(item?.name)`: the parentheses add nothing to a name.
    const inner = /^\((.*)\)$/.exec(code)?.[1];
    if (inner && opaque(inner)) code = inner;
    return `${opaque(code) ? code : this.call('maybe', code).text} ?? ${right}`;
  }

  protected binary(expr: Expr & { kind: 'binary' }, scope: Scope): Code {
    const { op, left, right } = expr;
    const a = this.js(left, scope);
    if (right.kind !== 'duration' && (op === '+' || op === '-' || op === '*' || op === '/')) return this.rounded(expr, this.arithmetic(expr, scope));
    if (right.kind === 'duration') {
      const sign = op === '-' ? -1 : 1;
      // Days, months and years are of the calendar, so a time of day stays put across a change of clocks.
      const [helper, each] = (
        { s: ['shiftTime', 1000], m: ['shiftTime', 60_000], h: ['shiftTime', 3_600_000], d: ['shiftDays', 1], w: ['shiftDays', 7], mo: ['shiftMonths', 1], y: ['shiftMonths', 12] } as const
      )[right.unit];
      const length = sign * right.amount * each;
      const shift = (date: string, times?: Code): Code => {
        if (!times) return this.call(helper, date, String(length));
        // A part of a day counts; a part of a month is rounded away.
        const counted = helper === 'shiftMonths' ? this.call('whole', times.text).text : wrap(times, 8);
        return this.call(helper, date, length === 1 ? (helper === 'shiftMonths' ? counted : times.text) : `${counted} * ${length}`);
      };
      const times = right.times && this.js(right.times, scope);
      if (!maybeNone(left) && !(right.times && maybeNone(right.times))) return shift(a.text, times);
      if (!times) return this.call('lift', a.text, `(d: string) => ${shift('d').text}`);
      return this.call('lift2', a.text, times.text, `(d: string, n: number) => ${shift('d', atom('n')).text}`);
    }
    const b = this.js(right, scope);
    switch (op) {
      case 'and':
        return binaryCode(a, '&&', b, 4);
      case 'or':
        return binaryCode(a, '||', b, 3);
    }
    // A comparison with a form field that is still empty, where the checker let it pass, is false.
    const guards = [...new Set(narrowedReads(expr, true).map((read) => `${this.helper('has')}(${this.raw(read, scope).text})`))];
    const negated = op === '!=';
    const code = this.compare(expr, a, b, guards.length > 0 || !negated);
    if (!guards.length) return code;
    const guarded: Code = { text: [...guards, wrap(code, 5)].join(' && '), level: 4 };
    return negated ? { text: `!(${guarded.text})`, level: 9 } : guarded;
  }

  private arithmetic(expr: Expr & { kind: 'binary' }, scope: Scope): Code {
    const { op, left, right } = expr;
    const a = this.js(left, scope);
    const b = this.js(right, scope);
    if (op === '+' && expr.type && bare(expr.type).kind === 'Text') {
      return maybeNone(left) || maybeNone(right)
        ? this.call('lift2', a.text, b.text, '(x: string, y: string) => x + y')
        : binaryCode(a, '+', b, 7);
    }
    if ((op === '+' || op === '-') && expr.type && bare(expr.type).kind === 'Number') {
      const helper = op === '+' ? 'decimalAdd' : 'decimalSubtract';
      return maybeNone(left) || maybeNone(right)
        ? this.call('lift2', a.text, b.text, this.helper(helper))
        : this.call(helper, a.text, b.text);
    }
    // A divisor written out, other than 0, needs no guard.
    const guarded = op === '/' && !(right.kind === 'number' && Number(right.value) !== 0);
    if (maybeNone(left) || maybeNone(right)) return this.call('lift2', a.text, b.text, guarded ? this.helper('divide') : `(x: number, y: number) => x ${op} y`);
    if (guarded) return this.call('divide', a.text, b.text);
    return binaryCode(a, op, b, op === '+' || op === '-' ? 7 : 8);
  }

  /** Money is kept to 2 decimals after each operation. */
  private rounded(expr: Expr, code: Code): Code {
    return expr.type && bare(expr.type).kind === 'Money' ? this.call('cents', code.text) : code;
  }

  /** `positive` asks for the test itself; otherwise `!=` is written as its negation. */
  /** Items of a table are compared by their `id`. */
  private ids(code: Code, type: Type): Code {
    if (bare(type).kind !== 'record') return code;
    return atom(type.kind === 'optional' ? `(${wrap(code, 10)}?.id ?? null)` : `${wrap(code, 10)}.id`);
  }

  protected compare(expr: Expr & { kind: 'binary' }, a: Code, b: Code, positive: boolean): Code {
    const { op, left, right } = expr;
    const isNone = (side: Expr) => side.kind === 'name' && side.name === 'none' && side.ref !== 'var';
    const items = (type: Type) => bare(type.kind === 'list' ? type.of : type).kind === 'record';
    if ((op === '==' || op === '!=' || op === 'in') && !isNone(left) && !isNone(right)) {
      if (op !== 'in') [a, b] = [this.ids(a, left.type!), this.ids(b, right.type!)];
      else if (items(left.type!)) {
        a = this.ids(a, left.type!);
        const list = right.type!.kind === 'optional' ? `(${this.orElse(b.text, '[]')})` : wrap(b, 10);
        // A `first` in the list may have found nothing, which is `none` there too.
        const entries = right.kind === 'list' ? right.items.map((item) => item.type!) : [(bare(right.type!) as Type & { kind: 'list' }).of];
        const absent = entries.some((entry) => entry.kind === 'optional' || entry.kind === 'none');
        return this.call('oneOf', a.text, `${list}.map((row) => ${absent ? 'row?.id ?? null' : 'row.id'})`);
      }
    }
    const element = (type: Type) => (type.kind === 'list' ? type.of : type);
    const others = op === 'in' && right.kind === 'list' ? right.items.map((item) => item.type!) : [element(bare(right.type!))];
    const groups = new Set([left.type!, ...others].map((type) => category(type)));
    const mixed = groups.has('Date') && groups.has('DateTime');
    const group = category(left.type!);
    const dated = mixed ? 'day' : group === 'Date' ? 'day' : group === 'DateTime' ? 'instant' : undefined;
    const absent = (type: Type) => type.kind === 'optional' || type.kind === 'none';
    const optional = absent(left.type!) || absent(right.type!);
    /** The function that makes a date of this type comparable, `none` included. */
    const by = (type: Type) => this.helper(absent(type) ? `${dated!}OrNone` : dated!);
    const convert = (code: Code, type: Type) => (dated ? atom(`${by(type)}(${code.text})`) : code);
    switch (op) {
      case 'contains':
        return this.call('contains', a.text, b.text);
      case 'startsWith':
        return this.call('beginsWith', a.text, b.text);
      case 'endsWith':
        return this.call('finishesWith', a.text, b.text);
      case 'in': {
        if (!dated) return this.call('oneOf', a.text, b.text);
        const items = right.kind === 'list' ? right.items.map((item) => item.type!) : [element(bare(right.type!))];
        const list = right.type!.kind === 'optional' ? `(${this.orElse(b.text, '[]')})` : wrap(b, 10);
        return this.call('oneOf', convert(a, left.type!).text, `${list}.map(${by(items.find(absent) ?? items[0] ?? left.type!)})`);
      }
      case '==':
      case '!=': {
        const negate = (code: Code): Code => (positive ? code : { text: `!${wrap(code, 10)}`, level: 9 });
        if (isNone(left) || isNone(right)) {
          if (isNone(left) && isNone(right)) return atom(op === '==' ? 'true' : 'false');
          const has = this.call('has', isNone(left) ? b.text : a.text);
          return op === '!=' ? has : { text: `!${has.text}`, level: 9 };
        }
        if (dated && !optional) {
          const same = binaryCode(convert(a, left.type!), '===', convert(b, right.type!), 5);
          return positive ? same : { ...same, text: same.text.replace(' === ', ' !== ') };
        }
        return negate(this.call('eq', convert(a, left.type!).text, convert(b, right.type!).text));
      }
      default: {
        if (bare(left.type!).kind === 'list') return { text: `${this.helper('compareNumbers')}(${a.text}, ${b.text}) ${op} 0`, level: 6 };
        const choice = bare(left.type!);
        if (choice.kind === 'choice') {
          const order = `[${choice.options.map(quote).join(', ')}]`;
          const position = (value: Code) => atom(`${this.call('rank', value.text, order).text}!`);
          return binaryCode(position(a), op, position(b), 6);
        }
        if (group === 'text') {
          return { text: `${this.helper('compareText')}(${a.text}, ${b.text}) ${op} 0`, level: 6 };
        }
        return binaryCode(convert(a, left.type!), op, convert(b, right.type!), 6);
      }
    }
  }

  protected template(parts: (string | Expr)[], scope: Scope): string {
    if (parts.every((part) => typeof part === 'string')) return quote(parts.join(''));
    return `\`${parts.map((part) => (typeof part === 'string' ? templateText(part) : `\${${this.display(part, scope)}}`)).join('')}\``;
  }

  protected formatted(expr: Expr & { kind: 'as' }, scope: Scope): Code {
    // A choice as it is declared, which is how it is kept.
    if (expr.format.name === 'word') {
      const value = this.text(expr.operand, scope);
      return maybeNone(expr.operand) ? atom(`(${this.orElse(value, 'null')})`) : atom(value);
    }
    // `as "m:ss"` and `as "DD/MM/YYYY"`: as it is typed.
    if (expr.format.name.startsWith('"')) {
      const written = expr.format.name.slice(1, -1);
      const helper = written.includes('YYYY') ? 'dayAs' : 'clockAs';
      const value = this.text(expr.operand, scope);
      return maybeNone(expr.operand)
        ? this.call('lift', value, `(v) => ${this.helper(helper)}(v, ${quote(written)})`)
        : this.call(helper, value, quote(written));
    }
    const helpers: Record<string, string> = { moneyWhole: 'moneyWhole', money: 'money', percent: 'percent', decimal: 'decimal', decimal2: 'decimal2', decimal3: 'decimal3', date: 'date', time: 'time', datetime: 'dateTime', ago: 'ago', iso: 'isoDate', weekday: 'weekdayName', month: 'monthName', longDate: 'longDate', grouped: 'groupedNumber' };
    const helper = helpers[expr.format.name]!;
    const value = this.text(expr.operand, scope);
    return maybeNone(expr.operand) ? this.call('lift', value, this.helper(helper)) : this.call(helper, value);
  }

  /** A value as the person reads it: always a string, empty for `none`. */
  protected display(expr: Expr, scope: Scope): string {
    if (expr.kind === 'as' && maybeNone(expr)) return `(${this.orElse(this.text(expr, scope), "''")})`;
    if (expr.kind === 'as' || expr.kind === 'string') return this.text(expr, scope);
    const type = expr.type!;
    const list = bare(type);
    // A list of values is shown joined, each as it would be alone.
    if (list.kind === 'list') {
      const each: Expr = { kind: 'name', name: 'shown$', ref: 'var', type: list.of, span: expr.span };
      const value = this.text(expr, scope);
      const all = type.kind === 'optional' ? `(${this.orElse(value, '[]')})` : wrap(atom(value), 10);
      const gaps = list.of.kind === 'optional' ? '.filter(Boolean)' : '';
      return `${all}.map((value) => ${this.display(each, new Map(scope).set('shown$', 'value'))})${gaps}.join(', ')`;
    }
    const value = this.text(expr, scope);
    switch (bare(type).kind) {
      case 'choice':
        return this.call('words', value).text;
      case 'Money':
        return this.call('money', value).text;
      case 'Date':
        return this.call('date', value).text;
      case 'DateTime':
        return this.call('dateTime', value).text;
      case 'Bool':
        return this.call('yesNo', value).text;
      case 'Number':
        return this.call('number', value).text;
      case 'none':
        return "''";
      default:
        return type.kind === 'optional' ? this.call('show', value).text : value;
    }
  }

  // Lists

  protected itemScope(query: Query, scope: Scope): { inner: Scope; item: string } {
    const item = this.safe(query.item.name);
    return { inner: new Map(scope).set(query.item.name, item), item };
  }

  protected query(query: Query, scope: Scope): Code {
    if (query.membership) {
      return this.binary({ kind: 'binary', op: 'in', left: query.membership, right: query.source, opSpan: query.item.span, span: query.span }, scope);
    }
    const { inner, item } = this.itemScope(query, scope);
    let code = this.js(query.source, scope);
    if (maybeNone(query.source)) code = atom('(' + this.orElse(code.text, '[]') + ')');
    let where = query.where;
    const listed = query.source.type && bare(query.source.type);
    // An item that may be `none` has no field to group by.
    const equality = where && query.source.kind === 'name' && listed?.kind === 'list' && listed.of.kind === 'record' ? grouping(where, query.item.name) : undefined;
    if (equality) {
      code = this.call('matching', code.text, quote(equality.field), this.text(equality.value, scope));
      where = equality.rest.length ? equality.rest.reduce((left, right) => ({ ...(where as Expr & { kind: 'binary' }), op: 'and', left, right })) : undefined;
    }
    // Where the test leaves out `none`, what is left is said to be there.
    const kept = query.present ? `(${item}): ${item} is NonNullable<typeof ${item}>` : `(${item})`;
    if (where) code = atom(`${wrap(code, 10)}.filter(${kept} => ${this.text(where, inner)})`);
    if (query.newest) code = atom(`${wrap(code, 10)}.slice().reverse()`);
    if (query.sort.length) {
      const keys = query.sort.map((key) => `(${item}) => ${this.sortKey(key.value, inner)}`);
      const desc = query.sort.map((key) => String(key.desc));
      if (keys.length === 1) code = this.call('sortBy', code.text, keys[0]!, ...(query.sort[0]!.desc ? ['true'] : []));
      else code = this.call('sortBy', code.text, `[${keys.join(', ')}]`, `[${desc.join(', ')}]`);
    }
    // Read where the list is, not for each item of it.
    if (query.limit) code = this.call('atMost', code.text, this.text(query.limit, scope));
    if (query.map) {
      const built = this.js(query.map, inner);
      const of = query.map.type!;
      // TypeScript would widen a choice written here to any text.
      // A word written here is widened to any text on its way out of the function, whatever `satisfies` it.
      const worded = bare(of).kind === 'choice' && (query.map.kind === 'cond' || query.map.kind === 'else' || (query.map.kind === 'name' && query.map.ref === 'choice'));
      const body = worded ? `(${built.text}) as ${this.written(of)}` : this.chooses(of) ? `(${built.text}) satisfies ${this.written(of)}` : query.map.kind === 'object' ? `(${built.text})` : built.text;
      code = atom(`${wrap(code, 10)}.map((${item}) => ${body})`);
    }
    return code;
  }

  protected sortKey(expr: Expr, scope: Scope): string {
    const type = bare(expr.type!);
    const value = this.text(expr, scope);
    const present = (code: (value: string) => string) =>
      expr.type!.kind === 'optional' ? `(${this.helper('has')}(${value}) ? ${code(`${value}!`)} : null)` : code(value);
    if (type.kind === 'DateTime') return present((v) => this.call('instant', v).text);
    if (type.kind === 'Date') return present((v) => this.call('day', v).text);
    if (type.kind === 'choice') return this.call('rank', value, `[${type.options.map(quote).join(', ')}]`).text;
    if (type.kind === 'Bool') return present((v) => `Number(${v})`);
    return value;
  }
}
