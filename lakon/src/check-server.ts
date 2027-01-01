// `table`, `api` and `flow`.
import type { ApiDecl, Entry, Expr, FieldRules, FlowDecl, Name, PasswordMessages, Statement, TypeRef } from './ast.ts';
import { forget, forgetSure, tableMatch, tablePresent, noWhole, parts as conjuncts, type Binding, type Checker, type Env, type Source } from './checker.ts';
import { constant, mismatch } from './check-calls.ts';
import type { Span } from './diagnostics.ts';
import { ERROR, bare, category, optional, typeName, NUMBER, type Type } from './types.ts';
import { namesUsed } from './walk-server.ts';

export interface InputTypes {
  /** Limits for parts of the input, by path: the fields those parts are stored in. */
  within?: Map<string, { min?: Expr; max?: Expr; whole?: boolean }>;
  /** As the handler reads it. */
  type: Type;
  required: boolean;
  min?: Expr | undefined;
  /** A default-empty list needed only by this guarded write. */
  minAt?: { write: Statement; minimum: number };
  /** A custom length check still needs the separate storage cap from the field. */
  textMax?: number;
  max?: Expr | undefined;
  whole?: boolean;
  exact?: boolean;
  passwordFirst?: boolean;
  passwordLast?: boolean;
  passwordHere?: boolean;
  noSpaces?: boolean;
  passwordChars?: true | string | undefined;
  passwordMessages?: PasswordMessages | undefined;
}

export interface ApiTypes {
  decl: ApiDecl;
  inputs: Map<string, InputTypes>;
  allow: string[];
  /** Nothing when no `return` gives a value. */
  reply?: Type | undefined;
  /** Its reply is a list in the order the rows were added. */
  added?: boolean;
  /** It reads `visitor`. */
  visitor?: boolean;
  /** Its `Password` input, and whether an `add` stores it. */
  password?: { input: string; span: Span; kept?: boolean; stored?: boolean };
  /** It adds who signs in: the inputs that hold their email and password, so that the app can carry on to the code. */
  register?: { email: string; password: string; manual?: boolean };
}

export interface ParamTypes {
  type: Type;
  table?: string | undefined;
}

export interface FlowTypes {
  decl: FlowDecl;
  params: Map<string, ParamTypes>;
}

export interface ServerTypes {
  /** Table name to the name of its record type. */
  tables: Map<string, string>;
  apis: ApiTypes[];
  flows: Map<string, FlowTypes>;
  /** The table that a `load`, `add`, `set`, `remove` or `for` works on. */
  tableOf: Map<Statement, string>;
  /** The type a `let` binds. */
  lets: Map<Statement, Type>;
  /** The replies that keep only some fields, with the ones they keep. */
  casts: Map<Expr, string[]>;
  /** The type each of those is written `as`. */
  castTo: Map<Expr, string>;
  /** The `return {}` steps of replies that have fields, with the fields: each is sent as `null`. */
  empties: Map<Statement, string[]>;
  /** The `set` and `remove` of an item whose type allows `none`, checked for before here. */
  maybe: Set<Statement>;
}

interface Block {
  env: Env;
  context: 'api' | 'flow';
  api?: ApiTypes;
  removed: Map<string, Decision[][]>;
  /** What holds in the blocks around this one, which a `set` here can undo. */
  above?: Set<string>[];
  ran: Set<string>;
  /** Under a `for`, where an api cannot `return`. */
  loop?: boolean;
  returns: { type?: Type | undefined; span: Span; empty?: Statement; as?: Name | undefined; added?: boolean }[];
}

const SEGMENT = /^([A-Za-z0-9_.~-]+|\{[A-Za-z][A-Za-z0-9_]*\})$/;
const IDENT = /^[A-Za-z][A-Za-z0-9_]*$/;
const ID: Type = { kind: 'Id' };
/** What `require` may answer with. */
const REFUSALS = [400, 403, 404, 409];

export function checkServer(checker: Checker): ServerTypes {
  return new ServerChecker(checker).run();
}

/** An input, or a part of one, that is stored as it came in a field. */
type Written = Source & { record: string; field: string; span: Span };

class ServerChecker {
  /** What the api being checked stores of its inputs as they came. */
  private written: Written[] = [];
  private c: Checker;
  private result: ServerTypes = { tables: new Map(), apis: [], flows: new Map(), tableOf: new Map(), lets: new Map(), casts: new Map(), castTo: new Map(), empties: new Map(), maybe: new Set() };
  constructor(checker: Checker) {
    this.c = checker;
  }

  run(): ServerTypes {
    const { program } = this.c;
    if (!program.tables.length && !program.apis.length && !program.flows.length) return this.result;
    this.c.casting = (type, value, to) => this.project(type, value, to);
    this.declareTables();
    this.declareFlows();
    this.c.inFlow = true;
    for (const flow of this.result.flows.values()) {
      this.checkFlow(flow);
      this.kept.set(flow.decl.name.name, this.written.splice(0));
    }
    this.throughFlows();
    this.c.inFlow = false;
    const shapes = new Map<string, ApiDecl>();
    for (const api of program.apis) {
      const shape = `${api.method} ${api.path.replace(/\{[^}]*\}/g, '{}')}`;
      const other = shapes.get(shape);
      if (other) {
        this.c.report('duplicate-api', api.span, `There is already \`api ${other.method} ${other.path}\` (${other.file}:${other.span.line}), which answers the same requests.`);
        continue;
      }
      shapes.set(shape, api);
      this.checkApi(api);
    }
    // Screens come after, where `as` only formats.
    this.c.casting = undefined;
    return this.result;
  }

  /**
   * A role, or `signedIn`, means something only with sign-in; there, the roles are those of the user's
   * type and every other word is a mistake.
   */
  private checkRole(role: Name): void {
    const { signIn } = this.c;
    if (role.name === 'anyone') return;
    if (!signIn) {
      if (this.c.diagnostics.once('roles-without-users')) {
        const what = role.name === 'signedIn' ? '`signedIn`' : `The role \`${role.name}\``;
        this.c.report('no-users', role.span, `${what} needs sign-in, and this app has none. Add \`users people: Person\` under \`app\`, with \`table people: Person\` and \`role: a | b\` in the type.`);
      }
      return;
    }
    if (signIn === 'broken' || role.name === 'signedIn' || signIn.roles.includes(role.name)) return;
    this.c.diagnostics.unknown('unknown-role', role.span, `\`${role.name}\` is not a role: those of \`${signIn.record}\` are ${signIn.roles.join(', ')}.`, role.name, signIn.roles);
  }


  private declareTables(): void {
    const names = new Set<string>();
    const records = new Set<string>();
    for (const { name, type: ref } of this.c.program.tables) {
      const type = this.c.resolve(ref);
      // Until it is taken: what is refused here is said here, and not again where the table is read.
      this.c.refusedTables.set(name.name, type.kind === 'record' ? type.name : '');
      if (type.kind === 'error') continue;
      if (!IDENT.test(name.name)) {
        this.c.report('bad-table', name.span, 'A table name starts with a letter.');
        continue;
      }
      if (names.has(name.name.toLowerCase())) {
        this.c.duplicate(name, 'a table');
        continue;
      }
      names.add(name.name.toLowerCase());
      if (type.kind !== 'record') {
        this.c.report('bad-table', ref!.span, `A table holds items of a type: \`table ${name.name}: Order\`.`);
        continue;
      }
      const id = this.c.records.get(type.name)!.get('id');
      if (id?.kind !== 'Id') {
        // Where it has none at all, its line is the one to add.
        const decl = id ? undefined : this.c.program.types.find((entry) => entry.name.name === type.name);
        const at = decl?.name.span;
        const fix = at?.file === ref!.span.file ? [{ line: at.line, column: this.c.lines.get(at.file)![at.line - 1]!.length + 1, length: 0, replacement: '\n  id: Id' }] : undefined;
        this.c.report('bad-table', ref!.span, `\`${type.name}\` needs \`id: Id\` to be stored in a table.`, { fix, safe: true });
        continue;
      }
      if (records.has(type.name)) {
        this.c.report('bad-table', ref!.span, `\`${type.name}\` already has a table. A type can back only one.`);
        continue;
      }
      records.add(type.name);
      this.c.refusedTables.delete(name.name);
      const problem = this.unstorable(type, []);
      if (problem) this.c.report('bad-table', ref!.span, problem);
      this.result.tables.set(name.name, type.name);
    }
  }

  private unstorable(type: Type, inside: string[]): string | undefined {
    if (type.kind === 'optional' || type.kind === 'list') return this.unstorable(type.of, inside);
    if (type.kind !== 'record') return undefined;
    if (inside.includes(type.name)) return `\`${type.name}\` contains itself, which a table cannot store. Keep the other item's \`Id\` instead.`;
    for (const [name, field] of this.c.records.get(type.name)!) {
      if (name === '__proto__') return `\`__proto__\` cannot be a field name.`;
      const problem = this.unstorable(field, [...inside, type.name]);
      if (problem) return problem;
    }
    return undefined;
  }

  private tableFor(type: Type): string | undefined {
    const record = bare(type);
    if (record.kind !== 'record') return undefined;
    return [...this.result.tables].find(([, name]) => name === record.name)?.[0];
  }

  private start(): Env {
    const env: Env = { vars: new Map(), facts: new Set() };
    for (const [table, record] of this.result.tables) {
      env.vars.set(table, { type: { kind: 'list', of: { kind: 'record', name: record } }, kind: 'table', rows: table, added: true });
    }
    return env;
  }

  // APIs

  private checkApi(decl: ApiDecl): void {
    const api: ApiTypes = { decl, inputs: new Map(), allow: [] };
    this.result.apis.push(api);
    this.checkPath(decl);

    const env = this.start();
    const allows = decl.body.filter((statement) => statement.kind === 'allow');
    if (!allows.length) {
      if (!decl.broken) this.c.report('missing-allow', decl.span, 'Say who may call this: `allow anyone`, `allow signedIn` or `allow` and roles.');
    } else {
      if (allows[1]) this.c.report('bad-allow', allows[1].span, 'One `allow` line per api: `allow admin, staff`.');
      const roles = allows[0]!.roles;
      for (const role of roles) {
        if (roles.length > 1 && (role.name === 'anyone' || role.name === 'signedIn')) {
          this.c.report('bad-allow', role.span, `\`${role.name}\` stands alone: it already covers the other roles.`);
        }
      }
      for (const role of roles) this.checkRole(role);
      api.allow = roles.map((role) => role.name);
    }

    for (const param of decl.params) this.c.define(env, param, ID, 'path');
    const { signIn } = this.c;
    if (typeof signIn === 'object') {
      // One record for callers who must be signed in and one for those who need not be.
      const anyone = api.allow.includes('anyone');
      const user = anyone ? '(anyone)' : '(user)';
      const role: Type = { kind: 'choice', options: signIn.roles };
      // The fields of the caller's row, read in the request. Marked under `anyone`, so that a copy such as
      // `let me = user.id` is held to the same check.
      const row = [...this.c.fieldsOf(signIn.record)].filter(([name]) => name !== 'id' && name !== 'role');
      const fields: [string, Type][] = [['id', ID], ['role', role], ...row];
      this.c.hidden.set(user, new Map(fields.map(([name, type]): [string, Type] => [name, anyone ? { kind: 'optional', of: bare(type), caller: `user.${name}` } : type])));
      env.vars.set('user', { type: { kind: 'record', name: user }, kind: 'user' });
    } else if (signIn === 'broken' || api.allow.some((name) => name !== 'anyone')) env.vars.set('user', { type: ERROR, kind: 'user' });
    this.c.api = api;

    for (const statement of decl.body) if (statement.kind === 'input') this.input(api, statement, env);
    for (const name of decl.lost) if (!env.vars.has(name)) env.vars.set(name, { type: ERROR, kind: 'let' });

    const block: Block = { env, context: 'api', api, removed: new Map(), ran: new Set(), returns: [] };
    this.written = [];
    this.statements(decl.body, block);
    if (api.register && typeof signIn === 'object') {
      // Keep validation order and the registration gate even when the endpoint
      // cannot promise a live account under the submitted login on return.
      const created = decl.body.findIndex(s => s.kind === 'add' && this.result.tableOf.get(s) === signIn.table);
      const changesLogin = (steps: Statement[]): boolean => steps.some(s => {
        if (s.kind === 'for') return changesLogin(s.body);
        return this.result.tableOf.get(s) === signIn.table &&
          (s.kind === 'remove' || (s.kind === 'set' && s.field.name === (signIn.username ? 'username' : 'email')));
      });
      if (created < 0 || !guaranteedCreation(decl, decl.body[created]!) || decl.body.slice(0, created).some(s => s.kind === 'return') ||
          changesLogin(decl.body.slice(created + 1))) api.register.manual = true;
    }
    if (!api.register) {
      for (const step of decl.body) if (step.kind === 'input' && step.passwordHere) {
        this.c.report('bad-password', step.passwordHere.span, 'Remove `here` or register with the account name directly from its input.');
      }
    }
    if (api.password && !api.password.kept) this.c.report('bad-password', api.password.span, 'Only `add` writes a password: remove the input or write `password: password` inside `add`.');
    this.inheritTypeRules(api, decl);
    this.reply(api, block);
    this.c.api = undefined;

    if (decl.broken) return;
    const read = namesUsed(decl.body);
    for (const param of decl.params) {
      if (!read.has(param.name)) this.c.report('unused-param', param.span, `\`{${param.name}}\` is never used. Read it, as in \`load item: Type = ${param.name}\`, or take it out of the path.`);
    }
  }

  /** An input stored straight into a type field with rules keeps to them. */
  private inheritTypeRules(api: ApiTypes, decl: ApiDecl): void {
    for (const { input: name, path, record, field, span } of this.written) {
      const rules = this.c.rulesOfType.get(record)?.get(field);
      const input = api.inputs.get(name);
      if (!rules || !input) continue;
      if (path.length) {
        this.inheritWithin(input, path, rules);
        continue;
      }
      if (rules.whole && category(input.type) === 'number') input.whole = true;
      for (const side of ['min', 'max'] as const) {
        const rule = rules[side];
        if (!rule) continue;
        const wanted = constant(rule.value)!;
        const own = input[side] && constant(input[side]);
        if (input[side] && !own) {
          this.c.report('bad-field-rule', span, `\`${record}.${field}\` has a \`${side}\`, and \`input ${name}\` has one that depends on something else. Give the input a fixed \`${side}\`, or check it with \`require\`.`);
        } else if (!own || own.kind !== wanted.kind || (side === 'min' ? wanted.value > own.value : wanted.value < own.value)) {
          // The author's own `require` on this side takes the field's place, with its message and status.
          // One looser than the field's could never fail, so that is said instead.
          const checked = !own && wanted.kind === 'number' ? requiredBound(decl, name, side, span, input.whole) : undefined;
          if (!checked) {
            input[side] = rule.value;
            // A different operation of the same API can omit the list. Keep the
            // form limit, but check it at the write where its guard is known.
            if (side === 'min' && !own && input.type.kind === 'list' && wanted.kind === 'number' && wanted.value > 0 &&
                this.written.filter(w => w.input === name && !w.path.length).length === 1 &&
                decl.body.some(s => s.kind === 'input' && s.name.name === name && s.fallback?.kind === 'list' && !s.fallback.items.length)) {
              const write = decl.body.find(s => s.when && (
                (s.kind === 'add' && s.fields.some(f => f.value.span === span)) ||
                (s.kind === 'set' && s.value.span === span)));
              if (write) input.minAt = { write, minimum: wanted.value };
            }
          } else if (side === 'max' ? checked.limit > wanted.value : checked.limit < wanted.value) {
            input[side] = rule.value;
            this.c.report('bad-field-rule', checked.span, `This \`require\` can never fail: \`${record}.${field}\` has \`${side} ${wanted.value}\`, which \`input ${name}\` is checked against first. Remove it, or make it stricter.`);
          } else if (side === 'max' && category(bare(input.type)) === 'text') {
            input.textMax = Math.min(input.textMax ?? wanted.value, wanted.value);
          }
        }
      }
    }
  }

  /** A limit for a part of an input, where it is not already held to one as strict by its own type. */
  private inheritWithin(input: InputTypes, path: string[], rules: FieldRules): void {
    let type = input.type;
    let own: FieldRules | undefined;
    for (const step of path) {
      const at = bare(type);
      own = at.kind === 'record' && step !== '[]' ? this.c.rulesOfType.get(at.name)?.get(step) : undefined;
      const next = at.kind === 'list' && step === '[]' ? at.of : at.kind === 'record' ? this.c.records.get(at.name)?.get(step) : undefined;
      if (!next) return;
      type = next;
    }
    const key = path.join('.');
    const limits = input.within?.get(key) ?? {};
    for (const side of ['min', 'max'] as const) {
      const wanted = rules[side] && constant(rules[side].value);
      if (!wanted) continue;
      const stricter = (than: Expr | undefined) => {
        const other = than && constant(than);
        return !other || other.kind !== wanted.kind || (side === 'min' ? wanted.value > other.value : wanted.value < other.value);
      };
      if (stricter(own?.[side]?.value) && stricter(limits[side])) limits[side] = rules[side]!.value;
    }
    if (rules.whole && category(type) === 'number') limits.whole = true;
    if (limits.min || limits.max || limits.whole) (input.within ??= new Map()).set(key, limits);
  }

  private checkPath({ path, pathSpan, params }: ApiDecl): void {
    const segments = path.split('/').slice(1);
    const bad = (message: string) => this.c.report('bad-path', pathSpan, message);
    if (path.includes('?')) bad('A path has no `?`. Declare query values with `input name: Type`.');
    else if (path !== '/' && segments.some((segment) => segment.startsWith(':'))) bad('A value in a path is written `{id}`, not `:id`.');
    else if (path !== '/' && !segments.every((segment) => SEGMENT.test(segment))) bad('A path is made of names and `{values}` separated by `/`, with no `/` at the end.');
    else if (segments[0]?.startsWith('_')) bad('Paths starting with `/_` are used by the server itself.');
    const seen = new Set<string>();
    for (const param of params) {
      if (seen.has(param.name)) this.c.duplicate(param, 'a path value');
      seen.add(param.name);
    }
  }

  private input(api: ApiTypes, statement: Statement & { kind: 'input' }, env: Env): void {
    const { name } = statement;
    const declared = this.c.resolve(statement.type, true);
    const value = bare(declared);
    if (value.kind === 'Password') return this.passwordInput(api, statement, env);
    const query = api.decl.method === 'GET' || api.decl.method === 'DELETE';
    const simple = (type: Type) => type.kind !== 'record' && type.kind !== 'list';
    if (query && !(simple(value) || (value.kind === 'list' && simple(value.of)))) {
      this.c.report('bad-input', statement.type!.span, `A \`${api.decl.method}\` input comes from the query string: a plain value or a list of them, not ${typeName(value)}.`);
    }
    const fallback = statement.fallback && statement.fallback.kind === 'name' && statement.fallback.name === 'none' ? undefined : statement.fallback;
    if (statement.fallback) this.c.assign(statement.fallback, this.literals(), declared, `\`${name.name}\``);
    const type = fallback ? value : declared;
    if (env.vars.has(name.name)) {
      const clash = api.decl.params.some((param) => param.name === name.name);
      if (clash) this.c.report('duplicate-name', name.span, `\`${name.name}\` is already the \`{${name.name}}\` of the path, which is read by name. Remove this \`input\`.`);
      else if (env.vars.get(name.name)!.kind === 'table') {
        this.c.report('duplicate-name', name.span, `\`${name.name}\` is also the name of \`table ${name.name}\`. Rename the table, say to \`${name.name}Rows\`, and keep this input: its name is what the request sends, so renaming it breaks the callers.`);
      } else this.c.duplicate(name, 'a name');
    } else env.vars.set(name.name, { type, kind: 'input', whole: !!statement.whole });
    // A list in a query string is written one value at a time, so none given is an empty list.
    const listed = query && declared.kind === 'list';
    api.inputs.set(name.name, { type, required: !fallback && !listed && declared.kind !== 'optional', min: statement.min?.value, max: statement.max?.value, exact: !!statement.exact, whole: !!statement.whole });
    if (statement.whole && value.kind !== 'error' && category(value) !== 'number') {
      this.c.report('bad-field-rule', statement.whole.span, noWhole(value));
    }

    for (const rule of [statement.min, statement.max]) {
      if (!rule || value.kind === 'error') continue;
      if (value.kind === 'Bool' || value.kind === 'choice' || value.kind === 'Id' || value.kind === 'record') {
        this.c.report('bad-field-rule', rule.name.span, `\`${rule.name.name}\` does not apply to ${typeName(value)}.`);
        continue;
      }
      const wanted: Type = value.kind === 'Date' || value.kind === 'DateTime' ? value : NUMBER;
      if (!this.bound(rule.value)) {
        this.c.report('bad-field-rule', rule.value.span, `\`${rule.name.name}\` takes a number, \`today\`, another input, or sums of them.`);
        continue;
      }
      const inner = this.literals();
      for (const [other, entry] of api.inputs) if (other !== name.name) inner.vars.set(other, { type: bare(entry.type), kind: 'input' });
      const actual = this.c.value(rule.value, inner, wanted);
      const dated = ['Date', 'DateTime'].includes(category(wanted));
      if (dated ? !['Date', 'DateTime'].includes(category(actual)) && actual.kind !== 'error' : !(category(actual) === 'number' || actual.kind === 'error')) {
        this.c.report('bad-field-rule', rule.value.span, `\`${rule.name.name}\` on ${typeName(value)} needs ${dated ? 'a Date' : 'a number'}, not ${typeName(actual)}.`);
      }
    }
  }

  private passwordInput(api: ApiTypes, statement: Statement & { kind: 'input' }, env: Env): void {
    const c = this.c;
    const { name } = statement;
    const refuse = (span: Span, message: string) => void c.report('bad-password', span, message);
    const minimum = statement.min?.value;
    const size = minimum?.kind === 'number' ? Number(minimum.value) : 0;
    const valid = Number.isInteger(size) && size >= 8 && size <= 200;
    const maximum = statement.max?.value;
    const cap = maximum?.kind === 'number' ? Number(maximum.value) : 0;
    const validCap = Number.isInteger(cap) && cap >= (valid ? size : 8) && cap <= 200;
    const rule = statement.fallback?.span ?? (valid ? undefined : statement.min?.name.span) ?? (validCap ? undefined : statement.max?.name.span) ?? statement.whole?.span;
    if (api.decl.method === 'GET' || api.decl.method === 'DELETE') refuse(statement.type!.span, `A \`${api.decl.method}\` sends its inputs in the address, where a password must never be: make this api a \`POST\`.`);
    else if (rule) refuse(rule, 'Write `input password: Password` or add `min 10 max 64` with whole limits in order from 8 to 200.');
    else if (api.password) refuse(name.span, 'One `Password` input to an api.');
    else if (!c.password && c.signIn !== 'broken') refuse(statement.type!.span, 'No type holds this password: add `password: Password` to the type of who signs in.');
    if (env.vars.has(name.name)) c.duplicate(name, 'a name');
    else env.vars.set(name.name, { type: { kind: 'Password' }, kind: 'input' });
    if (statement.passwordHere && (!api.allow.includes('anyone') || api.decl.body.slice(0, api.decl.body.indexOf(statement)).some(s => !['allow', 'input', 'load', 'let', 'require'].includes(s.kind)))) {
      refuse(statement.passwordHere.span, 'Use `input password: Password min 10 here` before any writes or returns in public registration. Else remove `here`.');
    }
    api.password ??= { input: name.name, span: name.span };
    api.inputs.set(name.name, { type: { kind: 'Password' }, required: true, whole: false, min: valid && size > 8 ? minimum : undefined, max: validCap ? maximum : undefined, passwordFirst: !!statement.passwordFirst, passwordLast: !!statement.passwordLast, passwordHere: !!statement.passwordHere, noSpaces: !!statement.noSpaces, passwordChars: statement.passwordChars?.value, passwordMessages: statement.messages });
  }

  // Remember case changes for exact sign-in. An empty fallback cannot create a different account,
  // since the server rejects empty usernames. Do not follow other transformations.
  private loginInput(value: Expr, env: Env): Binding['loginInput'] {
    value = this.c.foldedFallbacks.get(value) ?? value;
    if (value.kind === 'name') {
      const binding = env.vars.get(value.name);
      return binding?.kind === 'input' ? { name: value.name, folded: bare(binding.type).kind === 'Email' } : binding?.loginInput;
    }
    if (value.kind === 'func' && value.fn === 'lower') {
      const input = this.loginInput(value.args[0]!, env);
      return input && { name: input.name, folded: true };
    }
    if (value.kind === 'else' && value.otherwise.kind === 'string' && value.otherwise.parts.every(part => part === '')) {
      return this.loginInput(value.value, env);
    }
    return undefined;
  }

  /** A saved address can identify the login only when the request proves it
   * equals a form input before creating the account. Never infer it from a name. */
  private checkedLogin(value: Expr, env: Env, api: ApiTypes, add: Statement): Binding['loginInput'] {
    if (value.kind !== 'member' || value.object.kind !== 'name' || add.when) return;
    const row = value.object.name;
    const index = api.decl.body.indexOf(add);
    if (index < 0) return;
    const before = api.decl.body.slice(0, index);
    // Marking the matched invitation used leaves its login intact. Keep
    // rejecting edits to that field, including through another row binding.
    if (before.some(s => {
      if (s.onFail) return true;
      if (s.kind === 'set' && s.target.name === row && s.field.name !== value.member.name) return false;
      return !['allow', 'input', 'let', 'load', 'require'].includes(s.kind);
    })) return;
    // Each side of "and" must hold. Neither side of "or" is guaranteed.
    const proof = (condition: Expr, item: string): Binding['loginInput'] => {
      if (condition.kind !== 'binary') return;
      const { left, right, op } = condition;
      if (op === 'and') return proof(left, item) ?? proof(right, item);
      if (op !== '==') return;
      for (const [saved, input] of [[left, right], [right, left]] as const) {
        const field = saved.kind === 'func' && saved.fn === 'lower' ? saved.args[0] : saved;
        if (field?.kind !== 'member' || field.object.kind !== 'name' || field.object.name !== item || field.member.name !== value.member.name) continue;
        const login = this.loginInput(input, env);
        if (login) return field === saved ? login : { name: login.name, folded: true };
      }
      return;
    };
    for (const step of before) {
      if (step.when) continue;
      if (step.kind === 'require') {
        const name = proof(step.condition, row);
        if (name) return name;
      }
      // The first matching row also satisfies its filter. A projection
      // could replace the saved address, so only accept the row itself.
      if (step.kind === 'let' && step.name.name === row && step.value.kind === 'first') {
        const query = step.value.source;
        if (query.kind !== 'query' || query.map || !query.where) continue;
        const name = proof(query.where, query.item.name);
        if (name && name.name !== query.item.name) return name;
      }
    }
    return;
  }

  /** The `password:` of an `add` of who signs in: the api's `input`, and nothing else. */
  private keepPassword(statement: Statement & { kind: 'add' }, value: Expr, env: Env, block: Block): void {
    const c = this.c;
    const api = block.api;
    const binding = value.kind === 'name' ? env.vars.get(value.name) : undefined;
    // Whatever is wrong with it, this is where the input was meant to go: it is not also said to be unused.
    if (api?.password) api.password.kept = true;
    if (!api?.password || value.kind !== 'name' || binding?.kind !== 'input' || binding.type.kind !== 'Password') {
      c.report('bad-password', value.span, 'A password is stored from an `input` of this api, as it is: `input password: Password`, then `password: password`.');
      return;
    }
    if (block.loop) c.report('bad-password', value.span, 'One password is for one person: this `add` cannot be inside `for`.');
    if (api.password.stored) c.report('bad-password', value.span, 'One password is for one person: another `add` here already stores it.');
    api.password.stored = true;
    c.sanctioned.add(value);
    c.check(value, env);
    const login = typeof c.signIn === 'object' && c.signIn.username ? 'username' : 'email';
    const email = statement.fields.find((field) => field.name.name === login)?.value;
    const input = email && (this.loginInput(email, env) ?? this.checkedLogin(email, env, api, statement));
    if (input) {
      api.register = { email: input.name, password: value.name };
      if (input.folded && typeof c.signIn === 'object' && (c.signIn.exactUsername === true || c.signIn.exactUsername === 'distinct')) api.register.manual = true;
    }
  }

  private literals(): Env {
    return { vars: new Map(), facts: new Set() };
  }

  private bound(expr: Expr): boolean {
    if (expr.kind === 'number' || expr.kind === 'name') return true;
    if (expr.kind === 'negate') return this.bound(expr.operand);
    if (expr.kind === 'duration') return true;
    return expr.kind === 'binary' && ['+', '-', '*', '/'].includes(expr.op) && this.bound(expr.left) && this.bound(expr.right);
  }

  // A missing value or empty list doesn't say what a later reply can contain.
  // Keep the populated type and every field that might be absent on either path.
  private fillReply(first: Type, next: Type): Type {
    if (first.kind === 'none') return optional(next);
    if (next.kind === 'none') return optional(first);
    if (first.kind === 'optional' || next.kind === 'optional') {
      const of = this.fillReply(bare(first), bare(next));
      return first.kind === 'optional' && of === first.of ? first : optional(of);
    }
    if (first.kind === 'list' && next.kind === 'list') {
      if (first.of.kind === 'error') return next;
      const of = this.fillReply(first.of, next.of);
      return of === first.of ? first : { kind: 'list', of };
    }
    if (first.kind !== 'record' || !first.name.startsWith('{') || next.kind !== 'record') return first;
    const fields = new Map(this.c.fieldsOf(first.name));
    const source = this.c.fieldsOf(next.name);
    let changed = false;
    for (const [name, field] of fields) {
      const from = source.get(name);
      if (!from) continue;
      const filled = this.fillReply(field, from);
      if (filled !== field) {
        fields.set(name, filled);
        changed = true;
      }
    }
    return changed ? this.c.shape(fields) : first;
  }

  private reply(api: ApiTypes, block: Block): void {
    const empties = block.returns.filter((entry) => entry.empty);
    const given = block.returns.filter((entry) => entry.type);
    // `{} as T` says what the reply is, as much as a `return` with all of it does.
    for (const entry of empties) {
      if (!entry.as) continue;
      if (this.c.records.has(entry.as.name)) given.push({ ...entry, type: { kind: 'record', name: entry.as.name } });
      else this.c.diagnostics.unknown('unknown-type', entry.as.span, `There is no type \`${entry.as.name}\`.`, entry.as.name, [...this.c.records.keys()]);
    }
    // Only `{}`: a reply with no fields.
    if (!given.length && empties.length) given.push({ span: empties[0]!.span, type: this.c.shape(new Map()) });
    const first = given[0];
    if (!first) return;
    let type = first.type!;
    for (const next of given.slice(1)) {
      const have = next.type!;
      const nullable = [type, have].some((one) => one.kind === 'optional' || one.kind === 'none');
      type = this.fillReply(type, have);
      const [a, b] = [bare(type), bare(have)];
      if (a.kind === 'none') type = have;
      else if (b.kind !== 'none' && mismatch(this.c, b, a, true) && mismatch(this.c, a, b, true)) {
        // Two objects written here may each be `none` in fields where the other is not.
        const written = a.kind === 'record' && b.kind === 'record' && a.name.startsWith('{') && b.name.startsWith('{');
        const both = written ? this.c.unite(a, b) : undefined;
        if (both) type = both;
        else this.c.report('type-mismatch', next.span, `Every \`return\` gives the same kind of value, with the same fields: ${typeName(a)} or ${typeName(b)}.`);
      }
      if (nullable) type = optional(type);
    }
    const last = api.decl.body.at(-1);
    const sure = last?.kind === 'return' && !last.when && block.returns.every((entry) => entry.type || entry.empty);
    if (empties.length) type = this.emptied(type, empties);
    api.reply = sure || type.kind === 'none' ? type : optional(type);
    api.added = block.returns.every((entry) => entry.added || entry.empty);
  }

  /** The reply of an api that can also answer `{}`: every field of it may be left out, so may be `none`. */
  private emptied(type: Type, empties: Block['returns']): Type {
    const c = this.c;
    const record = bare(type);
    if (record.kind === 'error') return type;
    if (record.kind !== 'record') {
      c.report('type-mismatch', empties[0]!.span, `\`{}\` is a reply with no fields, so every other \`return\` here gives an object, not ${typeName(record)}.`);
      return ERROR;
    }
    const fields = c.fieldsOf(record.name);
    const required = [...fields].filter(([, field]) => field.kind !== 'optional' && field.kind !== 'none').map(([name]) => name);
    // What is sent is `null` in every field, as `none` always is.
    for (const entry of empties) this.result.empties.set(entry.empty!, [...fields.keys()]);
    if (!required.length) return type;
    if (!record.name.startsWith('{')) {
      c.report('type-mismatch', empties[0]!.span, `\`{}\` leaves every field out, so every field of \`${record.name}\` has to be optional, and ${required.map((name) => `\`${name}\``).join(', ')} ${required.length === 1 ? 'is' : 'are'} not. Write them \`Type?\`.`);
      return ERROR;
    }
    const loose = c.shape(new Map([...fields].map(([name, field]): [string, Type] => [name, optional(field)])));
    return type.kind === 'optional' ? optional(loose) : loose;
  }

  // Flows

  private declareFlows(): void {
    for (const decl of this.c.program.flows) {
      const { name } = decl.name;
      if (this.result.flows.has(name)) {
        this.c.duplicate(decl.name, 'a flow');
        continue;
      }
      const params = new Map<string, ParamTypes>();
      for (const param of decl.params) {
        const type = this.c.resolve(param.type);
        const value = bare(type);
        const table = this.tableFor(type);
        if (params.has(param.name.name)) this.c.duplicate(param.name, 'a parameter');
        let wrong = true;
        if (value.kind === 'record' && !table) {
          this.c.report('bad-param', param.type!.span, `A flow takes table items and single values, and no table holds \`${value.name}\`.`);
        } else if (value.kind === 'list') {
          this.c.report('bad-param', param.type!.span, 'A flow takes table items and single values, not lists. Use `for` inside it.');
        } else if (table && type.kind === 'optional') {
          this.c.report('bad-param', param.type!.span, 'A table item passed to a flow cannot be `?`: run the flow only `when` there is one.');
        } else wrong = false;
        params.set(param.name.name, wrong ? { type: ERROR } : { type, table });
      }
      if (decl.every && decl.params.length) {
        this.c.report('bad-param', decl.params[0]!.name.span, 'A flow with `every` takes no parameters: find its items with `for`.');
      }
      this.result.flows.set(name, { decl, params });
    }
  }

  private checkFlow({ decl, params }: FlowTypes): void {
    const env = this.start();
    this.flow = decl.name.name;
    for (const param of decl.params) {
      const { type, table } = params.get(param.name.name)!;
      this.c.define(env, param.name, type, 'param');
      const binding = env.vars.get(param.name.name)!;
      if (table) binding.rows = table;
      // Followed as an input is, so that a `run` can tell where its arguments end up.
      if (binding.kind === 'param') binding.from = [{ input: param.name.name, path: [] }];
    }
    for (const name of decl.lost) if (!env.vars.has(name)) env.vars.set(name, { type: ERROR, kind: 'let' });
    this.statements(decl.body, { env, context: 'flow', removed: new Map(), ran: new Set(), returns: [] });
    this.readsRemoved(decl.body);
  }

  /**
   * A step that reads a removed item ends the flow, so one written after its `remove` never runs. A
   * `remove` with `when` may not have happened, and is left to run time.
   */
  private readsRemoved(statements: Statement[]): void {
    statements.forEach((statement, index) => {
      if (statement.kind === 'for') this.readsRemoved(statement.body);
      if (statement.onFail) this.readsRemoved(statement.onFail.steps);
      if (statement.kind !== 'remove' || statement.when) return;
      const { name } = statement.target;
      const later = statements.slice(index + 1).find((next) => namesUsed([next]).has(name));
      // Changing it or removing it again is already reported where it is written.
      const changes = later && (later.kind === 'set' || later.kind === 'remove') && later.target.name === name;
      if (later && !changes) this.c.report('not-allowed', later.span, `\`${name}\` was removed above, so this step would end the flow. Move it before \`remove ${name}\`.`);
    });
  }

  /** `when item != none` cannot save a step from an item that was never added: reading it ends the flow. */
  private testedForNone(name: string, rest: Statement[]): void {
    const is = (expr: Expr, wanted: string) => expr.kind === 'name' && expr.name === wanted;
    const tests = (expr: Expr): boolean => {
      if (expr.kind !== 'binary') return false;
      const { op, left, right } = expr;
      if ((op === '==' || op === '!=') && ((is(left, name) && is(right, 'none')) || (is(right, name) && is(left, 'none')))) return true;
      return tests(left) || tests(right);
    };
    for (const statement of rest) {
      if (statement.when && tests(statement.when)) {
        this.c.report('not-allowed', statement.when.span, `\`${name}\` was added with \`when\`, and a step that reads it when it was not ends the flow. Repeat that condition instead of testing \`${name}\`.`);
      }
      if (statement.kind === 'for') this.testedForNone(name, statement.body);
    }
  }

  // Statements

  private statements(statements: Statement[], block: Block): void {
    // A successful check applies to every remaining row. Keep it local to
    // this sequence: an inner loop may change a table between iterations.
    const columns = new Map<string, Set<string>>();
    const invalidate = (step: Statement): void => {
      if (!columns.size) return;
      if (step.kind === 'for') step.body.forEach(invalidate);
      if (step.kind === 'run' || step.retry || step.onFail) columns.clear();
      const table = this.result.tableOf.get(step);
      if (table && step.kind === 'add') columns.delete(table);
      if (table && step.kind === 'set') columns.get(table)?.delete(step.field.name);
    };
    statements.forEach((statement, index) => {
      this.statement(statement, block, statements.slice(index + 1), columns);
      invalidate(statement);
    });
  }

  private statement(statement: Statement, block: Block, rest: Statement[], columns: Map<string, Set<string>>): void {
    const c = this.c;
    const { env, context } = block;
    const misplaced = this.misplaced(statement, context, block.loop);
    if (misplaced) {
      c.report('not-allowed', { ...statement.span, length: (statement.kind === 'post' ? 'POST' : statement.kind).length }, misplaced);
      // Its name is still declared, so that reading it is not a second mistake.
      if (statement.kind === 'load' || statement.kind === 'input') env.vars.set(statement.name.name, { type: ERROR, kind: 'let' });
      return;
    }
    if (block.api?.decl.method === 'GET' && (statement.kind === 'add' || statement.kind === 'set' || statement.kind === 'remove' || statement.kind === 'run')) {
      c.report('not-allowed', { ...statement.span, length: statement.kind.length }, `A \`GET\` only reads, so it cannot \`${statement.kind}\`. Make this api a \`POST\`.`);
    }
    if (statement.retry && statement.kind !== 'send' && statement.kind !== 'post') {
      c.report('not-allowed', statement.retry.span, '`retry` goes on `send` or `POST`.');
    }

    if (statement.when) {
      if (statement.kind === 'allow' || statement.kind === 'input') {
        c.report('not-allowed', statement.when.span, `\`${statement.kind}\` cannot have \`when\`: take it out.`);
      } else c.condition(statement.when, env);
    }
    // A write or loop can clear a loaded field through another name.
    if (!['require', 'input', 'let', 'load', 'return'].includes(statement.kind)) env.requiredWhenPresent = undefined;
    // Others may have changed the rows while it waited, and a loop or a run changes them as it goes.
    if (statement.kind === 'for' || statement.kind === 'run' || statement.kind === 'wait' || statement.kind === 'ask') forget(env, 'wa');
    if (statement.kind === 'wait' || statement.kind === 'ask' || statement.retry) forgetSure(env);
    /** What holds while the statement runs. */
    const inner = statement.when ? c.child(env, c.facts(statement.when, env)[0]) : env;
    // A later step can repeat the same decisions, including in a nested loop.
    // Compare bindings, not expressions that could read a changed table.
    const decisions = statement.when && block.api ? conjuncts(statement.when).map(part => {
      const ref = part.kind === 'name' ? env.vars.get(part.name) : undefined;
      return ref?.type.kind === 'Bool' && (ref.kind === 'let' || ref.kind === 'input') ? ref : undefined;
    }) : undefined;
    if (decisions) {
      for (const [name, row] of env.vars) {
        if (row.addedWhen?.every(ref => decisions.includes(ref))) inner.facts.add(name);
      }
    }

    switch (statement.kind) {
      case 'allow':
      case 'input':
        break;
      case 'load': {
        if (context === 'flow' && statement.when) this.testedForNone(statement.name.name, rest);
        const type = c.resolve(statement.type);
        const table = this.stored(type, statement.type!, 'load');
        c.assign(statement.id, inner, ID, '`load`');
        if (table) this.result.tableOf.set(statement, table);
        c.define(env, statement.name, !table ? ERROR : statement.when && context === 'api' ? optional(bare(type)) : bare(type), 'load');
        // A missing row ends the request. Removal and calls that can change tables forget this fact.
        if (table && context === 'api' && !statement.when) env.facts.add(tablePresent(table));
        if (table) env.vars.get(statement.name.name)!.rows = table;
        break;
      }
      case 'require':
        c.condition(statement.condition, inner);
        c.show(statement.message, inner);
        if (statement.status && !REFUSALS.includes(statement.status.value)) {
          c.report('bad-status', statement.status.span, '`require` answers 409, or 400 (bad input), 403 (not allowed) or 404 (not there): `require cond else 400 "Message"`.', { expected: REFUSALS.map(String) });
        }
        if (!statement.when) {
          const condition = statement.condition;
          if (context === 'api') for (const part of conjuncts(condition)) {
            const checked = checkedColumn(part, env);
            if (!checked) continue;
            const fields = columns.get(checked.table) ?? new Set<string>();
            fields.add(checked.field);
            columns.set(checked.table, fields);
          }
          for (const fact of c.facts(condition, env)[0]) {
            env.facts.add(fact);
            const table = env.vars.get(fact)?.rows;
            if (table && env.facts.has(tableMatch(fact))) env.facts.add(tablePresent(table));
          }
          if (block.api && condition.kind === 'binary' && condition.op === 'or') c.rememberPresence(condition.left, condition.right, env, '==');
        } else if (block.api) {
          c.rememberRequired(statement.when, statement.condition, env);
          c.rememberPresence(statement.when, statement.condition, env, '!=');
        }
        break;
      case 'add': {
        const type = c.resolve(statement.type);
        const table = this.stored(type, statement.type!, 'add');
        this.fields(statement, type, inner, block);
        const record = bare(type);
        if (record.kind === 'record') for (const { name, value } of statement.fields) if (value.type?.kind !== 'Password') this.noteWritten(value, inner, record.name, name.name);
        if (table) this.result.tableOf.set(statement, table);
        // In a flow, one that was not added reads as removed: the step that reads it ends the flow.
        const item = !table ? ERROR : statement.when && context === 'api' ? optional(bare(type)) : bare(type);
        const { name } = statement.name;
        if (env.vars.get(name)?.kind === 'table') {
          const free = ['item', 'added', 'created'].find((word) => !env.vars.has(word)) ?? `new${name}`;
          const line = c.line(statement.name.span);
          const at = statement.name.span.column - 1;
          const fixed = `${line.slice(0, at)}${free}${line.slice(at + name.length)}`.trim();
          c.report('duplicate-name', statement.name.span, `\`${name}\` is the table. Give the new item a name of its own: \`${fixed}\``);
          env.vars.set(name, { type: item, kind: 'added' });
        } else c.define(env, statement.name, item, 'added');
        if (decisions?.every((ref): ref is Binding => !!ref)) env.vars.get(name)!.addedWhen = decisions;
        if (table) env.vars.get(statement.name.name)!.rows = table;
        if (context === 'flow' && statement.when) this.testedForNone(statement.name.name, rest);
        break;
      }
      case 'set':
        this.set(statement, block, inner);
        forget(env, 'w');
        const { value } = statement;
        if ((value.kind === 'name' && value.name === 'none') || value.type?.kind === 'optional' || value.type?.kind === 'none') forgetSure(env, statement.field.name);
        break;
      case 'remove': {
        const binding = this.item(statement, statement.target, inner, 'remove');
        if (!binding) break;
        this.result.tableOf.set(statement, binding);
        if (block.ran.has(statement.target.name)) {
          c.report('run-removed', statement.target.span, `A flow was run with \`${statement.target.name}\` above and reads it later: removing it would stop that flow. Remove it inside the flow.`);
        }
        const name = statement.target.name;
        block.removed.set(name, [...(block.removed.get(name) ?? []), decisionsFor(statement.when, block)]);
        forget(env, 'wa');
        break;
      }
      case 'run': {
        this.runFlow(statement, block, inner);
        if (!this.result.flows.has(statement.flow.name)) break;
        const args = statement.args.map((arg) => this.sources(arg, inner));
        // A flow's own runs are followed once every flow has been read.
        if (context === 'flow') this.handed.push({ from: this.flow, to: statement.flow.name, args });
        else this.written.push(...this.storedBy(statement.flow.name, args).map((entry) => ({ ...entry, span: statement.flow.span })));
        break;
      }
      case 'collect': {
        const type = c.resolve(statement.type);
        if (statement.when) c.report('not-allowed', statement.when.span, 'Put the condition on the entry instead, as in `append chosen = n when free`.');
        if (type.kind !== 'list' && type.kind !== 'error') c.report('bad-assign', statement.type.span, 'Declare a list as in `collect chosen: [Number]`.');
        const fresh = !env.vars.has(statement.name.name);
        c.define(env, statement.name, type, 'let');
        if (fresh) env.vars.get(statement.name.name)!.collection = true;
        this.result.lets.set(statement, type);
        break;
      }
      case 'append': {
        const target = inner.vars.get(statement.target.name);
        if (!target?.collection || target.type.kind !== 'list') {
          c.report('bad-assign', statement.target.span, 'Start a local list with `collect chosen: [Number]` before `append chosen = 1`.');
        } else c.assign(statement.value, inner, target.type.of, `An entry of \`${statement.target.name}\``);
        break;
      }
      case 'let': {
        const { value } = statement;
        let type: Type;
        if (value.kind === 'query') type = c.listOrTest(value, { ...inner, draw: value });
        else {
          type = c.check(value, { ...inner, draw: value });
          if (type.kind === 'none') type = ERROR;
        }
        const rows = c.rowsOf(value, env);
        if (statement.when) type = optional(type);
        this.result.lets.set(statement, type);
        const fresh = !env.vars.has(statement.name.name);
        c.define(env, statement.name, type, 'let', value);
        const named = env.vars.get(statement.name.name)!;
        if (fresh && block.api && !statement.when && named.kind === 'let') c.rememberAggregate(named, value, inner);
        if (block.api && !statement.when && type.kind === 'Bool') {
          if (fresh) named.alternatives = c.decisions(value, inner);
          // A copied field of an anonymous value cannot be reassigned. A nested
          // record may still point to a table row that a later statement edits.
          const facts = c.facts(value, env)[0];
          // A direct field is stable throughout an atomic request if no step
          // writes that field, even through another name or in a nested loop.
          const stable = new Set(facts.filter(path => path.includes('.')));
          if (stable.size) undone(block.api.decl.body, stable);
          const present = facts.filter(path => {
            if (path === 'user.id') return true;
            const parts = path.split('.');
            const binding = env.vars.get(parts[0]!);
            if (!binding || !['let', 'input', 'item'].includes(binding.kind)) return false;
            if (parts.length === 1) return true;
            const record = bare(binding.type);
            return parts.length === 2 && record.kind === 'record' && (stable.has(path) || (c.hidden.has(record.name) && record.name.startsWith('{')));
          });
          if (present.length) named.presentWhenTrue = present;
        }
        if (block.api && !statement.when && named.kind === 'let') named.loginInput = this.loginInput(value, inner);
        if (named.kind === 'let') Object.assign(named, { from: this.sources(value, inner), items: this.items(value, inner) });
        // Only a direct table read can establish this. A snapshot may outlive its rows.
        if (fresh && block.api && rows && value.kind === 'first') {
          const list = value.source.kind === 'query' ? value.source.source : value.source;
          if (list.kind === 'name' && list.name === rows && env.vars.get(rows)?.kind === 'table') {
            env.facts.add(tableMatch(statement.name.name));
          }
        }
        if (rows) env.vars.get(statement.name.name)!.rows = rows;
        if (c.added(value, env)) env.vars.get(statement.name.name)!.added = true;
        break;
      }
      case 'return': {
        // Only the false branch of an early reply reaches the following statements.
        if (statement.when) for (const fact of c.facts(statement.when, env)[1]) env.facts.add(fact);
        // `{}`, or `{} as T`: a reply with nothing in it, which `reply` settles once the others are known.
        const nothing = statement.fields ? !statement.fields.length : statement.value?.kind === 'object' && !statement.value.entries.length;
        if (nothing) {
          block.returns.push({ span: statement.value?.span ?? statement.span, empty: statement, as: statement.cast });
          if (!statement.when && rest.length) c.report('return-not-last', statement.span, '`return` ends the api, so it goes last. To reply early, write `return value when cond`.');
          break;
        }
        let type: Type | undefined;
        if (statement.fields) type = this.object(statement.fields, inner);
        else if (statement.value?.kind === 'query') type = this.c.listOrTest(statement.value, inner);
        else if (statement.value) type = c.check(statement.value, inner);
        if (statement.cast && statement.value) type = this.project(type!, statement.value, statement.cast);
        block.returns.push({ type, span: statement.value?.span ?? statement.span, added: !!statement.value && c.added(statement.value, env) });
        if (!statement.when && rest.length) {
          c.report('return-not-last', statement.span, '`return` ends the api, so it goes last. To reply early, write `return value when cond`.');
        }
        break;
      }
      case 'wait':
        forgetFields(env.facts);
        break;
      case 'send':
        c.assign(statement.to, inner, { kind: 'Email' }, 'The address');
        c.show(statement.subject, inner);
        c.show(statement.body, inner);
        break;
      case 'post':
        this.address(statement.url);
        c.expand(statement.body, inner);
        for (const { name, value } of statement.body) {
          if (statement.body.find((other) => other.name.name === name.name)!.name !== name) c.duplicate(name, 'a body field');
          if (c.isBare(value, inner) && value.kind === 'name') c.word(value, [...inner.vars.keys()]);
          else c.check(value, inner);
        }
        break;
      case 'ask':
        this.checkRole(statement.role);
        c.show(statement.question, inner);
        forgetFields(env.facts);
        break;
      case 'for': {
        // The loop comes round: what a `set` in it may empty is not sure at the next turn.
        for (const field of emptied(statement.body)) forgetSure(env, field);
        const { inner: body } = c.query(statement.query, inner, !statement.bulk);
        const table = c.rowsOf(statement.query.source, inner);
        if (table) this.result.tableOf.set(statement, table);
        const each = body.vars.get(statement.query.item.name);
        if (each) {
          each.from = this.items(statement.query.source, inner);
          const source = statement.query.source;
          each.inputItem = source.kind === 'name' && inner.vars.get(source.name)?.kind === 'input';
        }
        if (statement.bulk && !table && context === 'api') c.report('bad-assign', statement.query.source.span, '`remove x in ...` removes items of a table, and this list is not one.');
        if (!statement.body.length) c.report('syntax', statement.span, '`for` needs the steps it repeats indented under it.');
        // The loop comes round again, so what its steps undo does not hold at its start either.
        const above = [...(block.above ?? []), env.facts];
        for (const facts of above) undone(statement.body, facts);
        // An API visits each direct table row once. Clearing its own field
        // cannot change the next row. Aliases and delayed flows can.
        const direct = context === 'api' && statement.query.source.kind === 'name' && inner.vars.get(statement.query.source.name)?.kind === 'table';
        const record = direct && table ? this.result.tables.get(table) : undefined;
        if (direct && table) for (const field of columns.get(table) ?? []) {
          body.facts.add(`${statement.query.item.name}.${field}`);
        }
        undone(statement.body, body.facts, record ? { name: statement.query.item.name, record } : undefined);
        // Nothing to say about removing the items of what was just refused.
        if (statement.bulk && !table && context === 'api') break;
        this.statements(statement.body, { ...block, env: body, above, removed: new Map(block.removed), ran: new Set(block.ran), loop: true });
        break;
      }
    }

    if (statement.onFail) {
      if (statement.kind !== 'send' && statement.kind !== 'post') {
        c.report('not-allowed', statement.onFail.span, '`on fail` goes under a step that can fail: `send` or `POST`.');
      }
      const failed = c.child(inner);
      const above = [...(block.above ?? []), env.facts];
      forgetFields(failed.facts);
      this.statements(statement.onFail.steps, { ...block, env: failed, above, removed: new Map(block.removed), ran: new Set(block.ran) });
    }
    // A step that is tried again, or handled when it fails, takes time in which items change.
    if (statement.retry || statement.onFail) forgetFields(env.facts);
  }

  private misplaced(statement: Statement, context: 'api' | 'flow', loop?: boolean): string | undefined {
    const { kind } = statement;
    if (context === 'api') {
      if (loop && kind === 'return') return '`return` ends the api, so it cannot be inside `for`. Collect what you need with `x in list where ...` and return it after the loop.';
      if (loop && (kind === 'allow' || kind === 'input')) return `\`${kind}\` goes directly under \`api\`, not inside \`for\`.`;
      if (kind === 'wait' || kind === 'ask') return `An api answers at once, so it cannot \`${kind}\`. Put it in a \`flow\` and \`run\` that.`;
      if (kind === 'send' || kind === 'post') return `An api does not ${kind === 'send' ? 'send email' : 'call other services'}. Put it in a \`flow\` and \`run\` that.`;
      if (statement.onFail) return '`on fail` belongs in a `flow`.';
      return undefined;
    }
    if (kind === 'collect' || kind === 'append') return 'Build the list inside an api, as in `collect chosen: [Number]` under `api GET /plan`.';
    if (kind === 'require') return 'A flow has no `require`. Put `when condition` at the end of the steps that depend on it.';
    if (kind === 'input') return 'A flow has no `input`. Write parameters: `flow name(order: Order)`.';
    if (kind === 'allow') return 'A flow has no `allow`: only an api is called from outside.';
    if (kind === 'return') return 'A flow returns nothing: take `return` out.';
    return undefined;
  }

  private stored(type: Type, ref: TypeRef, what: string): string | undefined {
    if (type.kind === 'error') return undefined;
    const table = ref.optional ? undefined : this.tableFor(type);
    if (!table) {
      if (type.kind !== 'optional' && [...this.c.refusedTables.values()].includes(typeName(type))) return undefined;
      const tables = [...this.result.tables.values()];
      const record = typeName(bare(type));
      // What `users` calls it, where this is who signs in.
      const users = this.c.program.apps[0]?.users;
      const name = users?.type?.kind === 'named' && users.type.name === record ? users.table.name : `${record.toLowerCase()}s`;
      // At the end of the file that asks for it, where a line of its own is always a whole statement.
      const lines = this.c.lines.get(ref.span.file)!;
      const last = lines.at(-1)!;
      const added = `table ${name}: ${record}`;
      const fix = [{ line: lines.length, column: last ? last.length + 1 : 1, length: 0, replacement: last ? `\n${added}` : `${added}\n` }];
      this.c.report('bad-table', ref.span, `\`${what}\` works on a table, and no table holds \`${typeName(type)}\`. Declare one: \`table ${name}: ${record}\`.`, { expected: tables, fix, safe: true });
    }
    return table;
  }

  private fields(statement: Statement & { kind: 'add' }, type: Type, env: Env, block: Block): void {
    const c = this.c;
    const record = bare(type);
    const fields = record.kind === 'record' ? c.records.get(record.name)! : undefined;
    const given = new Set<string>();
    // The `id` of the item spread is its own: this one gets a new one.
    if (!c.expand(statement.fields, env, ['id'])) return;
    // Only an `add` has to give it: a stored row never holds one.
    const password = record.kind === 'record' && record.name === c.password?.record ? c.password.field : undefined;
    for (const { name, value } of statement.fields) {
      if (given.has(name.name)) c.duplicate(name, 'a field');
      given.add(name.name);
      const wanted = fields?.get(name.name);
      if (password && name.name === password) this.keepPassword(statement, value, env, block);
      else if (fields && name.name === 'id') c.report('bad-assign', name.span, '`add` makes the `id` itself: take it out.');
      else if (fields && !wanted) c.diagnostics.unknown('unknown-field', name.span, `\`${typeName(record)}\` has no field \`${name.name}\`.`, name.name, [...fields.keys()]);
      else if (wanted) c.assign(value, env, wanted, `\`${name.name}\``);
      else if (!c.isBare(value, env)) c.check(value, env);
    }
    if (!fields) return;
    const member = typeof c.signIn === 'object' && c.signIn.defaultMember && record.kind === 'record' && c.signIn.record === record.name;
    const missing = [...fields].filter(([name, wanted]) => name !== 'id' && !(member && name === 'role') && wanted.kind !== 'optional' && wanted.kind !== 'error' && !given.has(name));
    if (password && !given.has(password)) {
      c.report('missing-field', statement.name.span, `This \`add\` leaves out \`${password}\`, which whoever can sign in starts with: \`input password: Password\` in an api, then \`${password}: password\`.`, { expected: [password] });
    }
    if (missing.length) {
      c.report('missing-field', statement.name.span, `This \`add\` leaves out ${missing.map(([name, wanted]) => `\`${name}: ${typeName(wanted)}\``).join(', ')}.`, {
        expected: missing.map(([name]) => name),
      });
    }
  }

  /** What each flow stores of its parameters, and what it hands on to other flows. */
  private kept = new Map<string, Written[]>();
  private handed: { from: string; to: string; args: Source[][] }[] = [];
  private flow = '';

  /** What `run name(...)` stores of the values these sources say it hands over. */
  private storedBy(name: string, args: Source[][]): Written[] {
    const params = this.result.flows.get(name)!.decl.params.map((param) => param.name.name);
    return (this.kept.get(name) ?? []).flatMap((entry) =>
      (args[params.indexOf(entry.input)] ?? []).map(({ input, path }) => ({ ...entry, input, path: [...path, ...entry.path] })),
    );
  }

  /** A flow also stores what the flows it runs do, however far on; a cycle adds nothing the second time. */
  private throughFlows(): void {
    const known = new Set<string>();
    const key = (flow: string, e: Written) => `${flow} ${e.input} ${e.path.join('.')} ${e.record}.${e.field}`;
    for (const [flow, entries] of this.kept) for (const entry of entries) known.add(key(flow, entry));
    for (let grew = true; grew; ) {
      grew = false;
      for (const { from, to, args } of this.handed) {
        for (const entry of this.storedBy(to, args)) {
          // A list handed on to itself would nest without end.
          if (entry.path.length > 8 || known.has(key(from, entry))) continue;
          known.add(key(from, entry));
          this.kept.get(from)!.push(entry);
          grew = true;
        }
      }
    }
  }

  private noteWritten(value: Expr, env: Env, record: string, field: string): void {
    // An object is not stored in a field, only what is in one.
    for (const source of this.sources(value, env)) if (!source.under) this.written.push({ ...source, record, field, span: value.span });
  }

  /** The inputs that `expr` can be, unchanged: renamed, defaulted or chosen between, but not computed with. */
  private sources(expr: Expr, env: Env): Source[] {
    switch (expr.kind) {
      case 'name': {
        const binding = env.vars.get(expr.name);
        return binding?.kind === 'input' ? [{ input: expr.name, path: [] }] : (binding?.from ?? []);
      }
      case 'member':
        return this.sources(expr.object, env).flatMap(({ input, path, under }) => {
          if (!under) return [{ input, path: [...path, expr.member.name] }];
          const [first, ...rest] = under;
          if (first !== expr.member.name) return [];
          return [rest.length ? { input, path, under: rest } : { input, path }];
        });
      // What an object written here was given is found again by reading the field.
      case 'object':
        return expr.entries.flatMap(({ name, value }) => this.sources(value, env).map((source) => ({ ...source, under: [name.name, ...(source.under ?? [])] })));
      case 'else':
        return [...this.sources(expr.value, env), ...this.sources(expr.otherwise, env)];
      case 'cond':
        return [...this.sources(expr.then, env), ...this.sources(expr.otherwise, env)];
      case 'as':
        return this.c.records.has(expr.format.name) ? this.sources(expr.operand, env) : [];
      default:
        return [];
    }
  }

  /** The same for the items of the list `expr`, which may be filtered, sorted or named on the way. */
  private items(expr: Expr, env: Env): Source[] {
    const inside = ({ input, path }: Source): Source => ({ input, path: [...path, '[]'] });
    switch (expr.kind) {
      case 'name': {
        const binding = env.vars.get(expr.name);
        return binding?.kind === 'input' ? [inside({ input: expr.name, path: [] })] : (binding?.items ?? this.sources(expr, env).map(inside));
      }
      case 'else':
        return [...this.items(expr.value, env), ...this.items(expr.otherwise, env)];
      case 'cond':
        return [...this.items(expr.then, env), ...this.items(expr.otherwise, env)];
      case 'as':
        return this.c.records.has(expr.format.name) ? this.items(expr.operand, env) : [];
      case 'query': {
        const each = this.items(expr.source, env);
        if (!expr.map) return each;
        const vars = new Map(env.vars).set(expr.item.name, { type: ERROR, kind: 'item', from: each });
        return this.sources(expr.map, { ...env, vars });
      }
      default:
        return this.sources(expr, env).map(inside);
    }
  }

  /** The table of the item `name`, when it is one that can be changed. */
  private item(statement: Statement, name: Name, env: Env, verb: string): string | undefined {
    const binding = env.vars.get(name.name);
    const items = [...env.vars].filter(([item, entry]) => item !== name.name && entry.rows && entry.type.kind !== 'list').map(([item]) => item);
    if (!binding) {
      this.c.diagnostics.unknown('unknown-name', name.span, `There is nothing called \`${name.name}\` here.`, name.name, items);
      return undefined;
    }
    if (binding.type.kind === 'error') return undefined;
    if (!binding.rows || bare(binding.type).kind === 'list') {
      const all = verb === 'remove' && binding.kind === 'table' ? ` To remove every match, write \`remove x in ${name.name} where ...\`.` : '';
      this.c.report('bad-assign', name.span, `\`${verb}\` works on one item of a table, from \`load\`, \`add\`, \`for\`, \`first(...)\` or a parameter, and \`${name.name}\` is not one.${all}`, { expected: items });
      return undefined;
    }
    this.c.value({ kind: 'name', name: name.name, span: name.span }, env);
    if (binding.type.kind === 'optional') this.result.maybe.add(statement);
    return binding.rows;
  }

  private set(statement: Statement & { kind: 'set' }, block: Block, env: Env): void {
    const c = this.c;
    const { target, field, value } = statement;
    const table = this.item(statement, target, env, 'set');
    if (!table) {
      if (!c.isBare(value, env)) c.check(value, env);
      return;
    }
    this.result.tableOf.set(statement, table);
    const removals = block.removed.get(target.name);
    if (removals) {
      const edits = decisionsFor(statement.when, block);
      if (removals.some(remove => !exclusive(remove, edits))) {
        c.report('bad-assign', target.span, `\`${target.name}\` was removed above. Move this \`set\` before \`remove ${target.name}\` or use mutually exclusive conditions.`);
      }
    }
    const record = this.result.tables.get(table)!;
    const fields = c.records.get(record)!;
    const wanted = fields.get(field.name);
    if (field.name === 'id') c.report('bad-assign', field.span, 'The `id` of an item cannot be changed.');
    else if (field.name === 'username' && typeof c.signIn === 'object' && c.signIn.username && record === c.signIn.record) c.report('bad-assign', field.span, 'The username stays fixed. Use `set person.name = displayName` with a separate `name: Text` field.');
    else if (field.name === c.password?.field && record === c.password.record) c.report('bad-password', field.span, typeof c.signIn === 'object' && c.signIn.username ? 'Remove this `set`. Only `add` writes a username password: `password: password`.' : 'Only `add` writes a password: take this line out. Changing one is built in: "Email me a code instead" on the sign-in screen.');
    else if (!wanted) c.diagnostics.unknown('unknown-field', field.span, `\`${record}\` has no field \`${field.name}\`.`, field.name, [...fields.keys()]);
    if (!wanted || field.name === 'id') {
      if (!c.isBare(value, env)) c.check(value, env);
      return;
    }
    c.assign(value, env, wanted, `\`${target.name}.${field.name}\``);
    this.noteWritten(value, env, record, field.name);
    // Another name may hold the same item, so what was known of this field is forgotten under all of them.
    for (const [name, binding] of block.env.vars) {
      if (binding.rows !== table) continue;
      const path = `${name}.${field.name}`;
      for (const facts of [block.env.facts, ...(block.above ?? [])]) for (const fact of facts) if (fact === path || fact.startsWith(`${path}.`)) facts.delete(fact);
    }
    const type = value.type;
    // In a flow a `let` keeps what it had, so writing the item says nothing about what the name holds.
    const kept = block.context === 'flow' && block.env.vars.get(target.name)?.kind === 'let';
    if (!kept && !statement.when && wanted.kind === 'optional' && type && !['optional', 'none', 'error'].includes(type.kind)) {
      block.env.facts.add(`${target.name}.${field.name}`);
    }
  }

  private runFlow(statement: Statement & { kind: 'run' }, block: Block, env: Env): void {
    const c = this.c;
    const flow = this.result.flows.get(statement.flow.name);
    if (!flow) {
      c.diagnostics.unknown('unknown-flow', statement.flow.span, `There is no flow \`${statement.flow.name}\`.`, statement.flow.name, [...this.result.flows.keys()]);
      for (const arg of statement.args) if (!c.isBare(arg, env)) c.check(arg, env);
      return;
    }
    const params = [...flow.params];
    if (params.length !== statement.args.length) {
      const signature = params.map(([name, param]) => `${name}: ${typeName(param.type)}`).join(', ');
      c.report('wrong-arg-count', statement.flow.span, `\`${statement.flow.name}\` takes ${params.length} argument${params.length === 1 ? '' : 's'}${signature ? ` (${signature})` : ''}, but got ${statement.args.length}.`);
    }
    statement.args.forEach((arg, index) => {
      const param = params[index];
      if (!param) {
        if (!c.isBare(arg, env)) c.check(arg, env);
        return;
      }
      const [name, { type, table }] = param;
      c.assign(arg, env, type, `The parameter \`${name}\``, 'wrong-arg-type');
      if (!table || arg.type?.kind === 'error') return;
      if (c.rowsOf(arg, env) !== table) {
        c.report('wrong-arg-type', arg.span, `\`${statement.flow.name}\` reads this item from the table \`${table}\` later, so pass one that is stored: from \`load\`, \`add\`, \`for\` or a parameter.`);
      } else if (arg.kind === 'name') {
        if (block.removed.has(arg.name)) c.report('run-removed', arg.span, `\`${arg.name}\` was removed above, so the flow would find nothing.`);
        block.ran.add(arg.name);
      }
    });
  }

  private address(url: Expr): void {
    const bad = (message: string) => this.c.report('bad-url', url.span, message);
    if (url.kind !== 'string') return void bad('The address of a `POST` is written out in quotes.');
    if (url.parts.some((part) => typeof part !== 'string')) return void bad('The address of a `POST` is fixed: no `{}` in it. Send values in the body.');
    const text = url.parts.join('');
    if (!/^https:\/\//i.test(text)) return void bad('The address of a `POST` starts with `https://`.');
    try {
      const parsed = new URL(text);
      if (parsed.username || parsed.password) bad('The address of a `POST` cannot contain a password.');
    } catch {
      bad('This is not an address.');
    }
  }

  /** `return {name: value}` makes a record with no `type` line. */
  /** `value as Type`: the item, or each item of the list, with only that type's fields. */
  private project(type: Type, value: Expr, to: Name): Type {
    const c = this.c;
    const wanted = c.records.get(to.name);
    if (!wanted) {
      c.diagnostics.unknown('unknown-type', to.span, `There is no type \`${to.name}\`.`, to.name, [...c.records.keys()]);
      return ERROR;
    }
    // An empty literal has no row to project. The declared type supplies its fields.
    if (value.kind === 'list' && !value.items.length) {
      value.type = { kind: 'list', of: { kind: 'record', name: to.name } };
      return value.type;
    }
    const list = bare(type);
    const item = list.kind === 'list' ? list.of : list;
    if (item.kind === 'error') return ERROR;
    if (to.list && list.kind !== 'list') {
      c.report('type-mismatch', to.span, `\`as [${to.name}]\` is for a list, and this is one item: write \`as ${to.name}\`.`);
      return ERROR;
    }
    if (item.kind !== 'record') {
      c.report('type-mismatch', to.span, `\`as ${to.name}\` picks fields of an item or a list of items, not of ${typeName(type)}.`);
      return ERROR;
    }
    const have = c.fieldsOf(item.name);
    // What is written out for this type has no more fields than it: an extra one is a slip, not something to leave out.
    if (built(value)) {
      // What a `...` brought along is left out without a word, as it is of the item itself.
      const spread = spreadIn(value);
      const extra = [...have.keys()].filter((name) => !wanted.has(name) && !spread.has(name));
      if (extra.length) c.report('type-mismatch', to.span, `\`${to.name}\` has no field ${extra.map((name) => `\`${name}\``).join(', ')}, which this builds. Add it to the type, or leave it out here.`);
    }
    for (const [name, field] of wanted) {
      const own = have.get(name);
      if (!own) c.report('type-mismatch', to.span, `\`${item.name}\` has no field \`${name}\`, so it cannot be sent as \`${to.name}\`.`);
      // Objects built here, at any depth, fit a type by their fields, as they do in `add`.
      else if (!c.fits(own, field)) c.report('type-mismatch', to.span, `\`${name}\` is ${typeName(own)} in \`${item.name}\` but ${typeName(field)} in \`${to.name}\`.${c.differs(own, field)}`);
    }
    this.result.casts.set(value, [...wanted.keys()]);
    this.result.castTo.set(value, to.name);
    const record: Type = { kind: 'record', name: to.name };
    const result: Type = list.kind === 'list' ? { kind: 'list', of: record } : record;
    return type.kind === 'optional' ? optional(result) : result;
  }

  private object(entries: Entry[], env: Env): Type {
    const c = this.c;
    const fields = new Map<string, Type>();
    if (!c.expand(entries, env)) return ERROR;
    for (const { name, value, cast } of entries) {
      if (fields.has(name.name) || name.name === '__proto__') c.duplicate(name, 'a field');
      if (value.kind === 'query') fields.set(name.name, this.c.listOrTest(value, env));
      else if (c.isBare(value, env) && value.kind === 'name') {
        c.word(value, [...env.vars.keys()]);
        fields.set(name.name, value.type ?? ERROR);
      } else fields.set(name.name, value.kind === 'cond' ? c.listed(value, env, undefined, name.name) : c.check(value, env));
      if (cast) fields.set(name.name, this.project(fields.get(name.name)!, value, cast));
    }
    return c.shape(fields);
  }
}

/** A successful request must have passed every earlier unconditional requirement.
 * Only repeat direct presence checks of immutable inputs, never values read from rows. */
export function guaranteedCreation(api: ApiDecl, add: Statement): boolean {
  if (!add.when) return true;
  const inputs = new Set(api.body.flatMap(step => step.kind === 'input' ? [step.name.name] : []));
  const present = (part: Expr): string | undefined => {
    if (part.kind !== 'binary' || part.op !== '!=') return;
    const { left, right } = part;
    if (left.kind === 'name' && inputs.has(left.name) && right.kind === 'name' && right.name === 'none') return left.name;
    return;
  };
  const required = new Set<string>();
  for (const step of api.body) {
    if (step === add) return conjuncts(add.when).every(part => {
      const name = present(part);
      return name !== undefined && required.has(name);
    });
    if (step.kind !== 'require' || step.when) continue;
    for (const part of conjuncts(step.condition)) {
      const name = present(part);
      if (name !== undefined) required.add(name);
    }
  }
  return false;
}

/** The fields of these built objects that a `...` brought, rather than being written out. */
export const spreadIn = (value: Expr): Set<string> =>
  new Set(
    value.kind === 'object'
      ? value.entries.filter((entry) => entry.spreadOf).map((entry) => entry.name.name)
      : value.kind === 'query' && value.map
        ? spreadIn(value.map)
        : value.kind === 'cond'
          ? [...spreadIn(value.then), ...spreadIn(value.otherwise)]
          : [],
  );

/** Whether the objects of this value are written here, rather than items that exist. */
const built = (value: Expr): boolean =>
  value.kind === 'object' || (value.kind === 'query' && !!value.map && built(value.map)) || (value.kind === 'cond' && (built(value.then) || built(value.otherwise)));

/** `not any(x in rows where x.value == none)` checks the whole table. */
function checkedColumn(expr: Expr, env: Env): { table: string; field: string } | undefined {
  if (expr.kind !== 'not') return;
  const test = expr.operand;
  if (test.kind !== 'binary' || test.op !== '>' || test.left.kind !== 'count' || !test.left.any) return;
  const query = test.left.source;
  if (query.kind !== 'query' || query.limit || query.map || query.source.kind !== 'name') return;
  const table = query.source.name;
  if (env.vars.get(table)?.kind !== 'table') return;
  const condition = query.where;
  if (condition?.kind !== 'binary' || condition.op !== '==' || condition.right.kind !== 'name' || condition.right.name !== 'none') return;
  const field = condition.left;
  if (field.kind === 'member' && field.object.kind === 'name' && field.object.name === query.item.name) {
    return { table, field: field.member.name };
  }
}

/** Drops what was known about fields of items: the items may have changed. */
function forgetFields(facts: Set<string>): void {
  for (const fact of facts) if (fact.includes('.')) facts.delete(fact);
}

/** The fields that a `set` among these steps may leave empty: any but a written value, or sums on the field itself. */
function emptied(statements: Statement[]): string[] {
  return statements.flatMap((statement) => {
    if (statement.kind === 'for') return emptied(statement.body);
    if (statement.kind !== 'set') return statement.onFail ? emptied(statement.onFail.steps) : [];
    const kept = (value: Expr): boolean =>
      value.kind === 'number' || value.kind === 'string' || (value.kind === 'member' && value.member.name === statement.field.name && value.object.kind === 'name' && value.object.name === statement.target.name) || (value.kind === 'binary' && kept(value.left) && kept(value.right));
    return kept(statement.value) ? [] : [statement.field.name];
  });
}

interface Decision {
  binding: Binding;
  field: string | undefined;
  value: string | null;
  equal: boolean;
}

/** Only comparisons against fixed values on a stable binding can rule out a prior removal. */
function decisionsFor(when: Expr | undefined, block: Block): Decision[] {
  const api = block.api;
  if (!when || !api) return [];
  const result: Decision[] = [];
  for (const part of conjuncts(when)) {
    if (part.kind !== 'binary' || (part.op !== '==' && part.op !== '!=')) continue;
    const { left, right } = part;
    let value: string | null;
    if (right.kind === 'name' && right.name === 'none') value = null;
    else if (right.kind === 'name' && right.ref === 'choice') value = right.name;
    else if (right.kind === 'string' && left.type && bare(left.type).kind === 'Text'
      && right.parts.every(part => typeof part === 'string')) value = right.parts.join('');
    else continue;
    const root = left.kind === 'member' ? left.object : left;
    if (root.kind !== 'name') continue;
    const binding = block.env.vars.get(root.name);
    if (!binding || !['input', 'let', 'item'].includes(binding.kind)) continue;
    const field = left.kind === 'member' ? left.member.name : undefined;
    if (field && binding.kind !== 'input' && !binding.inputItem) continue;
    result.push({ binding, field, value, equal: part.op === '==' });
  }
  return result;
}

function exclusive(remove: Decision[], edit: Decision[]): boolean {
  return remove.some(a => edit.some(b => a.binding === b.binding && a.field === b.field &&
    (a.value === b.value ? a.equal !== b.equal : a.equal && b.equal)));
}

/** Drops what these steps, and those under them, may undo. */
function undone(statements: Statement[], facts: Set<string>, row?: { name: string; record: string }): void {
  // Only direct loads in this loop prove which table a later write targets.
  const loaded = new Map<string, string>();
  for (const statement of statements) {
    if (row && statement.kind === 'load' && statement.type?.kind === 'named') loaded.set(statement.name.name, statement.type.name);
    if (statement.kind === 'wait' || statement.kind === 'ask' || statement.retry || statement.onFail) forgetFields(facts);
    if (statement.kind === 'set') {
      for (const fact of facts) {
        if (row && fact === `${row.name}.${statement.field.name}`) {
          const other = loaded.get(statement.target.name);
          if (statement.target.name === row.name || (other && other !== row.record)) continue;
        }
        if (fact.split('.').slice(1).includes(statement.field.name)) facts.delete(fact);
      }
    }
    if (statement.kind === 'for') undone(statement.body, facts);
    if (statement.onFail) undone(statement.onFail.steps, facts);
  }
}

/**
 * The limit that a `require` covering this write puts on an input, or on its length or count: `length(x) <= 300`,
 * `x >= 1`, alone, after `x == none or`, or joined with `and`.
 */
function requiredBound({ body, params }: ApiDecl, input: string, side: 'min' | 'max', span: Span, whole = false): { limit: number; span: Expr['span'] } | undefined {
  const named = (expr: Expr): boolean => (expr.kind === 'name' && expr.name === input) || (expr.kind === 'else' && named(expr.value));
  const sized = (expr: Expr): boolean => (expr.kind === 'func' && expr.fn === 'length' && named(expr.args[0]!)) || (expr.kind === 'count' && named(expr.source));
  const absent = (expr: Expr) => expr.kind === 'binary' && expr.op === '==' && named(expr.left) && expr.right.kind === 'name' && expr.right.name === 'none';
  const limit = (expr: Expr): number | undefined => {
    if (expr.kind !== 'binary') return undefined;
    if (expr.op === 'and') return limit(expr.left) ?? limit(expr.right);
    if (expr.op === 'or') return absent(expr.left) ? limit(expr.right) : undefined;
    if (!['<', '<=', '>', '>='].includes(expr.op)) return undefined;
    const reversed = expr.left.kind === 'number';
    const [value, bound] = reversed ? [expr.right, expr.left] : [expr.left, expr.right];
    const least = expr.op.startsWith('>') !== reversed;
    if (bound.kind !== 'number' || least !== (side === 'min') || !(named(value) || sized(value))) return undefined;
    // Whole inputs, lengths and counts have discrete bounds. For instance,
    // n < 1440 permits 1439, while n < 1440.5 also permits 1440.
    const n = Number(bound.value);
    if (!(sized(value) || (whole && value.kind === 'name')) || Math.abs(n) >= Number.MAX_SAFE_INTEGER) return n;
    if (expr.op.length === 1) return least ? Math.floor(n) + 1 : Math.ceil(n) - 1;
    return least ? Math.ceil(n) : Math.floor(n);
  };
  // A path parameter cannot change between a guard and a later write.
  // Only a direct write with that same equality as a conjunct is covered.
  const operation = (expr: Expr) => {
    if (expr.kind !== 'binary' || expr.op !== '==' || expr.left.kind !== 'name' || expr.right.kind !== 'string') return;
    const name = expr.left.name;
    const [value] = expr.right.parts;
    if (expr.right.parts.length === 1 && typeof value === 'string' && params.some(p => p.name === name)) return { name, value };
  };
  for (const [index, statement] of body.entries()) {
    if (statement.kind !== 'require') continue;
    if (statement.when) {
      const guard = operation(statement.when);
      if (!guard || !body.slice(index + 1).some(write => {
        const direct = (value: Expr) => value.span === span && value.kind === 'name' && value.name === input;
        if (!write.when || !(write.kind === 'set' && direct(write.value) ||
            write.kind === 'add' && write.fields.some(field => direct(field.value)))) return false;
        return conjuncts(write.when).some(part => {
          const match = operation(part);
          return match?.name === guard.name && match.value === guard.value;
        });
      })) continue;
    }
    const found = limit(statement.condition);
    if (found !== undefined) return { limit: found, span: statement.condition.span };
  }
  return undefined;
}
