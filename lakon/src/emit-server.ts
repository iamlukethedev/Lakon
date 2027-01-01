// `table`, `api` and `flow` as a Node server on the Lakon runtime.
import { createHash } from 'node:crypto';

import type { Expr, Statement, FieldRules } from './ast.ts';
import type { Checked } from './checker.ts';
import type { ApiTypes, FlowTypes, InputTypes } from './check-server.ts';
import { MARKER, SERVER_PHOTO, tsType, typeIdent } from './emit.ts';
import { atom, ExprEmitter, property, quote, wrap, type Code, type Scope } from './emit-expr.ts';
import { bare, type Type } from './types.ts';
import { namesRead } from './walk.ts';
import { expressions, live, namesUsed } from './walk-server.ts';

const FORMATTERS = ['money', 'moneyWhole', 'percent', 'decimal', 'decimal2', 'decimal3', 'date', 'time', 'dateTime', 'ago'];

/** Names generated code already uses, so a Lakon name never shadows them. */
const TAKEN = new Set(
  [
    'arguments as async await break case catch class const continue debugger default delete do else enum eval export extends false finally for function',
    'if implements import in instanceof interface let new null of package private protected public return static super switch this throw true try typeof',
    'undefined var void while with yield NaN Infinity String Number Boolean Object Array Math Date JSON Promise Intl Set Map process structuredClone',
    'ctx data vars env step row tables flows types routes config t table route flow serve',
    'has eq oneOf contains beginsWith finishesWith flatOf pluralOf compareText compareNumbers now today day instant dayOrNone instantOrNone rank sortBy matching atMost sum words choices show number yesNo blankable finite path',
    'toNumber toDate dayOf chosen isNumber minNumber maxNumber minLength minDay maxDay money percent time dateTime ago',
    'shiftDays shiftTime roundOrNone roundTo rangeOf datesOf maybe floorOf ceilOf sqrtOf lift lift2 uniqueOf dayOfWeek yearOf monthOf hourOf minuteOf lowerCase validEmail onlyLetters onlyDigits readInteger splitText joinText isoDate weekdayName monthName longDate groupedNumber textLength shiftMonths decimal decimal2 decimal3 caller located HttpError addUserCommand NewRow Row Flow Config Route',
    'avg lowest highest first randomInt randomItem divide decimalAdd decimalSubtract cents whole days hours pick only momentOf minTime maxTime',
  ]
    .join(' ')
    .split(' '),
);
/** Field names every object already has, which TypeScript holds against an object written without them. */
const INHERITED = new Set(Object.getOwnPropertyNames(Object.prototype));
const safe = (name: string) => (TAKEN.has(name) ? `${name}$` : name);
const indent = (text: string) => text.replace(/^(?=.)/gm, '  ');
const block = (lines: string[]) => lines.map(indent).join('\n');
const object = (entries: string[]): string => {
  if (!entries.length) return '{}';
  const line = `{ ${entries.join(', ')} }`;
  return line.length <= 110 && !line.includes('\n') ? line : `{\n${block(entries.map((entry) => `${entry},`))}\n}`;
};
const entry = (key: string, value: string) => (key === value ? key : `${property(key)}: ${value}`);

class ServerEmitter extends ExprEmitter {
  private checked: Checked;
  protected override photoType = SERVER_PHOTO;
  private context: 'api' | 'flow' | 'bound' = 'api';
  readonly pure = new Set<string>();
  readonly format = new Set<string>();

  constructor(checked: Checked) {
    super();
    this.checked = checked;
  }

  protected helper(name: string): string {
    (FORMATTERS.includes(name) ? this.format : this.pure).add(name);
    return name;
  }

  protected clock(name: 'now' | 'today'): Code {
    return atom(`${{ api: 'ctx', flow: 'data', bound: 'env' }[this.context]}.${name}`);
  }

  protected safe(name: string): string {
    return safe(name);
  }

  /** Set when an api reads more of the caller than the sign-in says. */
  private caller = false;

  protected raw(expr: Expr, scope: Scope): Code {
    // A flow can store a computed record inside a list. Give its optional
    // fields the same null for a missing value as a top-level flow variable.
    if (this.context === 'flow' && expr.kind === 'object' && expr.entries.some(({ value }) => value.type?.kind === 'optional')) {
      return atom(object(expr.entries.map(({ name, value }) => entry(name.name, this.value(value, scope)))));
    }
    // `user.name` and the like are read from the caller's row.
    const owner = expr.kind === 'member' && expr.object.type?.kind === 'record' ? expr.object.type.name : undefined;
    // The runtime exposes a string. The app declaration restricts it to its role choices.
    if (expr.kind === 'member' && (owner === '(user)' || owner === '(anyone)') && expr.member.name === 'role') {
      return atom(`(${super.raw(expr, scope).text} as ${this.written(expr.type!)})`);
    }
    if (expr.kind === 'member' && (owner === '(user)' || owner === '(anyone)') && expr.member.name !== 'id' && expr.member.name !== 'role') {
      this.caller = true;
      return atom(owner === '(anyone)' ? `(caller?.${expr.member.name} ?? null)` : `caller.${expr.member.name}`);
    }
    return super.raw(expr, scope);
  }

  /** `as Type` written inside a value, rather than on the whole of a `return`. */
  protected formatted(expr: Expr & { kind: 'as' }, scope: Scope): Code {
    if (!this.checked.server.casts.has(expr.operand)) return super.formatted(expr, scope);
    this.current = scope;
    return atom(this.projected(expr.operand, this.value(expr.operand, scope)));
  }

  // Types

  protected fieldsOf(record: string): Map<string, Type> {
    return this.checked.hidden.get(record)!;
  }

  protected named(record: string): string {
    return this.serverType({ kind: 'record', name: record });
  }

  protected override writtenField(type: Type): string {
    // Computed fields above are always present, just like fields read from storage.
    if (this.context === 'flow' && type.kind === 'optional') return `(${this.written(type.of)} | null)`;
    return super.writtenField(type);
  }

  private serverType = (type: Type): string =>
    tsType(type, (record) => {
      if (record.startsWith('{')) return this.written({ kind: 'record', name: record });
      const table = [...this.checked.server.tables].find(([, name]) => name === record)?.[0];
      return table ? `Row<typeof tables.${safe(table)}>` : `types.${typeIdent(record)}`;
    }, SERVER_PHOTO);

  /** The limits of parts of the input being written, by path; `at` is the path of `type`. */
  private schema(type: Type, within?: InputTypes['within'], at: string[] = []): string {
    switch (type.kind) {
      case 'optional':
        return `${this.schema(type.of, within, at)}.optional()`;
      case 'Photo':
        return type.public ? 't.photo().public()' : 't.photo()';
      case 'choice':
        return `t.choice(${type.options.map(quote).join(', ')})`;
      case 'list': {
        const item = [...at, '[]'];
        return `t.list(${this.schema(type.of, within, item)}${this.limits(within?.get(item.join('.')))})`;
      }
      case 'record':
        return `t.object(${this.shape(type.name, false, within, at)})`;
      case 'DateTime':
        return 't.dateTime()';
      // A limit on money is said in the app's money.
      case 'Money': {
        const currency = this.checked.app?.currency;
        return currency && currency !== 'GBP' ? `t.money(${quote(currency)})` : 't.money()';
      }
      case 'error':
      case 'none':
        return 't.text().optional()';
      default:
        return `t.${type.kind.toLowerCase()}()`;
    }
  }

  private limits(rules: { min?: Expr; max?: Expr; whole?: boolean } | undefined): string {
    if (!rules) return '';
    const context = this.context;
    this.context = 'bound';
    const code = (['min', 'max'] as const).map((side) => (rules[side] ? `.${side}(${this.bound(rules[side], new Map())})` : '')).join('');
    this.context = context;
    return code + (rules.whole ? '.whole()' : '');
  }

  private shape(record: string, stored: boolean, within?: InputTypes['within'], at: string[] = [], limited = false): string {
    const fields = [...this.checked.records.get(record)!].filter(([name]) => !stored || name !== 'id');
    const rules = stored && !limited ? undefined : this.checked.rules.get(record);
    return object(fields.map(([name, type]) => `${property(name)}: ${this.schema(type, within, [...at, name])}${this.typeRules(rules?.get(name))}${this.limits(within?.get([...at, name].join('.')))}`));
  }

  /** `.max(60)` and the like, for a type field that is read from a request. */
  private typeRules(rules: FieldRules | undefined): string {
    if (!rules) return '';
    const context = this.context;
    this.context = 'bound';
    const bounds = (['min', 'max'] as const).map((side) => (rules[side] ? `.${side}(${this.bound(rules[side].value, new Map())})` : ''));
    this.context = context;
    return `${bounds.join('')}${rules.whole ? '.whole()' : ''}`;
  }

  tables(): string {
    const names = [...this.checked.server.tables];
    const lines = names.map(([table, record]) => {
      const limited = [...(this.checked.rules.get(record)?.keys() ?? [])].some((field) => field !== 'id');
      return `export const ${safe(table)} = table(${quote(table)}, ${this.shape(record, true)}${limited ? `, ${this.shape(record, true, undefined, [], true)}` : ''});`;
    });
    const imports = names.length ? `t, table, type Config` : 'type Config';
    return `import { ${imports} } from './runtime/index.ts';\n\n${lines.join('\n\n')}${lines.length ? '\n\n' : ''}export const tables: NonNullable<Config['tables']> = [${names.map(([table]) => safe(table)).join(', ')}];\n`;
  }

  // Shared by handlers and flow steps

  private scope(): Scope {
    const owner = this.context === 'api' ? 'ctx' : 'data';
    return new Map([...this.checked.server.tables.keys()].map((table) => [table, `${owner}.list(tables.${safe(table)})`]));
  }

  private table(statement: Statement): string {
    return `tables.${safe(this.checked.server.tableOf.get(statement)!)}`;
  }

  private value(expr: Expr, scope: Scope): string {
    const code = this.js(expr, scope);
    const type = expr.type?.kind;
    return type === 'optional' ? this.orElse(code.text, 'null') : code.text;
  }

  /** `file:line` from the folder the sources share, so the output does not depend on where it was built. */
  private where({ file, line }: { file: string; line: number }): string {
    const { apis, flows } = this.checked.server;
    const folders = [...apis, ...flows.values()].map(({ decl }) => decl.file.split(/[\\/]/).slice(0, -1));
    let shared = 0;
    while (folders[0]![shared] !== undefined && folders.every((folder) => folder[shared] === folders[0]![shared])) shared++;
    return `${file.split(/[\\/]/).slice(shared).join('/')}:${line}`;
  }

  /** `code`, with only the fields an `as Type` keeps. */
  private projected(expr: Expr, code: string): string {
    const keys = this.checked.server.casts.get(expr);
    if (!keys) return code;
    // Said to be of the type it is written `as`. Left to TypeScript, lists cast from different values would each
    // have their own types, a `none` in one and a choice in another, and could not then be joined.
    const target = this.checked.server.castTo.get(expr)!;
    const to = this.serverType({ kind: 'record', name: target });
    // A table row already has every field, with null for missing values. Keep that
    // stronger type when picking its fields so the result can itself be stored.
    const source = bare(expr.type!);
    const item = source.kind === 'list' ? source.of : source;
    const stored = item.kind === 'record' && [...this.checked.server.tables.values()].includes(item.name);
    const shape = stored && keys.some(key => this.checked.records.get(target)!.get(key)!.kind === 'optional') ? `Required<${to}>` : to;
    const pick = (value: string) => `${this.helper('pick')}(${value}, [${keys.map(quote).join(', ')}]) as ${shape}`;
    if (source.kind !== 'list') return `(${pick(code)}${expr.type!.kind === 'optional' ? ' | null | undefined' : ''})`;
    const each = `.map((row) => ${pick('row')})`;
    return expr.type!.kind === 'optional' ? `${wrap(atom(code), 10)}?${each} ?? null` : `${wrap(this.js(expr, this.current), 10)}${each}`;
  }

  private current: Scope = new Map();

  private test(expr: Expr, scope: Scope): string {
    return this.text(expr, scope);
  }

  private not(expr: Expr, scope: Scope): string {
    return `!${wrap(this.js(expr, scope), 9)}`;
  }

  private addCall(statement: Statement & { kind: 'add' }, owner: string, scope: Scope): string {
    // The password is no field of the row: it goes beside it, to the runtime alone.
    const users = this.checked.app?.users;
    const secret = users?.password && users.table === this.checked.server.tableOf.get(statement) ? statement.fields.find((field) => field.name.name === users.password) : undefined;
    const fields = statement.fields.filter((field) => field !== secret).map(({ name, value }) => entry(name.name, this.text(value, scope)));
    if (users?.defaultMember && users.table === this.checked.server.tableOf.get(statement) && !statement.fields.some((field) => field.name.name === 'role')) {
      fields.push("role: 'member'");
    }
    return `${owner}.add(${this.table(statement)}, ${object([...fields, ...this.unset(statement)])}${secret ? `, ${this.text(secret.value, scope)}` : ''})`;
  }

  private fieldNames(statement: Statement): string[] {
    const record = this.checked.server.tables.get(this.checked.server.tableOf.get(statement)!)!;
    return [...this.checked.records.get(record)!.keys()];
  }

  /** The `none` of each inherited name an `add` leaves out. */
  private unset(statement: Statement & { kind: 'add' }): string[] {
    const given = new Set(statement.fields.map((field) => field.name.name));
    return this.fieldNames(statement).filter((name) => INHERITED.has(name) && !given.has(name)).map((name) => `${property(name)}: null`);
  }

  private patch(statement: Statement & { kind: 'set' }, scope: Scope): string {
    const name = statement.field.name;
    const value = this.text(statement.value, scope);
    if (!this.fieldNames(statement).some((field) => INHERITED.has(field))) return object([entry(name, value)]);
    return `${this.helper('only')}<Row<typeof ${this.table(statement)}>, ${quote(name)}>(${quote(name)}, ${value})`;
  }

  /** The call for `set`, `remove` or `run`. */
  private change(statement: Statement & { kind: 'set' | 'remove' | 'run' }, owner: string, scope: Scope): string {
    const item = statement.kind === 'run' ? '' : `${scope.get(statement.target.name)!}${this.checked.server.maybe.has(statement) ? '!' : ''}`;
    switch (statement.kind) {
      case 'set':
        return `${owner}.set(${this.table(statement)}, ${item}, ${this.patch(statement, scope)})`;
      case 'remove':
        return `${owner}.remove(${this.table(statement)}, ${item})`;
      case 'run': {
        const flow = this.checked.server.flows.get(statement.flow.name)!;
        const params = [...flow.params.keys()];
        const args = statement.args.map((arg, i) => entry(params[i]!, this.value(arg, scope)));
        const name = safe(statement.flow.name);
        return `${owner}.run(${this.context === 'api' ? `flows.${name}` : name}, ${object(args)})`;
      }
    }
  }

  // APIs

  private listChecks = new Map<Statement, { name: string; minimum: number }[]>();

  private input(api: ApiTypes, statement: Statement & { kind: 'input' }): string {
    const info = api.inputs.get(statement.name.name)!;
    if (info.type.kind === 'Password') {
      const limits = [];
      if (info.min?.kind === 'number') limits.push(`minimum: ${Number(info.min.value)}`);
      if (info.max?.kind === 'number') limits.push(`maximum: ${Number(info.max.value)}`);
      if (info.noSpaces) limits.push('noSpaces: true');
      if (info.passwordChars !== undefined) limits.push(`passwordChars: ${info.passwordChars === true ? 'true' : quote(info.passwordChars)}`);
      if (info.passwordMessages) {
        const messages = { ...info.passwordMessages };
        if (info.passwordLast && !messages.required && !messages.label && messages.min) messages.required = messages.min;
        limits.push(`passwordMessages: ${object(Object.entries(messages).map(([key, text]) => `${key}: ${quote(text)}`))}`);
      }
      if (limits.length) return `${property(statement.name.name)}: t.password({ ${limits.join(', ')} })`;
    }
    let code = this.schema(info.type, info.within);
    this.context = 'bound';
    const fallback = statement.fallback;
    if (fallback && !(fallback.kind === 'name' && fallback.name === 'none')) code += `.default(${this.bound(fallback, new Map())})`;
    for (const side of ['min', 'max'] as const) {
      // The input's own rule, or one it has from the type field it is stored in.
      if (side === 'min' && info.minAt) {
        const { write, minimum } = info.minAt;
        const checks = this.listChecks.get(write) ?? [];
        checks.push({ name: statement.name.name, minimum });
        this.listChecks.set(write, checks);
        continue;
      }
      const rule = info[side];
      if (!rule) continue;
      const others: Scope = new Map(
        [...api.inputs].map(([name, other]) => [name, `(env.values.${name} as ${this.serverType(bare(other.type))})`]),
      );
      code += `.${side}(${this.bound(rule, others)})`;
    }
    if (info.exact) code += '.exact()';
    if (info.whole) code += '.whole()';
    if (!fallback && info.type.kind === 'list' && (api.decl.method === 'GET' || api.decl.method === 'DELETE')) code += '.default([])';
    this.context = 'api';
    return `${property(statement.name.name)}: ${code}`;
  }

  private bound(expr: Expr, scope: Scope): string {
    const code = this.text(expr, scope);
    return /\benv\./.test(code) ? `(env) => ${code}` : code;
  }

  /** For each name of the api being written, the inputs its value comes from. */
  private behind = new Map<string, string[]>();

  private inputsBehind(expr: Expr): string[] {
    return [...new Set([...namesRead(expr)].flatMap((name) => this.behind.get(name) ?? []))];
  }

  /** The names whose inputs only choose which stored rows they are made of. */
  private selected = new Set<string>();
  /** The lists that are inputs, and the `for` being written over one of them. */
  private lists = new Set<string>();
  private row?: { list: string; item: string };

  /** Whether `value` is made of stored rows that inputs do no more than pick out. */
  private picks(value: Expr): boolean {
    const query = value.kind === 'query' ? value : value.kind === 'count' || value.kind === 'first' || value.kind === 'sum' ? value.source : undefined;
    if (query?.kind !== 'query' || query.source.kind !== 'name' || !this.checked.server.tables.has(query.source.name)) return false;
    const rest = [query.map, query.limit, ...query.sort.map((key) => key.value), value.kind === 'sum' ? value.body : undefined];
    return !rest.some((part) => part && this.inputsBehind(part).length);
  }

  /** What a refusal is said of: the row of an input list, or the one input that the condition reads. */
  private about(condition: Expr): string | undefined {
    const names = [...namesRead(condition)];
    const inputs = this.inputsBehind(condition);
    if (this.row && inputs.includes(this.row.list)) return `\`${this.row.list}.\${ctx.inputs.${this.row.list}.indexOf(${this.row.item})}\``;
    if (inputs.length === 1) return quote(inputs[0]!);
    // `seats <= first(...).left`: what picks the stored row is not what is being refused.
    const own = [...new Set(names.filter((name) => !this.selected.has(name)).flatMap((name) => this.behind.get(name) ?? []))];
    return own.length === 1 ? quote(own[0]!) : undefined;
  }

  /** The lines of a handler, or of a `for` inside one. */
  private handler(body: Statement[], scope: Scope): string[] {
    const lines: string[] = [];
    const statements = live(body);
    statements.forEach((statement, index) => {
      this.current = scope;
      const used = (name: string) => namesUsed(statements.slice(index + 1)).has(name);
      let when = statement.when && this.test(statement.when, scope);
      const lists = this.listChecks.get(statement);
      if (lists) {
        // Validation and the write share one evaluation of the guard.
        lines.push(`const $write${index} = ${when};`);
        when = `$write${index}`;
        for (const { name, minimum } of lists) {
          lines.push(`if (${when} && ctx.inputs.${name}.length < ${minimum}) return ctx.fail('Use at least ${minimum} items', 400, ${quote(name)});`);
        }
      }
      const guarded = (line: string) => (when ? `if (${when}) ${line};` : `${line};`);
      switch (statement.kind) {
        case 'load': {
          const call = `ctx.load(${this.table(statement)}, ${this.text(statement.id, scope)})`;
          const local = safe(statement.name.name);
          scope.set(statement.name.name, local);
          if (!used(statement.name.name)) lines.push(guarded(call));
          else lines.push(`const ${local} = ${when ? `${when} ? ${call} : null` : call};`);
          break;
        }
        case 'require': {
          const test = statement.when ? `${wrap(this.js(statement.when, scope), 4)} && ${this.not(statement.condition, scope)}` : this.not(statement.condition, scope);
          // A refusal that is about one input says which, so that it is shown beside that field.
          const about = this.about(statement.condition);
          const status = statement.status && statement.status.value !== 409 ? `, ${statement.status.value}` : '';
          const field = about ? `, ${about}` : '';
          lines.push(`if (${test}) return ctx.fail(${this.display(statement.message, scope)}${field && !status ? ', 409' : status}${field});`);
          break;
        }
        case 'add': {
          const call = this.addCall(statement, 'ctx', scope);
          const local = safe(statement.name.name);
          scope.set(statement.name.name, local);
          if (!used(statement.name.name)) lines.push(guarded(call));
          else lines.push(`const ${local} = ${when ? `${when} ? ${call} : null` : call};`);
          break;
        }
        case 'set':
        case 'remove':
        case 'run':
          lines.push(guarded(this.change(statement, 'ctx', scope)));
          break;
        case 'collect': {
          if (!used(statement.name.name)) break;
          const name = safe(statement.name.name);
          scope.set(statement.name.name, name);
          lines.push(`let ${name}: ${this.serverType(this.checked.server.lets.get(statement)!)} = [];`);
          break;
        }
        case 'append': {
          const name = scope.get(statement.target.name)!;
          // A table write can change the same object later in this request.
          const copy = `structuredClone<(typeof ${name})[number]>(${this.value(statement.value, scope)})`;
          lines.push(guarded(`${name} = [...${name}, ${copy}]`));
          break;
        }
        case 'let': {
          this.behind.set(statement.name.name, this.inputsBehind(statement.value));
          if (this.picks(statement.value)) this.selected.add(statement.name.name);
          const code = this.value(statement.value, scope);
          const value = when ? `${wrap(this.js(statement.when!, scope), 3)} ? ${code} : null` : code;
          const local = safe(statement.name.name);
          scope.set(statement.name.name, local);
          if (used(statement.name.name)) lines.push(`const ${local} = ${value};`);
          break;
        }
        case 'return': {
          this.current = scope;
          let value = '';
          const nothing = this.checked.server.empties.get(statement);
          if (nothing) value = ` ${object(nothing.map((name) => entry(name, 'null')))}`;
          else if (statement.fields) value = ` ${object(statement.fields.map((field) => entry(field.name.name, this.projected(field.value, this.value(field.value, scope)))))}`;
          else if (statement.value) value = ` ${this.projected(statement.value, this.value(statement.value, scope))}`;
          lines.push(guarded(`return${value}`));
          break;
        }
        case 'for': {
          const { query } = statement;
          const name = query.item.name;
          const list = this.query(query, scope).text;
          const inside = new Map(scope).set(name, safe(name));
          const outer = this.row;
          if (query.source.kind === 'name' && this.lists.has(query.source.name)) {
            this.row = { list: query.source.name, item: safe(name) };
            this.behind.set(name, [query.source.name]);
          }
          const steps = this.handler(statement.body, inside);
          this.row = outer;
          // As in a flow, an item that is gone by the time it gets its turn is passed over.
          const table = this.checked.server.tableOf.get(statement);
          if (table && this.removes.has(table)) steps.unshift(`if (!ctx.get(tables.${safe(table)}, ${safe(name)}.id)) continue;`);
          // A loop may repeat an action without reading the item.
          if (!namesUsed(live(statement.body)).has(name)) steps.unshift(`void ${safe(name)};`);
          const each = `for (const ${safe(name)} of ${list}) {\n${block(steps)}\n}`;
          lines.push(when ? `if (${when}) {\n${indent(each)}\n}` : each);
          break;
        }
      }
    });
    return lines;
  }

  /** The tables that the handler being written removes from. */
  private removes = new Set<string>();

  private removedBy(body: Statement[]): string[] {
    return live(body).flatMap((statement) => (statement.kind === 'remove' ? [this.checked.server.tableOf.get(statement)!] : statement.kind === 'for' ? this.removedBy(statement.body) : []));
  }

  route(api: ApiTypes): string {
    this.context = 'api';
    const { decl } = api;
    const scope = this.scope();
    for (const param of decl.params) scope.set(param.name, `ctx.params.${param.name}`);
    for (const name of api.inputs.keys()) scope.set(name, `ctx.inputs.${name}`);
    this.behind = new Map([...api.inputs.keys()].map((name) => [name, [name]]));
    this.selected = new Set();
    this.lists = new Set([...api.inputs].filter(([, input]) => input.type.kind === 'list').map(([name]) => name));
    scope.set('user', 'ctx.user');
    scope.set('visitor', 'ctx.visitor');

    const inputs = decl.body.filter((statement) => statement.kind === 'input').map((statement) => this.input(api, statement));
    this.caller = false;
    this.removes = new Set(this.removedBy(decl.body));
    const original = new Map(scope);
    const lines = this.handler(decl.body, scope);
    for (const [name, { textMax }] of api.inputs) {
      if (textMax === undefined) continue;
      // Match schema.ts even when the author checks visible characters in a require.
      lines.unshift(`if ((ctx.inputs.${name}?.length ?? 0) > ${textMax * 32}) return ctx.fail('Use at most ${textMax} characters', 400, ${quote(name)});`);
    }
    const readsCaller = () => {
      if (!this.caller) return [];
      const table = `tables.${safe(this.checked.app!.users!.table)}`;
      return [api.allow.includes('anyone') ? `const caller = ctx.user.id === null ? null : ctx.get(${table}, ctx.user.id);` : `const caller = ctx.load(${table}, ctx.user.id);`];
    };
    lines.unshift(...readsCaller());
    let before: string | undefined;
    const early = inputs.length ? hiding(decl.body, new Set(api.inputs.keys())) : [];
    if (early.length) {
      const own = this.scope();
      for (const param of decl.params) own.set(param.name, `ctx.params.${param.name}`);
      own.set('user', 'ctx.user');
      own.set('visitor', 'ctx.visitor');
      this.caller = false;
      const first = this.handler(early, own);
      first.unshift(...readsCaller());
      before = `before: (ctx) => {\n${block(first)}\n}`;
    }

    let beforePassword: string | undefined;
    if (api.register && api.allow.includes('anyone')) {
      const guards: Statement[] = [];
      for (const statement of decl.body) {
        if (statement.kind === 'input' && statement.passwordHere) break;
        if (statement.kind === 'allow' || statement.kind === 'input') continue;
        if (!['let', 'load', 'require'].includes(statement.kind)) break;
        guards.push(statement);
      }
      if (guards.some(s => s.kind === 'require')) {
        this.caller = false;
        this.behind = new Map([...api.inputs.keys()].map(name => [name, [name]]));
        this.selected = new Set();
        const checks = this.handler(guards, original);
        checks.unshift(...readsCaller());
        beforePassword = `beforePassword: (ctx) => {\n${block(checks)}\n}`;
      }
    }
    const allow = api.allow.length === 1 && (api.allow[0] === 'anyone' || api.allow[0] === 'signedIn') ? quote(api.allow[0]) : `[${api.allow.map(quote).join(', ')}]`;
    const options = object([`allow: ${allow}`, ...(inputs.length ? [`input: ${object(inputs)}`] : []), ...(before ? [before] : []), ...(beforePassword ? [beforePassword] : [])]);
    // What goes wrong unexpectedly is logged with the api it happened in.
    const writes = (statement: Statement): boolean => ['add', 'set', 'remove', 'run'].includes(statement.kind) || (statement.kind === 'for' && statement.body.some(writes));
    const fails = decl.body.some(writes);
    const at = `api ${decl.method} ${decl.path}, ${this.where(decl.span)}`;
    const guarded = fails ? [`try {\n${block(lines)}\n} catch (error) {\n  throw located(error, ${quote(at)});\n}`] : lines;
    const body = guarded.length ? `{\n${block(guarded)}\n}` : '{}';
    const context = /\bctx\./.test(body) ? '(ctx)' : '()';
    return `route(${quote(decl.method)}, ${quote(decl.path)}, ${options}, ${context} => ${body}),`;
  }

  // Flows

  flow(info: FlowTypes): string {
    this.context = 'flow';
    const { decl, params } = info;
    const scope = this.scope();
    for (const name of params.keys()) scope.set(name, safe(name));
    const steps = this.steps(live(decl.body), scope, new Set(params.keys()));
    const name = safe(decl.name.name);
    const types = [...params].map(([param, { type, table }]) => `${property(param)}: ${table ? `Row<typeof tables.${safe(table)}>` : this.serverType(type)}`);
    const shapes = [...params].map(([param, { type, table }]) => `${property(param)}: ${table ? `tables.${safe(table)}` : this.schema(type)}`);
    const version = createHash('sha256').update(decl.source).digest('hex').slice(0, 16);
    const options = [...(decl.every ? [`every: ${quote(decl.every.text)}`] : []), `version: ${quote(version)}`];
    const body = steps.length ? `[\n${block(steps)}\n]` : '[]';
    return `export const ${name}: Flow<${types.length ? `{ ${types.join('; ')} }` : '{}'}> = flow(\n  ${quote(decl.name.name)},\n  ${indent(object(shapes)).trimStart()},\n  (${steps.length ? 'step' : ''}) => ${indent(body).trimStart()},\n  ${object(options)},\n);`;
  }

  /**
   * Under an `add` or `load` with `when` the item may not exist, and reading it ends the flow. So from there on
   * a step takes `vars` whole and reads each name only where it uses it.
   */
  private lazy = false;

  /** `vars, data` as far as `body` reads them. */
  private stepParams(exprs: Expr[], targets: string[], names: Set<string>, body: string, item?: string): string {
    const read = new Set(targets);
    for (const expr of exprs) namesRead(expr, new Set(), read);
    const used = [...read].filter((name) => names.has(name) && name !== item);
    let pattern = used.length ? `{ ${used.map((name) => entry(name, safe(name))).join(', ')} }` : '';
    if (this.lazy) pattern = /\bvars\./.test(body) ? 'vars' : '';
    const data = /\bdata\./.test(body);
    const params = [...(item === undefined ? [] : [safe(item)]), ...(data ? [pattern || '_', 'data'] : pattern ? [pattern] : [])];
    return `(${params.join(', ')})`;
  }

  private arrow(exprs: Expr[], names: Set<string>, body: string, targets: string[] = []): string {
    return `${this.stepParams(exprs, targets, names, body)} => ${body}`;
  }

  private steps(statements: Statement[], outer: Scope, names: Set<string>): string[] {
    const scope = new Map(outer);
    const result: string[] = [];
    for (const [index, statement] of statements.entries()) {
      const rest = statements.slice(index + 1);
      const when = statement.when;
      const wrapped = (step: string) =>
        when ? `step.when(\n  ${indent(this.arrow([when], names, this.test(when, scope))).trimStart()},\n  [\n${indent(indent(`${step},`))}\n  ],\n)` : step;
      const push = (step: string) => result.push(`${step},`);
      const options = () => {
        const parts = [...(statement.retry ? [`retry: ${statement.retry.value}`] : [])];
        if (statement.onFail) parts.push(`onFail: [\n${block(this.steps(live(statement.onFail.steps), scope, names))}\n]`);
        return parts.length ? `, ${object(parts)}` : '';
      };
      /** A step that changes data, with its condition in the same transaction. */
      const change = (call: string, exprs: Expr[], targets: string[]) => {
        const line = when ? `if (${this.test(when, scope)}) ${call};` : `${call};`;
        push(`step.do(${this.arrow([...exprs, ...(when ? [when] : [])], names, `{\n${indent(line)}\n}`, targets)})`);
      };
      switch (statement.kind) {
        case 'wait':
          push(wrapped(`step.wait(${quote(statement.text)})`));
          break;
        case 'send': {
          const message = object([
            `to: ${this.text(statement.to, scope)}`,
            `subject: ${this.display(statement.subject, scope)}`,
            `body: ${this.display(statement.body, scope)}`,
          ]);
          push(wrapped(`step.email(${this.arrow(expressions(statement).filter((e) => e !== when), names, `(${message})`)}${options()})`));
          break;
        }
        case 'post': {
          const body = object(statement.body.map(({ name, value }) => `${property(name.name)}: ${this.value(value, scope)}`));
          const url = statement.url.kind === 'string' ? statement.url.parts.join('') : '';
          push(wrapped(`step.post(${quote(url)}, ${this.arrow(statement.body.map((f) => f.value), names, `(${body})`)}${options()})`));
          break;
        }
        case 'ask':
          push(wrapped(`step.ask(${quote(statement.role.name)}, ${this.arrow([statement.question], names, this.display(statement.question, scope))})`));
          break;
        case 'set':
          change(this.change(statement, 'data', scope), [statement.value], [statement.target.name]);
          break;
        case 'remove':
          change(this.change(statement, 'data', scope), [], [statement.target.name]);
          break;
        case 'run':
          change(this.change(statement, 'data', scope), statement.args, []);
          break;
        case 'add':
        case 'load': {
          const { name } = statement.name;
          const exprs = statement.kind === 'add' ? statement.fields.map((field) => field.value) : [statement.id];
          if (statement.kind === 'add' && !namesUsed(rest).has(name)) {
            change(this.addCall(statement, 'data', scope), exprs, []);
            break;
          }
          // Later steps read the item fresh, as they do a parameter.
          const table = this.table(statement);
          let make: string;
          if (statement.kind === 'add') {
            const fields = object([...statement.fields.map((field) => entry(field.name.name, this.text(field.value, scope))), ...this.unset(statement)]);
            // Said outright: TypeScript widens a choice to `string` in this callback.
            make = this.arrow(exprs, names, `(${fields})`).replace(' =>', `: NewRow<Row<typeof ${table}>> =>`);
          } else make = this.arrow(exprs, names, this.text(statement.id, scope));
          const options = when ? `,\n  { when: ${this.arrow([when], names, this.test(when, scope))} },` : ',';
          const lazy = this.lazy;
          const inside = new Map(scope).set(name, safe(name));
          if (when) {
            this.lazy = true;
            for (const known of [...names, name]) inside.set(known, `vars.${known}`);
          } else if (lazy) inside.set(name, `vars.${name}`);
          const inner = this.steps(rest, inside, new Set([...names, name]));
          this.lazy = lazy;
          push(`step.${statement.kind}(\n  ${quote(name)},\n  ${table},\n  ${indent(make).trimStart()},\n  (step) => [\n${indent(block(inner))}\n  ]${options}\n)`);
          return result;
        }
        case 'let': {
          const { name } = statement.name;
          if (!namesUsed(rest).has(name)) break;
          const code = this.value(statement.value, scope);
          const value = when ? `${wrap(this.js(when, scope), 3)} ? ${code} : null` : code;
          const type = this.serverType(this.checked.server.lets.get(statement)!);
          const head = this.stepParams(when ? [statement.value, when] : [statement.value], [], names, value);
          const inside = new Map(scope).set(name, this.lazy ? `vars.${name}` : safe(name));
          const inner = this.steps(rest, inside, new Set([...names, name]));
          push(`step.let(${quote(name)}, ${head}: ${type} => ${value.startsWith('{') ? `(${value})` : value}, (step) => [\n${block(inner)}\n])`);
          return result;
        }
        case 'for': {
          const { query } = statement;
          const name = query.item.name;
          const list = this.query(query, scope).text;
          const inside = new Map(scope).set(name, this.lazy ? `vars.${name}` : safe(name));
          const inner = this.steps(live(statement.body), inside, new Set([...names, name]));
          const table = this.checked.server.tableOf.get(statement);
          const parts = [quote(name), ...(table ? [`tables.${safe(table)}`] : []), this.arrow([query], names, list), `(step) => [\n${block(inner)}\n]`];
          if (table && query.where) {
            const test = this.test(query.where, new Map(inside).set(name, safe(name)));
            parts.push(`${this.stepParams([query.where], [], names, test, name)} => ${test}`);
          }
          push(wrapped(`step.${table ? 'each' : 'values'}(\n${block(parts.map((part) => `${part},`))}\n)`));
          break;
        }
      }
    }
    return result;
  }
}

/** Written into `apis.ts` when a handler can fail: the line of the source, for the log. */
const LOCATED = `/** An unexpected error says where in the Lakon source it happened; a refusal is left as it is. */
function located(error: unknown, at: string): unknown {
  if (error instanceof Error && !(error instanceof HttpError)) error.stack = \`Error in \${at}\\n\${error.stack ?? error.message}\`;
  return error;
}
`;

const SERVE = "serve({ ...config, ...(process.argv.includes('--dev') ? { auth: { dev: true as const } } : {}) })";

export function emitServer(checked: Checked, website?: string): Map<string, string> {
  const files = new Map<string, string>();
  const header = `${MARKER} for the server. Do not edit.\n`;

  const module = (name: string, emitter: ServerEmitter, body: string, runtime: string[]) => {
    const imports: string[] = [];
    const names = [...runtime, ...(/\blocated\(/.test(body) ? ['HttpError'] : []), ...(/\bt\./.test(body) ? ['t'] : []), ...(/\bRow</.test(body) ? ['type Row'] : []), ...(/\bNewRow</.test(body) ? ['type NewRow'] : [])];
    imports.push(`import { ${names.join(', ')} } from './runtime/index.ts';`);
    if (/\bflows\./.test(body) && name !== 'flows.ts') imports.push("import * as flows from './flows.ts';");
    if (/\btables\./.test(body)) imports.push("import * as tables from './tables.ts';");
    if (/\btypes\./.test(body)) imports.push("import type * as types from './types.ts';");
    const list = (set: Set<string>) => [...set].sort().join(', ');
    if (emitter.pure.size) imports.push(`import { ${list(emitter.pure)} } from './pure.ts';`);
    if (checked.labels && emitter.pure.has('words')) imports.push("import './choice-labels.ts';");
    if (emitter.format.size) imports.push(`import { ${list(emitter.format)} } from './format.ts';`);
    if (emitter.draws) imports.push("import { randomInt } from 'node:crypto';");
    const draw = emitter.draws ? `function randomItem<T>(list: readonly T[] | null | undefined): T | null {
  return list?.length ? list[randomInt(list.length)] ?? null : null;
}

` : '';
    const helpers = /\blocated\(/.test(body) ? `${LOCATED}\n` : '';
    files.set(name, `${header}${imports.join('\n')}\n\n${draw}${helpers}${body}`);
  };

  const apis = new ServerEmitter(checked);
  const routes = checked.server.apis.map((api) => apis.route(api));
  const routeList = `export const routes: Route[] = [\n${block(routes)}\n];\n`;
  module('apis.ts', apis, routeList, [...(routes.length ? ['route'] : []), 'type Route']);

  const flows = new ServerEmitter(checked);
  const declared = [...checked.server.flows.values()].map((flow) => flows.flow(flow));
  const names = [...checked.server.flows.keys()].map(safe);
  const flowList = `${declared.join('\n\n')}${declared.length ? '\n\n' : ''}export const flows: NonNullable<Config['flows']> = [${names.join(', ')}];\n`;
  module('flows.ts', flows, flowList, [...(declared.length ? ['flow', 'type Flow'] : []), 'type Config']);

  const tables = new ServerEmitter(checked);
  files.set('tables.ts', header + tables.tables());

  const users = checked.app?.users;
  const account = users ? safe(users.table) : '';
  files.set(
    'main.ts',
    `${header}// Start with node main.ts (PORT, HOST, DB and LAKON_SECRET are read; without the last one is kept beside the database). On this machine only, --dev ${users?.username ? 'accepts local requests only' : users ? 'prints sign-in codes here' : 'trusts x-user and x-role'}.
import { realpathSync } from 'node:fs';
import { ${users ? 'addUserCommand, ' : ''}serve, type Config } from './runtime/index.ts';
import { routes } from './apis.ts';
import { flows } from './flows.ts';
import { ${users ? `${account}, ` : ''}tables } from './tables.ts';
${website ? WEBSITE : ''}
export const config: Config = {
  db: process.env.DB ?? 'app.db',
  tables,
  routes,
  flows,${website ? '\n  site: website,' : ''}${users ? `\n  users: { table: ${account}, ${users.username ? "email: 'username', username: true" : "email: 'email'"}, role: 'role'${typeof users.exactUsername === 'string' ? `, exactUsername: ${quote(users.exactUsername)}` : users.exactUsername ? ', exactUsername: true' : ''}${users.named ? ", name: 'name'" : ''}${users.password ? `, password: ${quote(users.password)}` : ''}${users.lock ? `, lock: { minutes: ${users.lock.minutes}, message: ${quote(users.lock.message)} }` : ''} },` : ''}
  port: Number(process.env.PORT ?? 3000),
  ...(process.env.HOST ? { host: process.env.HOST } : {}),
};

// Only when this file is the one run; a link on the way to it (macOS /tmp) still counts.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
${users ? `  // ${users.username ? 'Pipe the first password to node main.ts --add-user <username>' : 'Add the first person with: node main.ts --add-user you@example.com'} ${users.roles[0]}\n  if (!addUserCommand(config)) await ${SERVE};` : `  await ${SERVE};`}
}
`,
  );
  if (website) files.set('site.ts', website);
  return files;
}

/** With a site, what `serve` is told of it. */
const WEBSITE = "import { website } from './site.ts';\n";

/**
 * What decides whether an api's path leads anywhere for this caller: its first statements that load, and refuse with 403 or 404, without
 * reading an input. They answer before the inputs are refused, so that what is hidden stays hidden.
 */
function hiding(body: Statement[], inputs: ReadonlySet<string>): Statement[] {
  const first: Statement[] = [];
  for (const statement of body) {
    if (statement.kind === 'allow' || statement.kind === 'input') continue;
    const looks = statement.kind === 'load' || statement.kind === 'let' || (statement.kind === 'require' && [403, 404].includes(statement.status?.value ?? 409));
    if (!looks || [...namesUsed([statement])].some((name) => inputs.has(name))) break;
    first.push(statement);
  }
  while (first.at(-1)?.kind === 'let') first.pop();
  return first;
}
