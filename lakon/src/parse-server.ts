// `table`, `api` and `flow`. Every statement is read in both `api` and `flow`; the checker says which belong where.
import type { ApiDecl, Entry, Expr, FlowDecl, Name, PasswordMessages, Program, Statement } from './ast.ts';
import type { Diagnostics, Span } from './diagnostics.ts';
import { HTTP_METHODS, tokenize, type Line } from './lexer.ts';
import { Abort, Cursor, message, passwordChars, entries, expression, fieldValue, formatName, join, letValue, listOr, listValue, objectValue, project, query, startsObject, startsQuery, typeRef, RESERVED, reportChildren } from './parser.ts';

export const API_WORDS = ['allow', 'input', 'load', 'require', 'add', 'set', 'remove', 'run', 'let', 'collect', 'append', 'return'];
export const FLOW_WORDS = ['wait', 'send', 'POST', 'on', 'ask', 'for', 'load', 'add', 'set', 'remove', 'run', 'let'];
const STATEMENTS = ['allow', 'input', 'load', 'require', 'add', 'set', 'remove', 'run', 'let', 'collect', 'append', 'return', 'wait', 'send', 'POST', 'ask', 'for'];

const spanOf = (line: Line, length = line.text.length): Span => ({ file: line.file, line: line.number, column: line.offset + 1, length });

const cursor = (line: Line, diagnostics: Diagnostics): Cursor => new Cursor(tokenize(line, diagnostics), diagnostics, line);

export function parseTable(line: Line, diagnostics: Diagnostics, program: Program): void {
  const c: Cursor = cursor(line, diagnostics);
  try {
    c.next();
    const name = c.declare('a table name');
    c.expect(':', 'A table is written `table name: Type`.');
    program.tables.push({ name, type: typeRef(c) });
    c.end();
  } catch (error) {
    if (!(error instanceof Abort)) throw error;
  }
  if (line.children.length) reportChildren(line, diagnostics, '`table`');
}

export function parseApi(line: Line, diagnostics: Diagnostics, program: Program): void {
  const c: Cursor = cursor(line, diagnostics);
  let api: ApiDecl | undefined;
  try {
    const keyword = c.next();
    const method = c.word('a method such as `GET`');
    if (!HTTP_METHODS.includes(method.name)) {
      const upper = method.name.toUpperCase();
      c.diagnostics.report('syntax', method.span, `An api is written \`api GET /path\`.`, {
        expected: HTTP_METHODS,
        replace: HTTP_METHODS.includes(upper) ? upper : undefined,
        safe: true,
      });
      throw new Abort();
    }
    const path = c.peek;
    if (path.kind !== 'path') c.fail('An api needs a path that starts with `/`: `api GET /orders`.');
    c.next();
    const params: Name[] = [];
    for (const part of path.parts) {
      if ('text' in part) continue;
      const [first, end] = part.tokens;
      if (first?.kind !== 'word' || end?.kind !== 'end') c.fail('A value in an api path is a single name, such as `{id}`.', part.span);
      params.push({ name: first.value, span: first });
    }
    api = {
      file: line.file,
      span: join(keyword, path),
      method: method.name,
      path: path.value,
      pathSpan: path,
      params,
      body: [],
      broken: false,
      lost: [],
    };
    program.apis.push(api);
    c.end();
  } catch (error) {
    if (!(error instanceof Abort)) throw error;
    if (api) api.broken = true;
    else program.brokenApi = true;
  }
  if (api) api.body = block(line.children, diagnostics, api, 'api');
}

export function parseFlow(line: Line, diagnostics: Diagnostics, program: Program): void {
  const c: Cursor = cursor(line, diagnostics);
  let flow: FlowDecl | undefined;
  try {
    c.next();
    const name = c.declare('a flow name');
    flow = { file: line.file, name, params: [], body: [], broken: false, lost: [], source: sourceOf(line, diagnostics) };
    program.flows.push(flow);
    if (c.take('(')) {
      while (!c.is(')')) {
        const param: FlowDecl['params'][number] = { name: c.declare('a parameter name') };
        flow.params.push(param);
        c.expect(':', 'A parameter is written `name: Type`.');
        param.type = typeRef(c);
        if (!c.take(',')) break;
      }
      c.expect(')', 'This `(` is never closed with `)`.');
    }
    const every = c.take('every');
    if (every) {
      const time = c.is('day') || WEEKDAYS.includes(c.peek.value) ? clockTime(c) : duration(c);
      flow.every = { span: join(every, time.span), text: time.text };
    }
    c.end();
  } catch (error) {
    if (!(error instanceof Abort)) throw error;
    if (flow) flow.broken = true;
  }
  if (flow) flow.body = block(line.children, diagnostics, flow, 'flow');
}

/** What the version of a flow is made from: its words, not its spacing or comments. */
function sourceOf(line: Line, diagnostics: Diagnostics): string {
  const words = tokenize(line, diagnostics)
    .map((token) => token.value)
    .join(' ');
  return [words, ...line.children.map((child) => sourceOf(child, diagnostics))].join('\n');
}

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

/** `every day at 08:00`, or a weekday's name in place of `day`. */
function clockTime(c: Cursor): { span: Span; text: string } {
  const wanted = 'A time of day is written `every day at 08:00` or `every monday at 08:00`.';
  const day = c.next();
  c.expect('at', wanted);
  const hour = c.peek;
  if (hour.kind !== 'number' || !/^\d{1,2}$/.test(hour.value)) c.fail(wanted);
  c.next();
  c.expect(':', wanted);
  const minute = c.peek;
  if (minute.kind !== 'number' || !/^\d{2}$/.test(minute.value)) c.fail(wanted);
  c.next();
  if (Number(hour.value) > 23 || Number(minute.value) > 59) c.fail(wanted, hour);
  return { span: join(day, minute), text: `${day.value} at ${hour.value.padStart(2, '0')}:${minute.value}` };
}

function duration(c: Cursor): { span: Span; text: string; ms: number } {
  const wanted = 'A time is a number and `s`, `m`, `h` or `d`, such as `10m`.';
  const number = c.peek;
  if (number.kind !== 'number') c.fail(wanted);
  c.next();
  const unit = c.peek;
  const ms = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit.value];
  if (unit.kind !== 'word' || ms === undefined) c.fail(wanted);
  c.next();
  const amount = Number(number.value);
  if (!Number.isInteger(amount) || amount < 1) c.fail('A time is a whole number of at least 1.', number);
  return { span: join(number, unit), text: `${amount}${unit.value}`, ms: amount * ms };
}

const FORMATS = ['money', 'percent', 'decimal', 'date', 'time', 'datetime', 'ago', 'iso'];

/** What the server itself says for these, so a `require` without a message says the same. */
const REFUSED: Record<number, string> = { 400: 'Invalid input', 403: 'You may not do this', 404: 'Not found', 409: 'Conflict' };

/** `castOf`, put back where it reads: `x in list where c as T` is the list `as T`. */
function hoisted(expr: Expr): Expr {
  const { value, cast } = castOf(expr);
  return cast ? { kind: 'as', operand: value, format: cast, span: join(value.span, cast.span) } : expr;
}

/**
 * `value as Type` in a reply projects rather than formats. It applies to the whole value, though the
 * parser met it at the end of a list's `where` or last `sort` key.
 */
function castOf(expr: Expr): { value: Expr; cast?: Name } {
  if (expr.kind === 'as' && /^[A-Z]/.test(expr.format.name) && !FORMATS.includes(expr.format.name)) return { value: expr.operand, cast: expr.format };
  if (expr.kind === 'query') {
    const last = expr.sort.at(-1);
    const inner = expr.map ? castOf(expr.map) : last ? castOf(last.value) : expr.where && castOf(expr.where);
    if (inner?.cast) {
      if (expr.map) expr.map = inner.value;
      else if (last) last.value = inner.value;
      else expr.where = inner.value;
      return { value: expr, cast: inner.cast };
    }
  }
  return { value: expr };
}

interface Owner {
  broken: boolean;
  lost: string[];
}

function block(lines: Line[], diagnostics: Diagnostics, owner: Owner, context: 'api' | 'flow'): Statement[] {
  const result: Statement[] = [];
  const items = new Map<string, string>();
  let branch = false;
  for (const line of lines) {
    const word = /^\w*/.exec(line.text)![0];
    if (context === 'api' && line.text === 'here') {
      // Inputs are collected before statements. Use the same position and
      // registration checks as an inline Password declaration ending in here.
      const passwords = result.filter(s => s.kind === 'input' && s.type?.kind === 'named' && s.type.name === 'Password');
      const input = passwords[0];
      if (line.children.length || passwords.length !== 1 || input?.kind !== 'input' || input.passwordFirst || input.passwordHere) {
        report(line, diagnostics, owner, 'Write `input password: Password min 10 here` once at the check, without `first` or nested lines.');
      } else {
        input.passwordHere = { name: 'here', span: spanOf(line, 4) };
        result.splice(result.indexOf(input), 1);
        result.push(input);
      }
      branch = false;
      continue;
    }
    if (word === 'on') {
      onFail(line, diagnostics, owner, result.at(-1), context);
      branch = false;
      continue;
    }
    // The lines of a `try` are read as if they stood on their own.
    if (word === 'try') {
      report(line, diagnostics, owner, 'There is no `try`. A failed step stops with an error; in a flow, `on fail -> ...` under `send` or `POST` handles it.');
      result.push(...block(line.children, diagnostics, owner, context));
      branch = true;
      continue;
    }
    if (branch && /^(catch|except|finally|else|elif|\})/.test(line.text)) {
      skip(line, owner);
      continue;
    }
    const foreign = foreignStatement(line.text, context);
    if (foreign) {
      report(line, diagnostics, owner, foreign);
      skip(line, owner);
      branch = /^(if|else|elif|switch)\b/.test(line.text);
      continue;
    }
    branch = false;
    const parsed = statement(line, diagnostics, owner, context, items);
    if (parsed?.kind === 'let' && parsed.value.kind === 'query' && !parsed.value.map) {
      items.set(parsed.name.name, parsed.value.item.name);
    }
    if (parsed) result.push(parsed);
  }
  return result;
}

function report(line: Line, diagnostics: Diagnostics, owner: Owner, message: string): void {
  // `const x = ...` is `let x = ...`.
  const declared = /^(const|var)\s+[A-Za-z_]\w*\s*=(?!=)/.exec(line.text)?.[1];
  owner.broken = true;
  const length = /^[\w.]*/.exec(line.text)![0].length || line.text.length;
  diagnostics.report('foreign-syntax', spanOf(line, length), message, declared ? { replace: 'let', safe: true } : {});
}

/** Remembers what skipped lines would have declared, so that reading it later is not a second error. */
function skip(line: Line, owner: Owner): void {
  const name = /^(?:(?:const|var|let|load|add|input)\s+)?([A-Za-z_]\w*)\s*(?::|=(?!=))/.exec(line.text)?.[1];
  if (name) owner.lost.push(name);
  for (const child of line.children) skip(child, owner);
}

/** A helpful message for a line written as in another language, or nothing. */
function foreignStatement(text: string, context: 'api' | 'flow'): string | undefined {
  const guard = context === 'api' ? '`require cond else "Message"`, or `when cond` at the end of a line' : '`when cond` at the end of a line';
  if (/^(if|else|elif|switch)\b/.test(text)) return `There are no \`if\` statements. Use ${guard}.`;
  if (/^(catch|except|finally)\b/.test(text)) return 'There is no `try`. A failed step stops with an error.';
  if (/\bres\.(json|send|status)\b|\bresponse\.(json|send|status)\b/.test(text)) {
    return 'There is no `res`. Write `return value` to reply, and `require cond else "Message"` to refuse.';
  }
  if (/^(SELECT|INSERT|UPDATE|DELETE\s+FROM)\b/i.test(text) || /^\w+\s*=\s*(SELECT)\b/i.test(text)) {
    return 'There is no SQL. Read with `x in table where ...`; change data with `add`, `set` and `remove`.';
  }
  if (/\bdb\.\w+/.test(text)) return 'There is no `db`. A table is a list: `o in orders where ...`; change it with `add`, `set` and `remove`.';
  if (/^await\b/.test(text)) return 'There is no `await`: steps run one after another. Remove it and write the step itself.';
  if (/^(const|var)\b/.test(text)) return 'Write `let name = value`, not `const`.';
  if (/^throw\b/.test(text)) return 'There is no `throw`. Write `require cond else "Message"`.';
  if (/^(function|async|export|import)\b/.test(text)) return 'This is not JavaScript. A statement is one line, such as `load order: Order = id`.';
  const gone = /^delete\s+(\w+)/.exec(text)?.[1];
  if (gone && gone.toLowerCase() !== 'from') return `Write \`remove ${gone}\`.`;
  const fail = /^(?:fail|reject|abort|error)\s+("[^"]*")(?:\s+when\s+([^#]*?))?\s*(?:#.*)?$/.exec(text);
  if (fail && context === 'api') return `To refuse, write \`require ${fail[2] ? `not (${fail[2]})` : 'false'} else ${fail[1]}\`.`;
  if (/^(update|delete|insert|create|save)\b/.test(text)) return 'Change data with `add x: Type = {...}`, `set x.field = value` and `remove x`.';
  return undefined;
}

function onFail(line: Line, diagnostics: Diagnostics, owner: Owner, previous: Statement | undefined, context: 'api' | 'flow'): void {
  const c: Cursor = cursor(line, diagnostics);
  try {
    const on = c.next();
    const fail = c.peek;
    c.expect('fail', 'Written `on fail -> step`, under the step it covers.');
    c.expect('->', '`on fail` is written `on fail -> step`.');
    const steps: Statement[] = [];
    do steps.push(read(c, diagnostics, line));
    while (c.take('then'));
    c.end();
    if (!previous) c.fail('`on fail` goes under the step it covers.', join(on, fail));
    if (previous.onFail) c.fail('This step already has an `on fail`. Join two steps with `then`.', join(on, fail));
    previous.onFail = { span: join(on, fail), steps };
  } catch (error) {
    if (!(error instanceof Abort)) throw error;
    owner.broken = true;
  }
  if (line.children.length) reportChildren(line, diagnostics, '`on fail`');
}

function statement(line: Line, diagnostics: Diagnostics, owner: Owner, context: 'api' | 'flow', items: ReadonlyMap<string, string>): Statement | undefined {
  const c: Cursor = cursor(line, diagnostics);
  let result: Statement | undefined;
  try {
    const first = c.peek;
    if (first.kind !== 'word' || !STATEMENTS.includes(first.value)) {
      const words = context === 'api' ? API_WORDS : FLOW_WORDS;
      diagnostics.unknown('unknown-keyword', first, `\`${first.value}\` is not a statement.`, first.value, words);
      throw new Abort();
    }
    result = read(c, diagnostics, line, items);
    c.end();
  } catch (error) {
    if (!(error instanceof Abort)) throw error;
    owner.broken = true;
    skip(line, owner);
    result = undefined;
  }
  if (result?.kind === 'for' && !result.bulk) result.body = block(line.children, diagnostics, owner, context);
  else if (line.children.length) reportChildren(line, diagnostics, `\`${result?.kind === 'for' ? 'remove' : (result?.kind ?? 'This statement')}\``);
  return result;
}

/** One statement, with its `when` and `retry`. */
function read(c: Cursor, diagnostics: Diagnostics, line: Line, items?: ReadonlyMap<string, string>): Statement {
  const keyword = c.word('a statement');
  if (items) c.listItems = items;
  const result = bare(c, diagnostics, keyword, line);
  for (;;) {
    const retry = c.is('retry') ? c.next() : undefined;
    if (retry) {
      const count = c.peek;
      if (count.kind !== 'number' || !/^\d+$/.test(count.value) || Number(count.value) > 100) c.fail('`retry` needs a whole number up to 100, such as `retry 3`.');
      c.next();
      result.retry = { span: join(retry, count), value: Number(count.value) };
    } else if (!result.when && c.take('when')) result.when = expression(c);
    else break;
  }
  result.span = join(keyword.span, c.tokens[c.mark() - 1]!);
  return result;
}

function bare(c: Cursor, diagnostics: Diagnostics, keyword: Name, line: Line): Statement {
  const span = keyword.span;
  switch (keyword.name) {
    case 'allow': {
      const roles = [c.word('a role, `signedIn` or `anyone`')];
      while (c.take(',')) roles.push(c.word('a role'));
      return { kind: 'allow', span, roles };
    }
    case 'input': {
      const result: Statement = { kind: 'input', span, name: c.declare('an input name', true) };
      c.expect(':', 'An input is written `input name: Type`.');
      result.type = typeRef(c);
      let last: keyof PasswordMessages | undefined = 'label';
      while (!c.done) {
        if (c.comma()) continue;
        if (c.take('=')) {
          last = undefined;
          result.fallback = expression(c);
          continue;
        }
        if (c.is('else')) {
          const word = c.next();
          if (result.type.kind === 'named' && result.type.name === 'Password') {
            if (!last) c.fail('Put the Password message after its rule, as in `min 10 else "Too short."`.', word);
            message(c, result, last, word);
            continue;
          }
          c.fail(`An \`input\` has no message of its own. Write it on the form's \`field\`, after the label: \`"Label" else "..."\`; or here as \`require cond else "..."\`.`, word);
        }
        const rule = c.word('`min`, `max` or `=`');
        // Ordering keeps the last explicit check, never an implicit input label.
        last = ['here', 'first', 'last'].includes(rule.name) && last !== 'label' ? last
          : rule.name === 'min' || rule.name === 'max' || rule.name === 'noSpaces' || rule.name === 'required'
          ? rule.name : rule.name === 'ascii' || rule.name === 'alnum' ? 'passwordChars' : undefined;
        // In `max 30 = 0` the `=` starts the default.
        c.equalsEnds = true;
        if (rule.name === 'min') result.min = { name: rule, value: expression(c) };
        else if (rule.name === 'max') result.max = { name: rule, value: expression(c) };
        else if (rule.name === 'exact') {
          if (result.exact || result.type.kind !== 'named' || result.type.name !== 'Text') {
            c.fail('Write `input code: Text exact` to keep spaces around text, or remove `exact`.');
          }
          result.exact = rule;
        } else if (rule.name === 'ascii' || rule.name === 'alnum') {
          passwordChars(c, rule, result);
        } else if (rule.name === 'noSpaces') {
          if (result.noSpaces || result.type.kind !== 'named' || result.type.name !== 'Password') {
            c.fail('Write `input password: Password min 10 noSpaces` or remove `noSpaces`.', rule.span);
          }
          result.noSpaces = rule;
        } else if (rule.name === 'here' || (rule.name === 'first' && result.passwordHere)) {
          if (result.passwordHere || result.passwordFirst || result.type.kind !== 'named' || result.type.name !== 'Password') {
            c.fail('Use `input password: Password min 10 here` once without `first`.', rule.span);
          }
          result.passwordHere = rule;
        } else if (rule.name === 'first' || rule.name === 'last') {
          if (result.passwordFirst || result.passwordLast || result.type.kind !== 'named' || result.type.name !== 'Password') {
            c.fail('Choose one order on a Password input, as in `input password: Password min 10 first` or `input password: Password min 10 last`.', rule.span);
          }
          if (rule.name === 'first') result.passwordFirst = rule;
          else result.passwordLast = rule;
        } else if (rule.name === 'whole') {
          result.whole = rule;
          if (!result.type.optional && c.take('?')) result.type.optional = true;
        } else if (rule.name === 'required') {
          // What every input without a `?` already is.
          if (result.type.optional) c.diagnostics.report('foreign-syntax', rule.span, 'A type ending in `?` may be left out: take `required` or the `?` away.');
        } else {
          diagnostics.unknown('unknown-keyword', rule.span, `\`${rule.name}\` is not an input rule.`, rule.name, ['min', 'max', 'whole', 'exact', 'noSpaces', 'ascii', 'alnum', 'first', 'last']);
          throw new Abort();
        }
        c.equalsEnds = false;
      }
      return result;
    }
    case 'load':
    case 'add': {
      const shape = keyword.name === 'load' ? '`load name: Type = id`' : '`add name: Type = {field: value}`';
      const name = c.declare('a name for the item');
      if (keyword.name === 'add' && /^[A-Z]/.test(name.name) && c.is('=')) {
        const made = name.name.charAt(0).toLowerCase() + name.name.slice(1);
        c.fail(`An \`add\` names the item and its type: \`add ${made}: ${name.name} = ...\`.`, name.span);
      }
      c.expect(':', `Written ${shape}.`);
      const type = typeRef(c);
      c.expect('=', `Written ${shape}.`);
      if (keyword.name === 'load') return { kind: 'load', span, name, type, id: expression(c) };
      if (!c.is('{')) c.fail(`Written ${shape}.`);
      return { kind: 'add', span, name, type, fields: entries(c, 'A field', fieldValue) };
    }
    case 'require': {
      const condition = expression(c);
      const when = c.take('when') ? expression(c) : undefined;
      c.expect('else', '`require` is written `require cond else "Message"`.');
      const status = c.peek.kind === 'number' ? { value: Number(c.peek.value), span: c.next() } : undefined;
      // Only a complete numeric refusal can omit its message.
      const usual = status && Object.hasOwn(REFUSED, status.value) && (c.done || c.is('when')) ? REFUSED[status.value] : undefined;
      if (!usual && c.peek.kind !== 'string') c.fail('`require` needs a message in quotes after `else`. Write `require valid else "Check the value"` or give just a status (400, 403, 404 or 409).');
      const message: Expr = usual ? { kind: 'string', parts: [usual], span: status!.span } : expression(c);
      if (/^\d+$/.test(c.peek.value)) c.fail('The status goes before the message: `require cond else 400 "Message"`.');
      return { kind: 'require', span, condition, message, ...(status && { status }), ...(when && { when }) };
    }
    case 'set': {
      const wanted = '`set` changes one field of an item: `set order.status = shipped`.';
      const target = c.word('an item name after `set`');
      if (!c.take('.')) c.fail(wanted, target.span);
      const field = c.word('a field name');
      if (c.is('.')) c.fail('`set` changes a field of the item itself, not of a value inside it.', field.span);
      c.expect('=', wanted);
      const value = c.is('{') && startsObject(c) ? objectValue(c) : listValue(c);
      if (c.is(',') && c.ahead(1).kind === 'word') {
        const rest = c.source(c.ahead(1), c.tokens.at(-2)!).replace(/,\s*(?=\w+\.\w+\s*=)/g, ' / set ');
        c.fail(`One field per line. On the next line: \`set ${rest.includes('.') ? rest : `${target.name}.${rest}`}\`.`);
      }
      return { kind: 'set', span, target, field, value };
    }
    case 'remove': {
      // `remove m in movements where ...` removes every match.
      if (startsQuery(c)) {
        const matches = query(c);
        return { kind: 'for', span, query: matches, body: [{ kind: 'remove', span, target: matches.item }], bulk: true };
      }
      const target = c.word('an item name after `remove`');
      if (c.is('where')) c.fail(`To remove every match, write \`remove x in ${target.name} where ...\`; to remove one item, write its name alone.`);
      return { kind: 'remove', span, target };
    }
    case 'run': {
      const flow = c.word('a flow name after `run`');
      const args: Expr[] = [];
      if (c.take('(')) {
        while (!c.is(')')) {
          args.push(expression(c));
          if (!c.take(',')) break;
        }
        c.expect(')', 'This `(` is never closed with `)`.');
      }
      return { kind: 'run', span, flow, args };
    }
    case 'collect': {
      const name = c.declare('a list name after `collect`');
      c.expect(':', 'Declare a local list with `collect chosen: [Number]`.');
      return { kind: 'collect', span, name, type: typeRef(c) };
    }
    case 'append': {
      const target = c.word('a list name after `append`');
      c.expect('=', 'Add one value with `append chosen = 1`.');
      return { kind: 'append', span, target, value: hoisted(project(c, letValue(c))) };
    }
    case 'let': {
      const name = c.declare('a name after `let`');
      c.expect('=', '`let` is written `let name = value`.');
      return { kind: 'let', span, name, value: hoisted(project(c, letValue(c))) };
    }
    case 'return': {
      if (c.done || c.is('when')) return { kind: 'return', span };
      // `as Type` after a value `expression` did not read it from: an object, or a list built with `:`.
      const typed = (value: Expr): { value: Expr; cast?: Name } => (c.take('as') ? { value, cast: formatName(c, 'a type') } : castOf(value));
      if (!c.is('{')) return { kind: 'return', span, ...typed(project(c, listOr(c))) };
      const field = (inner: Cursor): Expr => {
        const value = fieldValue(inner);
        // Read by `castOf` below.
        const word = inner.take('as');
        return word ? { kind: 'as', operand: value, format: formatName(inner, 'a type'), span: join(value.span, word) } : value;
      };
      const start = c.mark();
      const open = c.peek;
      const written = entries(c, 'A field', field);
      if (c.is('if')) {
        c.reset(start);
        return { kind: 'return', span, ...typed(objectValue(c)) };
      }
      const close = c.tokens[c.mark() - 1]!;
      // The whole object `as Type`.
      if (c.take('as')) return { kind: 'return', span, value: { kind: 'object', entries: written, span: join(open, close) }, cast: formatName(c, 'a type') };
      const fields: Entry[] = written.map(({ value, ...entry }) => ({ ...entry, ...castOf(value) }));
      return { kind: 'return', span, fields };
    }
    case 'wait': {
      const time = duration(c);
      return { kind: 'wait', span, ms: time.ms, text: time.text };
    }
    case 'send': {
      const wanted = 'Written `send email to address "Subject" "Body"`.';
      c.expect('email', wanted);
      c.expect('to', wanted);
      const to = expression(c);
      if (c.peek.kind !== 'string') c.fail(wanted);
      const subject = expression(c);
      if (c.peek.kind !== 'string') c.fail(wanted);
      return { kind: 'send', span, to, subject, body: expression(c) };
    }
    case 'POST': {
      if (c.peek.kind === 'path') c.fail('A flow calls another service by its full address in quotes: `POST "https://..." {...}`. To change data here, use `add`, `set` or `run`.');
      if (c.peek.kind !== 'string') c.fail('Written `POST "https://..." {field: value}`.');
      const url = expression(c);
      return { kind: 'post', span, url, body: c.is('{') ? entries(c, 'A body field', listValue) : [] };
    }
    case 'ask': {
      const role = c.word('a role after `ask`');
      if (c.peek.kind !== 'string') c.fail('`ask` is written `ask role "Question?"`.');
      return { kind: 'ask', span, role, question: expression(c) };
    }
    case 'for':
      return { kind: 'for', span, query: query(c), body: [] };
    default:
      if (RESERVED.has(keyword.name)) c.fail(`\`${keyword.name}\` cannot start a statement.`, span);
      diagnostics.unknown('unknown-keyword', span, `\`${keyword.name}\` is not a statement.`, keyword.name, STATEMENTS);
      throw new Abort();
  }
}
