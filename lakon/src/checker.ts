import type { Declaration, Entry, Expr, Field, Name, Program, Query, Screen, Step, Style, TypeDecl, TypeRef, View, ViewDecl, FieldRules } from './ast.ts';
import { ICON_NAMES, synonymOf } from './icons.ts';
import { closest, type Diagnostics, type Span } from './diagnostics.ts';
import { children, guardedStates, holdsFields, mentioned, namesRead, seedsOf, stepExprs, waits, needsShown, startsFromData } from './walk.ts';
import { apiFor, registrationFor, checkCalls, constant, type Call, type Sent } from './check-calls.ts';
import { checkServer, type InputTypes, type ServerTypes } from './check-server.ts';
import { checkApp, checkSignIn, type AppTypes, type SignIn } from './check-app.ts';
import { checkSite, declareContents, declarePages, lookup, NOT_ON_PAGE, NOT_ON_SCREEN, pageAction, type ContentTypes, type PageTypes, type SiteTypes } from './check-site.ts';
import { checkTyped } from './check-typed.ts';
import { checkPhotos } from './check-photo.ts';
import type { Note } from './emit-site.ts';
import { PAGE_VIEWS, RESERVED } from './parser.ts';
import { LONG_UNITS, UNITS } from './parser.ts';
import { assignable, bare, BOOL, category, ERROR, NUMBER, optional, PRIMITIVES, sureness, TEXT, typeName, unsure, type Primitive, type Type } from './types.ts';

/** For a list this describes every item. Record fields belong to this projection, not its structural type. */
type Whole = boolean | ReadonlyMap<string, Whole>;

export type Binding = {
  clearBox?: 'picker' | 'text';
  type: Type;
  kind: 'param' | 'data' | 'state' | 'let' | 'item' | 'field' | 'table' | 'input' | 'path' | 'user' | 'load' | 'added';
  /** A request-local list, extended by replacement so older snapshots stay fixed. */
  collection?: boolean;
  /** An integer by an input rule or by construction, even when typed as Money. */
  whole?: Whole;
  /** An immutable list binding with at least one item. */
  nonempty?: boolean;
  /** What a positive count of nonmissing items in an immutable list proves. */
  observations?: string;
  /** Facts guaranteed by this condition on immutable values. */
  presentWhenTrue?: string[];
  /** Any one of these immutable request decisions makes this boolean true. */
  alternatives?: Set<Binding>;
  /** Immutable decisions that together created this API row. */
  addedWhen?: Binding[];
  /** An item taken directly from a request list, never a stored row. */
  inputItem?: boolean;
  /** A screen lookup by a required row id cannot match a missing selection. */
  selection?: { name: string; binding: Binding };
  /** A nonempty snapshot guarantees a nonempty unique list or a present aggregate of required values. */
  presentForList?: { name: string; source: Binding; fact: string };
  /** A username input named by an immutable, identity-preserving alias. */
  loginInput?: { name: string; folded?: boolean };
  /** The table whose rows this is, or is a list of. */
  rows?: string;
  /** The expression returned for this data or list item, when there is only one possible source. */
  projection?: Expr;
  /** A list in the order its rows were added to a table. */
  added?: boolean;
  /** The inputs of an api whose value this can be, unchanged; and for a list, those its items can be. */
  from?: Source[];
  items?: Source[];
};

/** An input, or a part of one: `path` goes down through fields, with `[]` for an item of a list. */
export type Source = { input: string; path: string[]; under?: string[] };
// `under` is where in an object written here the value sits, such as the `text` of `{text: l.text}`.

export interface Env {
  vars: Map<string, Binding>;
  /** Paths such as `order.notes` known not to be `none` here. */
  facts: Set<string>;
  requiredByChoice?: Map<string, string[]>;
  requiredByDecision?: Map<Binding, Map<string, Binding>>;
  /** Stable local values checked when a particular request input is present. */
  localsWhenPresent?: Map<Binding, Map<string, Binding>>;
  /** Loaded fields guaranteed by an optional input during request validation. */
  requiredWhenPresent?: Map<string, string[]> | undefined;
  /** Form fields that may be empty here without that being an error: the test is skipped then. */
  lenient?: Set<string>;
  /** In a `data` line, where no `let` can name it, `first(list)` can be checked against `none` as it is. */
  firsts?: boolean;
  /** A server let can draw once per direct call or direct text interpolation. */
  draw?: Expr;
}

export interface Checked {
  notes: Note[];
  records: Map<string, Map<string, Type>>;
  rules: Map<string, Map<string, FieldRules>>;
  screens: Map<string, ScreenTypes>;
  /** The labels of choice words, where a type gives any. */
  labels?: ReadonlyMap<string, string>;
  /** What each `view` is given, as `screens` says of a screen. */
  views: Map<string, ScreenTypes>;
  /** The declaration of each, for what is written over `use`. */
  viewDecls: Map<string, ViewDecl>;
  server: ServerTypes;
  app?: AppTypes | undefined;
  site?: SiteTypes | undefined;
  pages: Map<string, PageTypes>;
  contents: Map<string, ContentTypes>;
  /** Which views screens use, and which pages. */
  surfaces: Map<string, Surface>;
  /** The `let` lines of pages that find what their address names, and send to "not found" without it. */
  found: Set<Declaration>;
  /** Records without a `type` line. */
  hidden: Map<string, Map<string, Type>>;
  replyShapes: ReadonlySet<string>;
}

/** Where views are drawn: a view of one's own may be on both. */
export interface Surface {
  screen: boolean;
  page: boolean;
}

export interface ScreenTypes {
  params: Map<string, Type>;
  data: Map<string, Type>;
  states: Map<string, Type>;
  /** A server decision may allow the first read only after a refresh. */
  firstReplies?: Map<string, string>;
  /** Declared type of each form field, by field node. */
  fields: Map<Field, Type>;
}

const LITERALS = new Map<string, Type>([
  ['none', { kind: 'none' }],
  ['now', { kind: 'DateTime' }],
  ['today', { kind: 'Date' }],
  ['true', BOOL],
  ['false', BOOL],
]);
/** Words from other languages, and what Lakon calls them. */
const FOREIGN = new Map([
  ['null', 'none'],
  ['nil', 'none'],
  ['undefined', 'none'],
  ['True', 'true'],
  ['False', 'false'],
]);
const TONES = ['muted', 'success', 'warning', 'danger'];
const STYLES_FOR: Record<string, string[]> = {
  text: ['title', 'heading', 'small', 'bold', ...TONES],
  badge: TONES,
  section: TONES,
  image: ['round', 'wide', 'small', 'square'],
  stat: TONES,
  button: ['danger', 'quiet', 'small'],
  row: ['spread'],
  list: ['numbered'],
  icon: TONES,
  progress: TONES,
};
/** What keeps something of its own on a screen, which a `view` does not. */
const HELD: View['kind'][] = ['form', 'field', 'search', 'select', 'toggle', 'date', 'pick', 'tick'];
/** Names React keeps for itself. */
const PROP_NAMES = ['key', 'ref', 'children'];
const KINDS = { param: 'parameter', data: 'data', state: 'state', let: '`let`', item: 'list item', field: 'field', table: 'table', input: 'input', path: 'path value', user: 'caller', load: '`load`', added: '`add`' };
/** As in `pure.ts`, which this package does not import. */
const RANGE_LIMIT = 10_000;
/** Lift a shared calendar unit out of a choice without converting between units. */
function durationChoice(part: Expr): { unit: (Expr & { kind: 'duration' })['unit']; amount: Expr } | undefined {
  if (part.kind === 'duration' && !part.times) {
    return { unit: part.unit, amount: { kind: 'number', value: String(part.amount), span: part.span } };
  }
  if (part.kind !== 'cond') return;
  const yes = durationChoice(part.then);
  const no = durationChoice(part.otherwise);
  if (yes && no && yes.unit === no.unit) {
    return { unit: yes.unit, amount: { ...part, then: yes.amount, otherwise: no.amount } };
  }
}

/** What makes arithmetic `none`. */
function madeFrom(expr: Expr): Expr[] {
  if (expr.kind === 'negate') return [expr.operand];
  if (expr.kind === 'func') return expr.fn === 'round' || expr.fn === 'floor' || expr.fn === 'ceil' || expr.fn === 'sqrt' ? expr.args : [];
  if (expr.kind !== 'binary' || !['+', '-', '*', '/'].includes(expr.op)) return [];
  if (expr.right.kind === 'duration') return [expr.left, ...(expr.right.times ? [expr.right.times] : [])];
  return [expr.left, expr.right];
}
const FORMATS = ['money', 'percent', 'decimal', 'date', 'time', 'datetime', 'ago', 'iso', 'word', 'weekday', 'month', 'longDate', 'grouped'];
/** The ways a value is typed, and shown with `as "..."`: calendar pieces make a `Date`, clock pieces a `Number`. */
const DAY_FORMATS = ['DD/MM/YYYY', 'MM/YYYY', 'DD MMM YYYY'];
const CLOCK_FORMATS = ['m:ss', 'H:mm', 'HH:mm'];
const ALL_FORMATS = '"DD/MM/YYYY", "DD MMM YYYY" or "MM/YYYY" for a `Date`, and "m:ss" (seconds), "HH:mm" or "H:mm" (minutes) for a `Number`';

/** What is wrong with a way to type that there is not. */
function noFormat(written: string): string {
  if (written === 'YYYY-MM-DD') return 'A box for `YYYY-MM-DD` is `typed` with nothing after it: take "YYYY-MM-DD" out.';
  const yearless = /^(DD[./ -]?MM|MM[./ -]?DD)$/.test(written);
  return `${yearless ? 'A date needs its year: write "DD/MM/YYYY". ' : ''}\`"${written}"\` is not one of the formats. Write ${ALL_FORMATS}.`;
}
/** Generated module names reserved for both screens and views. Only screens can also be called Index. */
const FILE_NAMES = ['types', 'params', '_app'];

/** A DateTime compares with a Date by the local calendar day. */
const dates = (a: Type, b: Type): boolean => {
  const groups = [category(a), category(b)];
  return groups.includes('Date') && groups.includes('DateTime');
};

export function check(program: Program, diagnostics: Diagnostics, lines: Map<string, string[]>, components: readonly string[] = []): Checked {
  return new Checker(program, diagnostics, lines).run(components);
}

/** A field that is there belongs to an item that is there. */
const present = (path: string): string[] => path.split('.').map((_, index, parts) => parts.slice(0, index + 1).join('.'));

const fieldsIn = (view: View): Field[] => (view.kind === 'field' ? [view.field] : view.children.flatMap(fieldsIn));

export const noWhole = (type: Type): string =>
  `\`whole\` only applies to Number or Money, not ${typeName(type)}. Take \`whole\` out.`;

/** The format that fits a value of each kind, for suggesting one. */
const FITTING: Partial<Record<Type['kind'], string>> = { Money: 'money', Date: 'date', DateTime: 'datetime' };
const APPLIES: Record<string, string[]> = {
  money: ['number'],
  moneyWhole: ['number'],
  percent: ['number'],
  decimal: ['number'],
  decimal2: ['number'],
  decimal3: ['number'],
  grouped: ['number'],
  date: ['Date', 'DateTime'],
  longDate: ['Date', 'DateTime'],
  time: ['DateTime'],
  datetime: ['DateTime'],
  ago: ['Date', 'DateTime'],
  iso: ['Date', 'DateTime'],
  word: ['choice'],
  weekday: ['Date', 'DateTime'],
  month: ['Date', 'DateTime'],
};

/** Whether an action among `views` reads `name`. */
const sendsName = (views: View[], name: string): boolean =>
  views.some((view) => [...seedsOf(view), ...(view.action ?? []).flatMap(stepExprs)].some((expr) => mentioned(expr).has(name)) || sendsName(view.children, name));

export class Checker {
  records = new Map<string, Map<string, Type>>();
  private includedTypes = new Map<string, Set<string>>();
  /** The `min`, `max` and `whole` of type fields. */
  rulesOfType = new Map<string, Map<string, FieldRules>>();
  screens = new Map<string, ScreenTypes>();
  views = new Map<string, ScreenTypes>();
  viewDecls = new Map<string, ViewDecl>();
  /** Set while a `view` is read. */
  private inView = false;
  pages = new Map<string, PageTypes>();
  contents = new Map<string, ContentTypes>();
  surfaces = new Map<string, Surface>();
  found = new Set<Declaration>();
  /** What the views being read are drawn on. */
  surface: Surface = { screen: true, page: false };
  /** The api being read, whose `allow anyone` gives it `visitor`. */
  api: { allow: string[]; visitor?: boolean } | undefined;
  program: Program;
  diagnostics: Diagnostics;
  current!: ScreenTypes;
  /** Records that have no `type` line: the caller, and what `return {...}` makes. */
  hidden = new Map<string, Map<string, Type>>();
  /** Shapes that are the items of `data` written without a type. */
  replyShapes = new Set<string>();
  /**
   * For each shape that `x in list: {...}` builds: where, and the field holding what is the item's own, such as
   * its `id`. No field when two places that build it differ.
   */
  private builds = new Map<string, { span: Span; item: string; own: boolean; field?: string }>();
  /** What screens ask of a server. */
  calls: Call[] = [];
  /** The request steps that send a form's fields. */
  formCalls = new Map<Step, Sent[]>();
  /** Fields a form may leave out because they are hidden. */
  hideable = new Set<string>();
  /** The `rows` of the form whose action is being checked. */
  private formRows = new Map<string, Field>();
  /** The tables that were refused, each with the type it was to hold. */
  readonly refusedTables = new Map<string, string>();
  /** States a path inserts that start out empty. */
  blank = new Set<Expr>();
  /** For each name that loads under a condition, the parts of it. */
  private readonly sharedChoices = new Map<string, string>();
  private readonly roleGates = new Map<string, Set<string>>();
  private gated = new Map<string, string[]>();
  private readonly loadInputs = new Map<string, string[]>();
  private readonly loadedValues = new Map<string, string[]>();
  emptyStates = new Set<string>();
  /** Every word of every choice type written anywhere in the project. */
  choiceWords = new Set<string>();
  notes: Note[] = [];

  lines: Map<string, string[]>;

  signIn: SignIn;
  app: AppTypes | undefined;
  publicScreens = new Set<string>();
  /** The screen being read. */
  screen = '';
  /** The rules of the fields of the form whose actions are being read. */
  formRules = new Map<string, NonNullable<Sent['rules']>>();
  /** Set while a flow is read. */
  inFlow = false;
  /** Set while an api or a flow is read. */
  inServer = false;
  server!: ServerTypes;

  constructor(program: Program, diagnostics: Diagnostics, lines: Map<string, string[]>) {
    this.lines = lines;
    this.program = program;
    this.diagnostics = diagnostics;
  }

  run(components: readonly string[]): Checked {
    // Only the account role can be a one-word choice. Keep named types and optional fields intact.
    const account = this.program.apps[0]?.users?.type;
    const person = account?.kind === 'named' && this.program.types.find((type) => type.name.name === account.name);
    if (person) for (const field of person.fields) {
      const ref = field.type;
      if (field.name.name === 'role' && ref?.kind === 'named' && !ref.optional && /^[a-z]/.test(ref.name)
        && !RESERVED.has(ref.name) && !['anyone', 'signedIn'].includes(ref.name)
        && !this.program.types.some((type) => type.name.name === ref.name)) {
        field.type = { kind: 'choice', optional: false, span: ref.span, options: [{ name: ref.name, span: ref.span }] };
      }
    }
    this.declareChoiceWords();
    this.declareTypes();
    this.contents = declareContents(this);
    this.signIn = checkSignIn(this);
    this.declarePasswords();
    this.inServer = true;
    const server = (this.server = checkServer(this));
    this.inServer = false;
    const screens = this.declareScreens();
    const pages = declarePages(this);
    const views = this.declareViews(components);
    this.drawnOn(screens, pages, views);
    const app = (this.app = checkApp(this));
    this.publicViews(screens);
    for (const screen of screens) this.checkScreen(screen);
    for (const page of pages) this.checkScreen(page);
    for (const view of views) this.checkDeclared(view);
    const site = checkSite(this, pages, server);
    // One `theme` colours both, unless each says its own.
    if (app && !app.theme && site?.theme) app.theme = { color: site.theme.color, ...(site.theme.character ? { character: site.theme.character } : {}) };
    if (site && !site.theme && app?.theme) site.theme = { ...app.theme };
    checkCalls(this, server);
    checkPhotos(this);
    for (const screen of this.program.screens) checkTyped(this, screen, this.screens.get(screen.name.name)!);
    const { pages: pageTypes, contents, surfaces, found } = this;
    return { records: this.records, rules: this.rulesOfType, screens: this.screens, views: this.views, viewDecls: this.viewDecls, server, app, site, pages: pageTypes, contents, surfaces, found, hidden: this.hidden, replyShapes: this.replyShapes, notes: this.notes };
  }

  /** A view is drawn where what uses it is; one nobody uses counts as a screen's, or a page's in a site alone. */
  private drawnOn(screens: Screen[], pages: Screen[], views: ViewDecl[]): void {
    for (const view of views) this.surfaces.set(view.name.name, { screen: false, page: false });
    const reach = (from: View[], on: keyof Surface) => {
      for (const { component } of uses(from)) {
        const surface = this.surfaces.get(component.name);
        if (!surface || surface[on]) continue;
        surface[on] = true;
        reach(this.viewDecls.get(component.name)!.views, on);
      }
    };
    for (const screen of screens) reach(screen.views, 'screen');
    for (const page of pages) reach(page.views, 'page');
    const alone = this.program.sites.length > 0 && !screens.length;
    for (const view of views) {
      const surface = this.surfaces.get(view.name.name)!;
      if (surface.screen || surface.page) continue;
      const on = alone ? 'page' : 'screen';
      surface[on] = true;
      reach(view.views, on);
    }
  }

  fieldsOf(record: string): Map<string, Type> {
    return this.records.get(record) ?? this.hidden.get(record)!;
  }

  report(code: string, span: Span, message: string, extra = {}): Type {
    this.diagnostics.report(code, span, message, extra);
    return ERROR;
  }

  /**
   * Writes each `...item` of an object out as that item's fields, so that everything that follows reads
   * them as if they had been written: a later field wins. `false` when one of them was reported.
   */
  expand(entries: Entry[], env: Env, skip: readonly string[] = []): boolean {
    if (!entries.some((entry) => entry.spread)) return true;
    let sound = true;
    const result = new Map<string, Entry>();
    const twice: Entry[] = [];
    for (const entry of entries) {
      if (!entry.spread) {
        const before = result.get(entry.name.name);
        // Two fields written with one name are still a slip.
        if (before && !before.spreadOf) twice.push(entry);
        else result.set(entry.name.name, entry);
        continue;
      }
      const { value, name } = entry;
      const named = (expr: Expr): boolean => expr.kind === 'name' || (expr.kind === 'member' && named(expr.object));
      const type = this.value(value, env);
      const item = bare(type);
      if (type.kind === 'error') sound = false;
      else if (item.kind !== 'record') {
        this.report('type-mismatch', value.span, `\`...\` writes out the fields of an item, not of ${typeName(type)}.`);
        sound = false;
      } else if (!named(value)) {
        this.report('type-mismatch', value.span, '`...` takes an item by its name, as in `...order`: give this a name with `let` first.');
        sound = false;
      } else {
        const fields = [...this.fieldsOf(item.name).keys()].filter((field) => !skip.includes(field));
        // Where it may be `none`, one field is enough to have that said, as of any field read from it.
        if (type.kind === 'optional') sound = false;
        for (const field of type.kind === 'optional' ? fields.slice(0, 1) : fields) {
          const member: Expr = { kind: 'member', object: structuredClone(value), member: { name: field, span: name.span }, span: value.span };
          if (type.kind === 'optional') this.value(member, env);
          result.set(field, { name: { name: field, span: name.span }, value: member, spreadOf: value });
        }
      }
    }
    entries.splice(0, entries.length, ...result.values(), ...twice);
    return sound;
  }

  duplicate(name: Name, what: string): void {
    this.report('duplicate-name', name.span, `There is already ${what} called \`${name.name}\`.`);
  }

  // Declarations

  declareChoiceWords(): void {
    const collect = (ref: TypeRef | undefined): void => {
      if (ref?.kind === 'list') collect(ref.of);
      if (ref?.kind === 'choice') for (const option of ref.options) this.choiceWords.add(option.name);
    };
    const fields = (views: View[]): TypeRef[] =>
      views.flatMap((view) => [...(view.kind === 'field' ? [view.field, ...(view.field.rows ?? [])].flatMap((field) => field.type ?? []) : []), ...fields(view.children)]);
    for (const type of this.program.types) for (const field of type.fields) collect(field.type);
    for (const api of this.program.apis) for (const statement of api.body) if (statement.kind === 'input') collect(statement.type);
    for (const flow of this.program.flows) for (const param of flow.params) collect(param.type);
    for (const screen of this.program.screens) {
      for (const declaration of [...screen.params, ...screen.data, ...screen.states]) collect(declaration.type);
      for (const ref of fields(screen.views)) collect(ref);
    }
    for (const view of this.program.views) for (const param of view.params) collect(param.type);
  }

  declareTypes(): void {
    const unique = this.program.types.filter((decl) => {
      const { name } = decl.name;
      // `Url` came after authors could name a type so: theirs stands.
      if (((PRIMITIVES as readonly string[]).includes(name) && name !== 'Url') || this.records.has(name)) {
        this.duplicate(decl.name, 'a type');
        return false;
      }
      this.records.set(name, new Map());
      return true;
    });
    this.flatten(unique);
    for (const decl of unique) {
      const fields = this.records.get(decl.name.name)!;
      for (const field of decl.fields) {
        if (fields.has(field.name.name)) this.duplicate(field.name, 'a field');
        else {
          let type = this.resolve(field.type, true);
          if (type.kind === 'Password') {
            const rule = field.min?.name ?? field.max?.name ?? field.whole ?? field.public;
            if (rule) this.report('bad-field-rule', rule.span, `\`${rule.name}\` does not go on a \`Password\`: it has 8 characters or more, and nothing else is asked of it.`);
            const found = this.passwords.get(decl.name.name) ?? [];
            this.passwords.set(decl.name.name, [...found, { name: field.name, copied: !!field.copied }]);
            continue;
          }
          if (field.public && bare(type).kind === 'Photo') {
            const open: Type = { kind: 'Photo', public: true };
            type = type.kind === 'optional' ? optional(open) : open;
          }
          fields.set(field.name.name, type);
          if (field.min || field.max || field.whole) this.typeRules(decl.name.name, field.name.name, bare(type), field);
        }
      }
    }
  }

  /** The `Password` fields of each type: kept apart from its fields, so that nothing reads, returns or stores one. */
  private passwords = new Map<string, { name: Name; copied: boolean }[]>();
  /** The one that turns sign-in by password on. */
  password?: { record: string; field: string };
  /** The places a `Password` is read where that is what writes it. */
  readonly sanctioned = new WeakSet<Expr>();
  /** Registration must check the original identity expression, even after narrowing. */
  readonly foldedFallbacks = new WeakMap<Expr, Expr>();

  /** Only who signs in has a password. A `...` that brought one into another type leaves it out without a word. */
  private declarePasswords(): void {
    const users = typeof this.signIn === 'object' ? this.signIn : undefined;
    for (const [record, fields] of this.passwords) {
      if (record === users?.record) {
        const [first, ...others] = fields;
        for (const other of others) this.report('bad-password', other.name.span, `\`${record}\` has one \`Password\`.`);
        this.password = { record, field: first!.name.name };
        users.password = first!.name.name;
      } else if (this.signIn !== 'broken') {
        const own = fields.find((field) => !field.copied);
        if (own) this.report('bad-password', own.name.span, users ? `Only \`${users.record}\`, who signs in, has a \`Password\`: take this field out.` : 'A `Password` is for signing in: add `users people: Person` under `app`, and put it on that type.');
      }
    }
  }

  /**
   * Writes each `...Type` line out as that type's fields, with their rules, so that everything that
   * reads a type finds them. A later field wins.
   */
  private flatten(decls: TypeDecl[]): void {
    const byName = new Map(decls.map((decl) => [decl.name.name, decl]));
    const done = new Set<TypeDecl>();
    const open: TypeDecl[] = [];
    const flat = (decl: TypeDecl): void => {
      if (done.has(decl) || !decl.fields.some((field) => field.from)) return void done.add(decl);
      open.push(decl);
      const result = new Map<string, TypeDecl['fields'][number]>();
      const twice: TypeDecl['fields'] = [];
      for (const field of decl.fields) {
        const { from } = field;
        if (!from) {
          const before = result.get(field.name.name);
          if (before && !before.copied) twice.push(field);
          else result.set(field.name.name, field);
          continue;
        }
        const base = byName.get(from.name);
        if (!base) {
          if (this.records.has(from.name) || (PRIMITIVES as readonly string[]).includes(from.name)) this.report('unknown-type', from.span, `\`...\` takes the fields of a \`type\`, and \`${from.name}\` has none.`);
          else this.diagnostics.unknown('unknown-type', from.span, `There is no type \`${from.name}\`.`, from.name, [...byName.keys()]);
        } else if (open.includes(base)) {
          const round = [...open.slice(open.indexOf(base)), base].map((entry) => entry.name.name).join(' -> ');
          this.report('bad-type', from.span, `\`type ${base.name.name}\` takes its fields from itself: ${round}. Take out one of these \`...\` lines.`);
        } else {
          flat(base);
          const included = this.includedTypes.get(decl.name.name) ?? new Set<string>();
          included.add(from.name);
          for (const name of this.includedTypes.get(from.name) ?? []) included.add(name);
          this.includedTypes.set(decl.name.name, included);
          for (const copied of base.fields) result.set(copied.name.name, { ...copied, copied: true });
        }
      }
      decl.fields = [...result.values(), ...twice];
      open.pop();
      done.add(decl);
    };
    decls.forEach(flat);
  }

  /** The rules of a type field: bounds known before the app runs, on what they can bound. */
  private typeRules(record: string, field: string, type: Type, rules: FieldRules): void {
    if (type.kind === 'error') return;
    if (rules.whole && category(type) !== 'number') this.report('bad-field-rule', rules.whole.span, noWhole(type), this.without(rules.whole.span));
    for (const rule of [rules.min, rules.max]) {
      if (!rule) continue;
      const wanted = ['Number', 'Money', 'Text', 'Email', 'Url', 'list'].includes(type.kind) ? 'number' : type.kind === 'Date' || type.kind === 'DateTime' ? 'day' : undefined;
      if (type.kind === 'Photo') this.report('bad-field-rule', rule.name.span, `\`${rule.name.name}\` does not go on a \`Photo\` here. Its size in MB goes on the form's field: \`field ${field}: Photo "Photo" max 5\`.`);
      else if (!wanted) this.report('bad-field-rule', rule.name.span, `\`${rule.name.name}\` does not apply to ${typeName(type)}.`);
      else if (constant(rule.value)?.kind !== wanted) {
        this.report('bad-field-rule', rule.value.span, `On a type field \`${rule.name.name}\` takes ${wanted === 'day' ? '`today` or days from it, such as `today - 30d`' : 'a number'}.`);
      } else this.value(rule.value, { vars: new Map(), facts: new Set() });
    }
    if (!this.rulesOfType.has(record)) this.rulesOfType.set(record, new Map());
    this.rulesOfType.get(record)!.set(field, rules);
  }

  /** `holds`: where a `Password` may be written: a type's field, an `input` and a form's `field`. */
  resolve(ref: TypeRef | undefined, holds = false): Type {
    if (!ref) return ERROR;
    let type: Type;
    if (ref.kind === 'list') type = { kind: 'list', of: this.resolve(ref.of) };
    else if (ref.kind === 'choice') {
      const options: string[] = [];
      for (const option of ref.options) {
        if (options.includes(option.name)) this.duplicate(option, 'a choice');
        else options.push(option.name);
      }
      type = { kind: 'choice', options };
    } else if ((PRIMITIVES as readonly string[]).includes(ref.name) && !this.records.has(ref.name)) {
      type = { kind: ref.name as Primitive };
    } else if (this.records.has(ref.name)) {
      type = { kind: 'record', name: ref.name };
    } else if (ref.name === 'Photo') {
      // After the types of the project's own: one that is called `Photo` stands.
      type = { kind: 'Photo' };
    } else if (ref.name === 'Password') {
      const span = { ...ref.span, length: ref.name.length };
      if (!holds) return this.report('bad-password', span, 'A `Password` is only a field of who signs in, an `input` of an api and a `field` of a form. It is never kept, listed or passed on.');
      // Still taken for one, so that a single mistake is said once.
      if (ref.optional) this.report('bad-password', span, 'There is no `Password?`: write `Password`. Check blanks and repeats in the form, for example `field password: Password "Password" required else "Missing" confirm "Repeat" else "Mismatch"`. Use the same name as the input.');
      return { kind: 'Password' };
    } else if (ref.name === 'Markdown') {
      type = { kind: 'Text', markdown: true };
    } else {
      const span = { ...ref.span, length: ref.name.length };
      this.diagnostics.unknown('unknown-type', span, `There is no type \`${ref.name}\`.`, ref.name, [...PRIMITIVES, ...this.records.keys()]);
      return ERROR;
    }
    return ref.optional ? optional(type) : type;
  }

  declareScreens(): Screen[] {
    const names = new Set<string>();
    return this.program.screens.filter((screen) => {
      const { name } = screen.name;
      if (['_tabs', '_signin', '_questions'].includes(name)) {
        this.report('reserved-name', screen.name.span, `Navigation uses \`${name}\`. Use a different name, for example \`screen Details\`, and update its links.`);
        return false;
      }
      if (FILE_NAMES.includes(name.toLowerCase())) {
        this.report('reserved-name', screen.name.span, `\`${name}\` cannot be a screen name: the compiler writes a file of that name.`);
        return false;
      }
      if (names.has(name.toLowerCase())) {
        this.duplicate(screen.name, 'a screen');
        return false;
      }
      names.add(name.toLowerCase());
      const types: ScreenTypes = { params: new Map(), data: new Map(), states: new Map(), fields: new Map() };
      for (const param of screen.params) {
        const type = this.resolve(param.type);
        if (bare(type).kind === 'record' || bare(type).kind === 'list') {
          this.report('type-mismatch', param.type!.span, 'A screen parameter must be a single value, such as `Id` or `Text?`.');
          types.params.set(param.name.name, ERROR);
        } else types.params.set(param.name.name, type);
      }
      this.screens.set(name, types);
      return true;
    });
  }

  // Views of the project's own

  private declareViews(components: readonly string[]): ViewDecl[] {
    const files = new Set(components.map((name) => name.toLowerCase()));
    const taken = new Set([...this.screens.keys()].map((name) => name.toLowerCase()));
    const declared = this.program.views.filter((view) => {
      const { name, span } = view.name;
      const lower = name.toLowerCase();
      const clash = [...this.screens.keys()].some((screen) => screen.toLowerCase() === lower)
        ? 'a screen'
        : [...this.pages.keys()].some((page) => page.toLowerCase() === lower)
          ? 'a page'
        : this.records.has(name) || ((PRIMITIVES as readonly string[]).includes(name) && name !== 'Url')
          ? 'a type'
          : files.has(lower)
            ? 'a component in `components/`'
            : taken.has(lower)
              ? 'a view'
              : undefined;
      if (clash) this.duplicate(view.name, clash);
      else if (lower === 'index' || FILE_NAMES.includes(lower)) this.report('reserved-name', span, `\`${name}\` cannot be a view name: the compiler writes a file of that name.`);
      else if (!/^[A-Z]/.test(name)) this.report('reserved-name', span, `A view name starts with a capital: \`${name.charAt(0).toUpperCase() + name.slice(1)}\`.`);
      else {
        taken.add(lower);
        const types: ScreenTypes = { params: new Map(), data: new Map(), states: new Map(), fields: new Map() };
        for (const param of view.params) {
          if (PROP_NAMES.includes(param.name.name)) this.report('reserved-name', param.name.span, `\`${param.name.name}\` cannot be a parameter of a view. Choose another name.`);
          types.params.set(param.name.name, this.resolve(param.type));
        }
        this.views.set(name, types);
        this.viewDecls.set(name, view);
        return true;
      }
      return false;
    });
    for (const view of declared) this.circle(view, [view.name.name]);
    return declared;
  }

  /** A view that uses itself, directly or around a circle, would never end. */
  private circle(view: ViewDecl, path: string[], seen = new Set<string>()): void {
    for (const use of uses(view.views)) {
      const name = use.component.name;
      const next = this.viewDecls.get(name);
      if (!next) continue;
      if (name === path[0]) {
        const around = [...path, name].join(' -> ');
        if (this.diagnostics.once(`circle:${[...path].sort().join()}`)) {
          this.report('bad-view', use.component.span, path.length === 1 ? `\`view ${name}\` uses itself, which would never end.` : `These views use each other in a circle: ${around}.`);
        }
      } else if (!seen.has(name)) {
        seen.add(name);
        this.circle(next, [...path, name], seen);
      }
    }
  }

  /** A view that a public screen shows, at any depth, is public too: nobody need be signed in. */
  private publicViews(screens: Screen[]): void {
    const reach = (views: View[]) => {
      for (const { component } of uses(views)) {
        const next = this.viewDecls.get(component.name);
        if (!next || this.publicScreens.has(component.name)) continue;
        this.publicScreens.add(component.name);
        reach(next.views);
      }
    };
    for (const screen of screens) if (this.publicScreens.has(screen.name.name)) reach(screen.views);
  }

  private checkDeclared(view: ViewDecl): void {
    const types = this.views.get(view.name.name)!;
    this.current = types;
    this.emptyStates = new Set();
    this.screen = view.name.name;
    this.inView = true;
    this.surface = this.surfaces.get(this.screen)!;
    const env: Env = { vars: new Map(), facts: new Set() };
    const user = this.publicScreens.has(this.screen) || this.surface.page ? undefined : this.caller();
    if (user) env.vars.set('user', { type: user, kind: 'user' });
    for (const param of view.params) this.define(env, param.name, types.params.get(param.name.name)!, 'param');
    if (this.surface.page && !this.surface.screen) this.listContents(env);
    for (const declaration of view.lets) this.define(env, declaration.name, this.letType(declaration, env), 'let', declaration.value);
    if (!view.views.length) this.report('empty-view', view.name.span, `\`view ${view.name.name}\` needs views indented under it.`);
    for (const child of view.views) this.checkView(child, env);
    this.inView = false;
    this.surface = { screen: true, page: false };
  }

  /** The content of the site, as lists a page reads by name. */
  private listContents(env: Env): void {
    for (const [name, { record }] of this.contents) {
      if (!env.vars.has(name)) env.vars.set(name, { type: { kind: 'list', of: { kind: 'record', name: record } }, kind: 'table' });
    }
  }

  /** `use Name(...)` of a `view`: every parameter that may not be left out, each of its type. */
  private use(view: View & { kind: 'use' }, decl: ViewDecl, env: Env): void {
    const { name } = view.component;
    const params = this.views.get(name)!.params;
    const signature = [...params].map(([param, type]) => `${param}: ${typeName(type)}`).join(', ');
    for (const prop of view.props) {
      if (view.props.find((other) => other.name.name === prop.name.name) !== prop) this.duplicate(prop.name, 'a parameter');
      const type = params.get(prop.name.name);
      if (type) {
        const screen = this.surface.screen && !this.surface.page;
        const value = prop.value;
        const explicit = screen && value.kind === 'as' && !value.format.list && type.kind === 'record' && value.format.name === type.name;
        if (explicit) prop.value = value.operand;
        this.assign(prop.value, env, type, `The parameter \`${prop.name.name}\` of \`${name}\``, 'wrong-arg-type', explicit ? 'explicit' : screen);
      } else {
        this.report('wrong-arg-count', prop.name.span, `\`view ${name}\` has no parameter \`${prop.name.name}\`. It takes ${signature || 'none'}.`, { expected: [...params.keys()] });
        if (!this.isBare(prop.value, env)) this.check(prop.value, env);
      }
    }
    const missing = decl.params.filter((param) => !param.type?.optional && !view.props.some((prop) => prop.name.name === param.name.name));
    if (missing.length) {
      this.report('wrong-arg-count', view.component.span, `\`${name}\` needs ${missing.map((param) => `\`${param.name.name}\``).join(', ')}: \`use ${name}(${[...params.keys()].map((param) => `${param}: ...`).join(', ')})\`.`);
    }
  }

  /** Taking out the word at `span`, with the space before it: it drops a rule, so is the author's to choose. */
  private without(span: Span) {
    return { fix: [{ line: span.line, column: span.column - 1, length: span.length + 1, replacement: '' }], safe: false };
  }

  icon(name: Name): void {
    if ((ICON_NAMES as readonly string[]).includes(name.name)) return;
    const synonym = synonymOf(name.name);
    if (synonym) this.report('unknown-icon', name.span, `There is no icon \`${name.name}\`. Write \`${synonym}\`.`, { suggestion: synonym, replace: synonym, safe: true, expected: [...ICON_NAMES] });
    else this.diagnostics.unknown('unknown-icon', name.span, `There is no icon \`${name.name}\`.`, name.name, [...ICON_NAMES]);
  }

  /** Whether a form of the screen being checked has `rows` of this name. */
  private typedRows(name: string): boolean {
    const screen = [...this.program.screens, ...this.program.views].find((entry) => entry.name.name === this.screen);
    const within = (views: View[]): boolean => views.some((view) => (view.kind === 'form' && view.fields.some((field) => field.rows && field.name.name === name)) || within(view.children));
    return !!screen && within(screen.views);
  }

  /** The query item is in scope only while checking the projection or sum. */
  private readonly wholeResults = new WeakMap<Expr, Whole>();

  /** Keep Money's rounding and formatting even when it is also a valid count. */
  private isWholeCount(expr: Expr, env: Env): boolean {
    return this.wholeValue(expr, env) === true;
  }

  private wholeValue(expr: Expr, env: Env): Whole {
    switch (expr.kind) {
      case 'number': return Number.isInteger(Number(expr.value));
      case 'name': return env.vars.get(expr.name)?.whole ?? false;
      case 'object': return new Map(expr.entries.map(({ name, value }) => [name.name, this.wholeValue(value, env)]));
      case 'member': {
        const fields = this.wholeValue(expr.object, env);
        return typeof fields !== 'boolean' && (fields.get(expr.member.name) ?? false);
      }
      case 'count': return true;
      case 'func': return ['floor', 'ceil', 'round'].includes(expr.fn) && expr.args.length === 1;
      case 'binary': return ['+', '-', '*'].includes(expr.op) && this.isWholeCount(expr.left, env) && this.isWholeCount(expr.right, env);
      case 'cond': return this.isWholeCount(expr.then, env) && this.isWholeCount(expr.otherwise, env);
      case 'query':
      case 'sum': return this.wholeResults.get(expr) ?? false;
      default: return false;
    }
  }

  /** `limit n`: a number that is there, and never a count that makes no sense written out. */
  private limit(limit: Expr, env: Env): void {
    const type = this.value(limit, env);
    const wholeMoney = type.kind === 'Money' && this.isWholeCount(limit, env);
    if (type.kind !== 'error' && type.kind !== 'Number' && !wholeMoney) {
      const whole = type.kind === 'Money' ? `floor(${this.written(limit.span)})` : undefined;
      this.report('type-mismatch', limit.span, `\`limit\` takes a whole number, not a ${typeName(type)}.${whole ? ` Write \`limit ${whole}\`.` : ''}`, { replace: whole, safe: false });
      return;
    }
    const known = constant(limit);
    if (known?.kind === 'number' && (known.value < 0 || !Number.isInteger(known.value))) {
      this.report('bad-range', limit.span, '`limit` takes a whole number, 0 or more.');
    }
  }

  // Screens

  /** Whether a list is still in the order its rows were added to a table: filtered and mapped, not sorted. */
  added(expr: Expr, env: Env): boolean {
    if (expr.kind === 'name') return !!env.vars.get(expr.name)?.added;
    if (expr.kind === 'query') return !expr.sort.length && this.added(expr.source, env);
    if (expr.kind === 'as') return this.added(expr.operand, env);
    return expr.kind === 'cond' && this.added(expr.then, env) && this.added(expr.otherwise, env);
  }

  define(env: Env, name: Name, type: Type, kind: Binding['kind'], value?: Expr): void {
    if (env.vars.has(name.name)) this.duplicate(name, 'a name');
    else {
      const nonempty = kind === 'let' && type.kind === 'list' && value && hasFixedItems(value);
      env.vars.set(name.name, { type, kind, nonempty, whole: value && this.wholeValue(value, env) });
    }
  }

  /**
   * A press is held while a `date` box it reads holds no day that can be sent. Only the screen's own actions can
   * ask the box, so a `view` is not given such a state to send.
   */
  private boxesInReach(screen: Screen): void {
    const guarded = guardedStates(screen);
    if (!guarded.size) return;
    const walk = (views: View[]): void => {
      for (const view of views) {
        walk(view.children);
        if (view.kind !== 'use') continue;
        const used = this.viewDecls.get(view.component.name);
        for (const prop of view.props) {
          const state = [...namesRead(prop.value)].find((name) => guarded.has(name));
          if (state && used && sendsName(used.views, prop.name.name)) {
            this.report('bad-view', prop.value.span, `\`view ${view.component.name}\` sends or passes on \`${prop.name.name}\`, and only the screen can hold a press while the box of \`${state}\` shows what cannot be sent. Put that button in the screen, beside the \`use\`.`);
          }
        }
      }
    };
    walk(screen.views);
  }

  checkScreen(screen: Screen): void {
    const page = screen.page !== undefined;
    this.surface = { screen: !page, page };
    const types = (page ? this.pages : this.screens).get(screen.name.name)!;
    this.current = types;
    this.emptyStates = new Set(screen.states.filter((state) => state.value?.kind === 'string' && state.value.parts.join('').trim() === '').map((state) => state.name.name));
    const env: Env = { vars: new Map(), facts: new Set() };
    this.screen = screen.name.name;
    const user = page || this.publicScreens.has(this.screen) ? undefined : this.caller();
    if (user) env.vars.set('user', { type: user, kind: 'user' });
    for (const param of screen.params) this.define(env, param.name, types.params.get(param.name.name)!, 'param');
    if (page) this.listContents(env);
    const paramNames = new Set(screen.params.map((param) => param.name.name));

    const params = this.child(env);
    const deferred = new Set<Screen['states'][number]>();
    // State starts before screen lets run. A lookup made from the first reply can
    // run there too, provided it needs no other state or later declaration.
    const lookupOnly = (value: Expr): boolean => value.kind === 'first'
      || (value.kind === 'cond' && lookupOnly(value.then) && lookupOnly(value.otherwise));
    const lookups = new Map<string, Expr>();
    const queries = new Map<string, Query>();
    // Expand only the source, outside the item scope. A second sort or filter
    // must run after the named query and keep its own item binding.
    const initialSource = (source: Expr): Expr => {
      if (source.kind === 'name') return queries.get(source.name) ?? source;
      if (source.kind === 'query' && source.source.kind === 'name') {
        const query = queries.get(source.source.name);
        if (query) return { ...source, source: query };
      }
      return source;
    };
    for (const declaration of screen.lets) {
      let value = declaration.value;
      if (page || !value) continue;
      if (value.kind === 'first') value = { ...value, source: initialSource(value.source) };
      const replyField = value.kind === 'member' && value.object.kind === 'name';
      if (!replyField && value.kind !== 'query' && !lookupOnly(value)) continue;
      const reads = namesRead(value, new Set(), new Set(), true);
      if (!screen.data.some(data => reads.has(data.name.name))
        || [...screen.states, ...screen.lets].some(local => reads.has(local.name.name))) continue;
      if (value.kind === 'query') queries.set(declaration.name.name, value);
      else lookups.set(declaration.name.name, value);
    }
    const initialLookup = (expr: Expr): void => {
      // Do not substitute inside queries, where the item name can shadow the lookup.
      if (expr.kind === 'count' || expr.kind === 'first') {
        const source = initialSource(expr.source);
        if (source !== expr.source) {
          expr.source = structuredClone(source);
          return;
        }
      }
      if (expr.kind === 'member' && expr.object.kind === 'name') {
        const lookup = lookups.get(expr.object.name);
        if (lookup) expr.object = structuredClone(lookup);
        return;
      }
      for (const child of children(expr)) initialLookup(child);
    };
    const openingRecords = new Map<string, Expr>();
    const listOrigins = new Map<string, string>();
    for (const state of screen.states) {
      if (state.value?.kind === 'name') {
        const lookup = lookups.get(state.value.name);
        if (lookup) state.value = structuredClone(lookup);
      } else if (state.value && (lookups.size || queries.size)) initialLookup(state.value);
      const type = this.resolve(state.type);
      // Both initializers read the same opening reply. Later edits to either
      // state must not reset the other one or make it a live projection.
      if (type.kind === 'list' && state.value?.kind === 'member' && state.value.object.kind === 'name') {
        const record = state.value.object.name;
        const declared = types.states.get(record);
        const reply = openingRecords.get(record);
        if (reply && declared?.kind === 'record' && this.fieldsOf(declared.name).has(state.value.member.name)) {
          state.value.object = structuredClone(reply);
          listOrigins.set(state.name.name, record);
        }
      }
      const start = state.value;
      const loaded = !page && startsFromData(screen, state, true);
      if (loaded && type.kind === 'record' && start?.kind === 'name') openingRecords.set(state.name.name, start);
      const emptyList = !page && start?.kind === 'list' && start.items.length === 0;
      const badList = type.kind === 'list' && (type.of.kind === 'record'
        ? !loaded && !emptyList
        : type.of.kind === 'list' || type.of.kind === 'optional');
      if ((type.kind === 'record' && !loaded) || badList) {
        this.report('bad-state-type', state.type!.span, 'Use a single value or a list such as `state ids: [Id] = []`. In an app a record can start from a reply: `state opened: Report = latest`.');
      }
      // What may be `none` starts as that.
      if (!state.value && type.kind === 'optional') state.value = { kind: 'name', name: 'none', span: state.name.span };
      if (loaded) deferred.add(state);
      else if (state.value) this.assign(state.value, params, type, `\`${state.name.name}\``);
      if (state.shared) {
        const key = state.name.name;
        if (page) {
          this.report('bad-state-type', state.name.span, 'Only app screens share choices. On a page use `state filter: open | done = open`.');
        } else if (type.kind !== 'choice' || start?.kind !== 'name' || start.ref !== 'choice' || !type.options.includes(start.name)) {
          this.report('bad-state-type', state.name.span, 'A shared choice needs a fixed starting option, as in `shared filter: open | done = open`.');
        } else {
          const line = `shared ${key}: ${type.options.join(' | ')} = ${start.name}`;
          const first = this.sharedChoices.get(key);
          if (first && first !== line) this.report('bad-state-type', state.name.span, `Repeat \`${first}\` on every screen that shares this choice.`);
          else this.sharedChoices.set(key, line);
        }
      }
      if (page && state.value) this.addressState(state, type);
      types.states.set(state.name.name, type);
    }

    const loadable = { ...this.child(env), firsts: true };
    for (const state of screen.states) loadable.vars.set(state.name.name, { type: types.states.get(state.name.name)!, kind: 'state' });
    const early = this.pathLets(screen, env, loadable, paramNames, types);
    const gates = new Map<string, string[]>();
    this.gated = gates;
    /** What a `let` made from `data` is, said to what comes after it. */
    const made = (declaration: Screen['lets'][number], env: Env, type: (env: Env) => Type): { type: Type; terms: string[] } => {
      // A list made from such data is there when the data is. Anything else says for itself what it
      // gives when the data is not.
      const listed = declaration.value?.kind === 'query' || declaration.value?.kind === 'name';
      const read = listed ? mentioned(declaration.value) : new Set<string>();
      const terms = [...new Set([...read].flatMap((name) => gates.get(name) ?? []))];
      if (!terms.length) {
        const found = type(env);
        const value = declaration.value;
        // Evaluate the selector normally. Either branch can supply the result,
        // so it is present wherever both named values are present.
        if (found.kind === 'optional' && value?.kind === 'cond' && value.then.kind === 'name' && value.otherwise.kind === 'name') {
          const left = gates.get(value.then.name);
          const right = gates.get(value.otherwise.name);
          if (left && right) return { type: found, terms: [...new Set([...left, ...right])] };
        }
        // A count or sum is defined even when a loaded list has no rows.
        if (value?.unloaded && (value.kind === 'count' || (value.kind === 'sum' && !value.fn))) {
          this.loadedValues.set(declaration.name.name, [value.unloaded]);
        }
        return { type: found, terms };
      }
      const found = type(this.child(env, terms));
      if (found.kind === 'list') this.loadedValues.set(declaration.name.name, [...read].filter((name) => gates.has(name)));
      return { type: found.kind === 'error' ? found : optional(found), terms };
    };
    // Parameters and the signed-in role do not change during a visit. Keep their tests
    // when a screen gives a longer condition a name, even across state changes.
    const fixedRole = (part: Expr) => {
      if (part.kind !== 'binary' || !this.isRole(part.left)) return false;
      const choice = (word: Expr) => word.kind === 'name' && word.ref === 'choice';
      return part.op === 'in' && part.right.kind === 'list' ? part.right.items.every(choice)
        : (part.op === '==' || part.op === '!=') && choice(part.right);
    };
    // Each literal alternative is sufficient on its own. Never split an
    // 'and' here: a second requirement may still prevent the request.
    const sufficientRoles = (part: Expr): string[] => {
      if (part.kind !== 'binary') return [];
      if (part.op === 'or') return [...sufficientRoles(part.left), ...sufficientRoles(part.right)];
      if (!fixedRole(part)) return [];
      if (part.op === '==' && part.right.kind === 'name') return [part.right.name];
      return part.op === 'in' && part.right.kind === 'list'
        ? part.right.items.flatMap(item => item.kind === 'name' ? [item.name] : []) : [];
    };
    const account = (value: Expr) => !!user && value.kind === 'member' && value.member.name === 'id'
      && value.object.kind === 'name' && value.object.name === 'user';
    const address = (value: Expr) => {
      if (value.kind !== 'name') return false;
      if (paramNames.has(value.name)) return true;
      const key = screen.lets.find(decl => decl.name.name === value.name)?.value;
      return key?.kind === 'else' && key.value.kind === 'name' && paramNames.has(key.value.name) && account(key.otherwise);
    };
    const fixedCondition = (part: Expr) => fixedRole(part) ||
      (part.kind === 'binary' && (part.op === '==' || part.op === '!=') &&
        ((account(part.left) && address(part.right)) || (account(part.right) && address(part.left)))) ||
      (part.kind === 'binary' && part.left.kind === 'name' && paramNames.has(part.left.name) && (
        (part.op === '!=' && this.isNone(part.right)) ||
        ((part.op === '==' || part.op === '!=') && part.right.kind === 'name' && part.right.ref === 'literal' &&
          (part.right.name === 'true' || part.right.name === 'false'))
      ));
    // A choice between fixed conditions is stable for this visit. It does
    // not establish either branch as a fact about a named condition.
    const fixedExpression = (part: Expr): boolean => {
      if (part.kind !== 'binary') return false;
      if (part.op === 'or' || part.op === 'and') return fixedExpression(part.left) && fixedExpression(part.right);
      return fixedCondition(part) || (part.op === '==' && part.left.kind === 'name'
        && paramNames.has(part.left.name) && this.isNone(part.right));
    };
    const fixedGuard = (part: Expr) => {
      if (part.kind !== 'name') return fixedExpression(part);
      const value = screen.lets.find(decl => decl.name.name === part.name)?.value;
      return !!value && fixedExpression(value);
    };
    // A direct field can only be present if the containing reply arrived.
    const replyOf = new Map<string, string>();
    const keepCondition = (declaration: Screen['lets'][number], env: Env) => {
      const value = declaration.value;
      const binding = env.vars.get(declaration.name.name);
      if (!value || binding?.kind !== 'let' || binding.type.kind !== 'Bool') return;
      const known = parts(value).flatMap(part => {
        if (fixedCondition(part)) return this.facts(part, env)[0];
        return this.comparisons(part, env)[0].flatMap(path => {
          const reply = replyOf.get(path);
          return reply ? [path, reply] : [];
        });
      });
      if (known.length) binding.presentWhenTrue = known;
    };
    const waiting = waits(screen);
    for (const [index, data] of screen.data.entries()) {
      // A request is made from what is there before it: states, parameters and the `data` above.
      const read = mentioned([data.path, data.when]);
      // A `let` it reads may be made from those: it is typed as soon as they are.
      for (const declaration of early.between(read, index)) {
        const { type, terms } = made(declaration, loadable, (env) => this.letType(declaration, env));
        early.typed.set(declaration, type);
        loadable.vars.set(declaration.name.name, { type, kind: 'let' });
        keepCondition(declaration, loadable);
        if (terms.length) gates.set(declaration.name.name, terms);
      }
      // `user.role == member` does not read a `data member`.
      for (const word of this.rolesNamed(data.when)) read.delete(word);
      const later = screen.data.slice(index).find((entry) => read.has(entry.name.name));
      if (later) this.outOfOrder(screen, data, later);
      for (const entry of screen.data.slice(index)) loadable.vars.set(entry.name.name, { type: ERROR, kind: 'data' });
      // What is made from conditional `data` is loaded under the same condition.
      const upstream = [...read].flatMap((name) => gates.get(name) ?? []);
      let here = this.child(loadable, upstream);
      if (data.when) {
        this.condition(data.when, here);
        for (const part of parts(data.when)) {
          for (const role of sufficientRoles(part)) {
            const terms = this.roleGates.get(role) ?? new Set<string>();
            terms.add(term(part));
            this.roleGates.set(role, terms);
          }
        }
        const [yes] = this.facts(data.when, here);
        here = this.child(here, yes);
        // A reply proves its own load condition. A key computed from the
        // same replies is stable within the render unless it reads state.
        const required = yes.filter(name => paramNames.has(name) ||
          (here.vars.get(name)?.kind === 'let' && ![...waiting.sources(name)].some(source => types.states.has(source))));
        if (required.length) this.loadInputs.set(data.name.name, required);
      }
      const terms = [...new Set([...upstream, ...(data.when ? parts(data.when).map(term) : [])])];
      const written = data.type ? this.resolve(data.type) : this.replied(data);
      // Whether the reply may be `none` by itself, `when` or no `when`.
      data.nullable = data.type ? data.type.optional : written.kind === 'optional';
      const type = terms.length && written.kind !== 'error' ? optional(written) : written;
      types.data.set(data.name.name, type);
      this.checkPath(data.path ?? [], here);
      // What the address names is there, or the visitor is told there is no such page.
      const found = page && data.path?.some((part) => typeof part !== 'string' && part.kind === 'name' && paramNames.has(part.name));
      // An untyped path that no api answers was reported where its type was looked for.
      if (data.path && (data.type || apiFor(this.server, { method: 'GET', path: data.path }))) this.calls.push({ method: 'GET', path: data.path, span: data.pathSpan!, want: type, what: data.name.name, screen: screen.name.name, from: screen.name.name, page, found });
      loadable.vars.set(data.name.name, { type, kind: 'data' });
      // A successful request can itself return none. Its guard only proves that it ran.
      if (terms.length) gates.set(data.name.name, data.nullable ? [...terms, data.name.name] : terms);
    }

    // Declaration order only matters between `let` lines.
    for (const data of screen.data) {
      this.define(env, data.name, types.data.get(data.name.name)!, 'data');
      const api = data.path && apiFor(this.server, { method: 'GET', path: data.path });
      const binding = env.vars.get(data.name.name)!;
      if (api?.added) binding.added = true;
      if (api && !data.type) {
        const returns = api.decl.body.filter((step) => step.kind === 'return');
        const reply = returns[0];
        if (returns.length === 1 && reply && !reply.cast) {
          if (reply.fields) binding.projection = { kind: 'object', entries: reply.fields, span: reply.span };
          else if (reply.value) binding.projection = reply.value;
        }
      }
    }
    if (deferred.size) {
      const edited = new Set<string>();
      const edits = (view: View): void => {
        if ('state' in view) edited.add(view.state.name);
        for (const step of view.action ?? []) if (step.kind === 'set') edited.add(step.target.name);
        view.children.forEach(edits);
      };
      screen.views.forEach(edits);
      const earlyNames = [...screen.data.map(data => data.name.name), ...waiting.picks.keys()];
      for (const state of deferred) {
        const name = state.name.name;
        const type = types.states.get(name)!;
        const start = state.value!;
        // A guarded list has no rows while skipped. An API returning none still requires a check.
        if (type.kind === 'list') {
          const origin = listOrigins.get(name);
          if (origin && types.firstReplies) {
            const reply = types.firstReplies.get(origin);
            if (reply) types.firstReplies.set(name, reply);
          }
          let source = start;
          const path: string[] = [];
          while (source.kind === 'member') {
            path.unshift(source.member.name);
            source = source.object;
          }
          const data = source.kind === 'name' && screen.data.find(entry => entry.name.name === source.name);
          if (data && data.when && !data.nullable) {
            let field: Type | undefined = bare(types.data.get(data.name.name)!);
            for (const part of path) {
              field = field?.kind === 'record' ? this.fieldsOf(field.name).get(part) : undefined;
            }
            if (field?.kind === 'list') {
              const span = start.span;
              state.value = { kind: 'else', value: start, otherwise: { kind: 'list', items: [], span }, span };
            }
          }
        }
        // A fixed role or address may skip the request for the entire visit. Keep the
        // snapshot absent there, and require its declared value when loaded.
        let root = start.kind === 'as' && type.kind === 'record' && start.format.name === type.name ? start.operand : start;
        // Arithmetic with a constant still needs the same reply. A fallback can
        // supply a value without the reply, so never look through it here.
        if (category(type) === 'number') {
          while (root.kind === 'binary' && ['+', '-', '*', '/'].includes(root.op)) {
            if (root.right.kind === 'number') root = root.left;
            else if (root.left.kind === 'number') root = root.right;
            else break;
          }
        }
        while (root.kind === 'member') root = root.object;
        const reply = root.kind === 'name' ? screen.data.find(entry => entry.name.name === root.name) : undefined;
        // A saved record outlives live replies, but never the screen parameters.
        // Only a direct read without a replacement or fallback can prove those keys.
        if (reply && type.kind === 'optional' && type.of.kind === 'record' && !edited.has(name)) {
          const keys = this.loadInputs.get(reply.name.name)?.filter(key => paramNames.has(key));
          if (keys?.length) this.loadInputs.set(name, keys);
        }
        const guard = reply?.when;
        const fixed = guard && parts(guard).every(fixedGuard);
        // A changing permission can delay the first read of a fixed resource.
        // Never carry a captured version from one resource to another.
        const dependencies = reply && guard && !fixed ? waiting.sources(reply.name.name) : undefined;
        const delayed = !page && reply && dependencies
          && ((type.kind === 'Number' && start.kind === 'member' && start.object === root)
            || (type.kind === 'record' && start === root))
          && reply.path?.every(part => typeof part === 'string' || (part.kind === 'name' && paramNames.has(part.name)))
          && screen.data.some(data => dependencies.has(data.name.name))
          && !screen.states.some(item => dependencies.has(item.name.name));
        if (reply && !reply.nullable && guard && (fixed || delayed)
          && gates.get(reply.name.name)?.every(key => parts(guard).some(part => term(part) === key))
          && type.kind !== 'optional' && type.kind !== 'list' && !waiting.waiting(reply.name.name)) {
          const terms = gates.get(reply.name.name)!;
          this.assignState(start, this.child(env, terms), type, `\`${name}\``);
          const span = start.span;
          if (delayed) (types.firstReplies ??= new Map()).set(name, reply.name.name);
          else state.value = { kind: 'cond', condition: structuredClone(guard), then: start,
            otherwise: { kind: 'name', name: 'none', span, ref: 'literal', type: { kind: 'none' } }, span, type: optional(type) };
          types.states.set(name, optional(type));
          gates.set(name, terms);
        } else this.assignState(state.value!, env, type, `\`${name}\``);
        if (!startsFromData(screen, state)) continue;
        if (earlyNames.some(other => waiting.sources(other).has(name)) && !waiting.openingSource(state)) {
          this.report('bad-state-type', state.value!.span, `Start \`${name}\` before loading with a fixed value, or remove it from the path, condition or first pick.`);
        }
      }
    }
    for (const state of screen.states) this.define(env, state.name, types.states.get(state.name.name)!, 'state');
    for (const declaration of screen.lets) {
      // One that a path reads was typed before the `data`.
      const typed = early.typed.get(declaration);
      if (typed) {
        this.define(env, declaration.name, typed, 'let', declaration.value);
        continue;
      }
      const { type, terms } = made(declaration, env, (env) => this.letType(declaration, env));
      if (terms.length) {
        this.define(env, declaration.name, type, 'let', declaration.value);
        gates.set(declaration.name.name, terms);
        continue;
      }
      let found = type;
      if (page && lookup(declaration.value, paramNames)) {
        this.found.add(declaration);
        found = bare(found);
      }
      this.define(env, declaration.name, found, 'let', declaration.value);
      if (declaration.value && this.added(declaration.value, env)) env.vars.get(declaration.name.name)!.added = true;
    }

    // A selection cannot be missing once every possible source is present
    // and every selected field is required. A mutable optional state can
    // be cleared independently of the original reply.
    const requiredSource = (value: Expr): string | undefined => {
      if (value.kind !== 'member' || value.object.kind !== 'name') return;
      const name = value.object.name;
      const source = env.vars.get(name);
      if (source?.kind !== 'data' && !(source?.kind === 'state' && gates.has(name))) return;
      if (source.type.kind !== 'optional' || source.type.of.kind !== 'record') return;
      const field = this.fieldsOf(source.type.of.name).get(value.member.name);
      return field && field.kind !== 'optional' && field.kind !== 'none' ? name : undefined;
    };
    for (const { name, value } of screen.lets) {
      if (value?.kind === 'member' && value.object.kind === 'name' && env.vars.get(value.object.name)?.kind === 'data') {
        replyOf.set(name.name, value.object.name);
      }
      if (value?.kind === 'member' || value?.kind === 'cond') {
        const sources = (value.kind === 'cond' ? [value.then, value.otherwise] : [value]).map(requiredSource);
        if (sources.every(source => source !== undefined)) this.loadedValues.set(name.name, sources);
      }
      if (value?.kind !== 'first' || value.source.kind !== 'query') continue;
      const { item, where } = value.source;
      if (where?.kind !== 'binary' || where.op !== '==') continue;
      const { left, right } = where;
      if (left.kind !== 'member' || left.member.name !== 'id' || left.type?.kind !== 'Id'
        || left.object.kind !== 'name' || left.object.name !== item.name
        || right.kind !== 'name' || right.name === item.name) continue;
      const binding = env.vars.get(right.name);
      const row = env.vars.get(name.name);
      if (row?.kind === 'let' && (binding?.kind === 'state' || binding?.kind === 'param')
        && binding.type.kind === 'optional' && binding.type.of.kind === 'Id') {
        row.selection = { name: right.name, binding };
      }
    }
    for (const declaration of screen.lets) keepCondition(declaration, env);

    if (screen.title) this.title(screen.title, env);
    if (screen.page?.about) this.title(screen.page.about, env, '`about`');
    for (const view of screen.views) this.checkView(view, env);
    this.boxesInReach(screen);
    this.startingValues(screen, types);
    this.roleGates.clear();
    this.gated = new Map();
    this.loadedValues.clear();
    this.loadInputs.clear();
    this.surface = { screen: true, page: false };
  }

  /**
   * The `let`s that a `data` path or its `when` reads. Those made from params, `state` and each other are typed
   * here. One made from `data` is made from what has come: it is typed (`between`) once the `data` it reads are,
   * which have to be above the one that asks.
   */
  private pathLets(screen: Screen, env: Env, loadable: Env, paramNames: ReadonlySet<string>, types: ScreenTypes) {
    const lets = new Map(screen.lets.map((declaration) => [declaration.name.name, declaration]));
    const order = new Map(screen.data.map((entry, index) => [entry.name.name, index]));
    /** How far down the `data` that `name` is made from stands; -1 where it is made from none. */
    const depth = (name: string, seen = new Set<string>()): number => {
      const own = order.get(name);
      if (own !== undefined) return own;
      const value = lets.get(name)?.value;
      if (!value || seen.has(name)) return -1;
      seen.add(name);
      return Math.max(-1, ...[...mentioned(value)].map((read) => depth(read, seen)));
    };
    const wanted = new Set<string>();
    const want = (name: string): void => {
      const value = lets.get(name)?.value;
      if (!value || wanted.has(name) || order.has(name)) return;
      wanted.add(name);
      mentioned(value).forEach(want);
    };
    screen.data.forEach((entry, index) => {
      for (const name of mentioned([entry.path, entry.when])) {
        if (!lets.has(name) || order.has(name)) continue;
        const from = depth(name);
        // A page is written before any of its script runs, so what it asks for is in its address.
        if (from >= 0 && (screen.page !== undefined || from >= index)) {
          const part = [...(entry.path ?? []), entry.when].find((one) => typeof one === 'object' && mentioned(one).has(name)) as Expr;
          const why = screen.page !== undefined
            ? 'A path of a page can read params, `state` and each `let` made from those; what comes of `data` is for the api to work out.'
            : `Move \`data ${screen.data[from]!.name.name}\` above \`data ${entry.name.name}\`.`;
          this.report('unknown-name', part.span, `\`${name}\` reads \`data ${screen.data[from]!.name.name}\`, which is not loaded when \`data ${entry.name.name}\` is asked for. ${why}`);
        }
        want(name);
      }
    });
    const typed = new Map<Screen['lets'][number], Type>();
    const own = this.child(env);
    for (const state of screen.states) own.vars.set(state.name.name, { type: types.states.get(state.name.name)!, kind: 'state' });
    for (const declaration of screen.lets) {
      const name = declaration.name.name;
      if (!wanted.has(name)) continue;
      if (depth(name) >= 0) {
        loadable.vars.set(name, { type: ERROR, kind: 'let' });
        continue;
      }
      let type = this.letType(declaration, own);
      if (screen.page !== undefined && lookup(declaration.value, paramNames)) {
        this.found.add(declaration);
        type = bare(type);
      }
      typed.set(declaration, type);
      own.vars.set(name, { type, kind: 'let' });
      loadable.vars.set(name, { type, kind: 'let' });
    }
    /** Those not typed yet whose `data` are all typed, and that `read` needs, each after those it reads. */
    const between = (read: ReadonlySet<string>, index: number): Screen['lets'] => {
      const needed = new Set<string>();
      const need = (name: string): void => {
        const value = lets.get(name)?.value;
        if (!value || needed.has(name) || order.has(name)) return;
        needed.add(name);
        mentioned(value).forEach(need);
      };
      read.forEach(need);
      const ready = (name: string) => depth(name) >= 0 && depth(name) < index;
      return screen.lets.filter((declaration) => needed.has(declaration.name.name) && !typed.has(declaration) && ready(declaration.name.name)).sort((a, b) => depth(a.name.name) - depth(b.name.name));
    };
    return { typed, between };
  }

  /** The type of `data` written without one: what its api replies. */
  private replied(data: Screen['data'][number]): Type {
    // Without a path the line was reported where it is read.
    if (!data.path) return ERROR;
    const api = apiFor(this.server, { method: 'GET', path: data.path });
    if (api?.reply) {
      const item = bare(api.reply).kind === 'list' ? (bare(api.reply) as Type & { kind: 'list' }).of : bare(api.reply);
      // Items that came as a written type would are told apart by their `id`, as those are.
      if (item.kind === 'record') this.replyShapes.add(item.name);
      return api.reply;
    }
    const name = data.name.name;
    // An api with a line that was refused may have lost its `return` with it.
    if (api?.decl.broken) return ERROR;
    if (api) this.report('type-mismatch', data.pathSpan!, `\`GET ${api.decl.path}\` replies with nothing, so \`${name}\` has no value: give the api a \`return\`.`);
    else if (!this.program.brokenApi) {
      const known = this.server.apis.filter((entry) => entry.decl.method === 'GET').map((entry) => `GET ${entry.decl.path}`);
      this.report('unknown-api', data.pathSpan!, `No \`api\` of this project answers this, so there is nothing to tell what \`${name}\` is. Fix the path, or for an api outside the project write its type: \`data ${name}: Type = GET ...\`.`, known.length ? { expected: known } : {});
    }
    return ERROR;
  }

  /** The `state` of a page is in its address: a single word or number that starts as written. */
  private addressState(state: Screen['states'][number], type: Type): void {
    const of = bare(type);
    const optional = type.kind === 'optional';
    if (of.kind !== 'error' && !['Text', 'Number', 'Bool', 'choice'].includes(of.kind)) {
      this.report('bad-state-type', state.type!.span, 'The `state` of a page is kept in its address, so it is a Text, a Number, a Bool or a choice.');
    } else if (optional && of.kind !== 'Text' && of.kind !== 'choice') {
      this.report('bad-state-type', state.type!.span, `On a page only a \`Text?\` or choice state may be \`none\`. Start this one with a value.`);
    }
    const value = state.value!;
    const written =
      value.kind === 'number' ||
      (value.kind === 'negate' && value.operand.kind === 'number') ||
      (value.kind === 'string' && value.parts.every((part) => typeof part === 'string')) ||
      (value.kind === 'name' && (value.ref === 'literal' ? !['now', 'today'].includes(value.name) : value.ref === 'choice'));
    if (!written) this.report('bad-state-type', value.span, 'The `state` of a page starts with a value written out, such as `""`, `0`, `false`, a choice or `none`.');
  }

  private outOfOrder(screen: Screen, data: Screen['data'][number], later: Screen['data'][number]): void {
    const [name, other] = [data.name.name, later.name.name];
    const back = mentioned([later.path, later.when]).has(name);
    const why =
      name === other
        ? `\`data ${name}\` reads itself.`
        : back
          ? `\`data ${name}\` and \`data ${other}\` read each other, so neither can load first.`
          : `\`data ${name}\` reads \`${other}\`, which is declared below it. Move \`data ${other}\` above it.`;
    this.report('unknown-name', data.pathSpan ?? data.name.span, why);
  }

  /**
   * A `list`, `count`, `sum` or `first` over conditional `data` that is not known to be loaded has nothing
   * to go over rather than being a mistake: `env` in which it is taken as there, and its name.
   */
  private tolerate(source: Expr, env: Env): { env: Env; unloaded?: string } {
    let root = source;
    while (root.kind === 'query' && !root.membership) root = root.source;
    if (root.kind !== 'name' || !this.gated.has(root.name) || env.facts.has(root.name)) return { env };
    return { env: this.child(env, [root.name]), unloaded: root.name };
  }

  /** A `list` or `bars` of something reached through what may be `none` shows nothing then, rather than being a mistake. */
  private absent(source: Expr, env: Env): { env: Env; absent: Expr[] } {
    let root = source;
    while (root.kind === 'query' && !root.membership) root = root.source;
    const objects: Expr[] = [];
    let head = root;
    for (; head.kind === 'member'; head = head.object) objects.unshift(head.object);
    const absent: Expr[] = [];
    let known = env;
    if (head.kind !== 'name' || !env.vars.has(head.name)) return { env, absent };
    for (const object of objects) {
      const path = this.path(object, known);
      if (path === undefined || this.check(object, known).kind !== 'optional') continue;
      // A copy, taken before the object is known to be there.
      absent.push(structuredClone(object));
      known = this.child(known, [path]);
    }
    // A list that may itself be `none` is an empty one here, so `empty` shows.
    const path = this.path(root, known);
    if (path !== undefined && !known.facts.has(path)) {
      const type = this.check(root, known);
      if (type.kind === 'optional' && type.of.kind === 'list') {
        root.blank = true;
        known = this.child(known, [path]);
      }
    }
    return { env: known, absent };
  }

  /** Only an `Id` that a `pick` can give its first item may go without a starting value. */
  startingValues(screen: Screen, types: ScreenTypes): void {
    const { picks, sources } = waits(screen);
    for (const state of screen.states) {
      if (state.value) continue;
      const { name } = state.name;
      const type = types.states.get(name)!;
      const pick = picks.get(name);
      if (type.kind === 'error') continue;
      if (type.kind !== 'Id' || !pick) {
        this.report('syntax', state.name.span, '`state` needs `=` and a starting value. For `state name: Id` without one, write a `pick` like `pick name "Choose" from item in items: item.name` outside lists and forms, or in one selected row using shared options.');
      } else if (sources(name).has(name)) {
        this.report('bad-pick', pick.from.span, `\`${name}\` cannot come from its own list: this list reads \`${name}\`, directly or through what it reads.`);
      }
    }
  }

  /** The items a `pick` or an item field chooses among: rows with an `id`, and what each is called. */
  items(from: Query, env: Env, rows?: Field): Env {
    const plain: Query = { ...from, map: undefined };
    const { inner } = this.query(plain, env);
    from.type = plain.type;
    from.newest = plain.newest;
    from.present = plain.present;
    const of = plain.type?.kind === 'list' ? bare(plain.type.of) : ERROR;
    const id = of.kind === 'record' ? this.fieldsOf(of.name).get('id') : undefined;
    if (of.kind === 'record' && id?.kind === 'optional' && bare(id).kind === 'Id' && !of.sure?.includes('id')) {
      const filter = `${from.where ? 'and' : 'where'} ${from.item.name}.id != none`;
      this.report('bad-pick', from.source.span, `Every item needs an ID. Give it an \`id: Id\` or filter missing IDs with \`${filter}\` before sorting.`);
    } else if (of.kind !== 'error' && (!id || bare(id).kind !== 'Id')) {
      if (!rows) this.report('bad-pick', from.source.span, 'Choose among items that have an `id: Id`, such as the rows of a table.');
      else this.rowKeys(rows, from, of);
    }
    this.show(from.map!, inner);
    return inner;
  }

  /** The `Id` fields of the items of a `from`. */
  private idsOf(from: Query): string[] {
    const of = from.type?.kind === 'list' ? bare(from.type.of) : undefined;
    return of?.kind === 'record' ? [...this.fieldsOf(of.name)].flatMap(([name, type]) => (type.kind === 'Id' ? [name] : [])) : [];
  }

  /** Items with no `id` are told apart by the `Id` fields that a row takes from them. */
  private rowKeys(field: Field, from: Query, of: Type): void {
    const has = of.kind === 'record' ? this.fieldsOf(of.name) : new Map<string, Type>();
    const item = from.item.name;
    const keys = field.rows!.flatMap((part) => {
      const taken = part.fallback;
      return part.type && taken?.kind === 'member' && taken.object.kind === 'name' && taken.object.name === item && has.get(taken.member.name)?.kind === 'Id' ? [taken.member.name] : [];
    });
    if (keys.length) {
      field.keys = [...new Set(keys)];
      return;
    }
    const other = [...has].find(([, type]) => type.kind === 'Id')?.[0];
    const way = other
      ? `Under the \`rows\` line write \`field ${other}: Id = ${item}.${other}\`, an \`Id\` the input takes too.`
      : `Give them an \`id: Id\`: add that line to their type, and \`id: x.id\` where the api builds them, as in \`{id: x.id, ...}\`.`;
    this.report('bad-pick', from.source.span, `\`rows ... from\` keeps each row with its item by an id, and these have none. ${way}`);
  }

  /** What `user` is on a screen: someone signed in, when the app says who can be. */
  caller(): Type | undefined {
    if (!this.signIn) return undefined;
    if (this.signIn === 'broken') return ERROR;
    // What a person may be told of themselves: the rest of their row reaches a screen only through an api.
    const own = this.fieldsOf(this.signIn.record);
    const fields = new Map<string, Type>([['id', { kind: 'Id' }], ['role', { kind: 'choice', options: this.signIn.roles }]]);
    const login = this.signIn.username ? 'username' : 'email';
    fields.set(login, bare(own.get(login)!));
    if (this.signIn.named) fields.set('name', own.get('name')!);
    this.hidden.set('(user)', fields);
    return { kind: 'record', name: '(user)' };
  }

  title(expr: Expr, env: Env, what = 'A title'): void {
    // `title Orders`: a capital and nothing in scope of that name, so it is the text that was meant.
    if (expr.kind === 'name' && /^[A-Z]/.test(expr.name) && !env.vars.has(expr.name)) {
      this.report('unknown-name', expr.span, `A title that is text needs quotes: \`title "${expr.name}"\`.`, { replace: `"${expr.name}"`, safe: true });
      return;
    }
    const type = this.check(expr, env);
    if (type.kind === 'error' || ['text', 'choice'].includes(category(type))) return;
    this.report('type-mismatch', expr.span, `${what} is Text, not ${typeName(type)}. Put it inside quotes with \`{...}\`.`);
  }

  letType({ value }: Declaration & { value?: Expr }, env: Env): Type {
    if (!value) return ERROR;
    if (value.kind === 'query') return this.listOrTest(value, env);
    const type = this.check(value, env);
    return type.kind === 'none' ? ERROR : type;
  }

  /** A bare `x in y` tests membership if x already exists, even inside parentheses. */
  listOrTest(query: Query, env: Env, expected?: Type): Type {
    if (expected?.kind === 'list' || query.bracketed || query.where || query.sort.length || query.limit || query.map || !env.vars.has(query.item.name)) {
      return this.query(query, env, true).type;
    }
    const left: Expr = { kind: 'name', name: query.item.name, span: query.item.span };
    query.membership = left;
    const expr: Expr = { kind: 'binary', op: 'in', opSpan: query.item.span, left, right: query.source, span: query.span };
    const type = this.check(expr, env);
    query.type = type;
    return type;
  }

  child(env: Env, facts: Iterable<string> = []): Env {
    const known = new Set([...env.facts, ...facts]);
    // What loads only under a condition counts as loaded where every part of that condition is known to hold.
    for (const [name, terms] of this.gated) if (env.vars.get(name)?.kind !== 'field' && terms.every((term) => known.has(term))) known.add(name);
    for (const [data, inputs] of this.loadInputs) {
      const source = env.vars.get(data)?.kind;
      if (known.has(data) && (source === 'data' || source === 'state')) {
        for (const name of inputs) {
          const kind = env.vars.get(name)?.kind;
          if (kind === 'param' || kind === 'let') known.add(name);
        }
      }
    }
    // A required field, filtered list or total is present once its sources are present. This says
    // nothing about another request, even one written with the same condition.
    for (const [name, sources] of this.loadedValues) {
      if (env.vars.get(name)?.kind !== 'let') continue;
      if (sources.every(source => known.has(source) && env.vars.get(source)?.kind !== 'field')) known.add(name);
    }
    return { vars: new Map(env.vars), facts: known, requiredByChoice: env.requiredByChoice, requiredByDecision: env.requiredByDecision, requiredWhenPresent: env.requiredWhenPresent, localsWhenPresent: env.localsWhenPresent, lenient: env.lenient, firsts: env.firsts };
  }

  // Expressions

  isBare(expr: Expr, env: Env): boolean {
    return expr.kind === 'name' && !env.vars.has(expr.name) && !LITERALS.has(expr.name) && !FOREIGN.has(expr.name) && (expr.name !== 'visitor' || this.choiceWords.has(expr.name));
  }

  rememberAggregate(binding: Binding, value: Expr, env: Env): void {
    if (value.kind === 'count') {
      const fact = observationFact(value.source, env);
      if (fact) binding.observations = fact;
    }
    // Removing duplicates preserves at least one item. A filter or limit might remove all of them.
    const list = value.kind === 'func' && value.fn === 'unique' ? value.args[0]
      : value.kind === 'sum' && value.fn && value.body.type && value.body.type.kind !== 'optional'
        && !value.source.where && !value.source.limit ? value.source.source : undefined;
    if (list?.kind !== 'name') return;
    const source = env.vars.get(list.name);
    if (source?.kind !== 'let' || source.type.kind !== 'list') return;
    binding.presentForList = { name: list.name, source, fact: emptiness(list, env).key };
  }

  private measured(binding: Binding, env: Env): boolean {
    for (let list = binding.presentForList; list && env.vars.get(list.name) === list.source; list = list.source.presentForList) {
      if (env.facts.has(list.fact)) return true;
    }
    return false;
  }

  /** The type of `expr` as it can be relied on here; `expected` gives bare words their meaning. */
  check(expr: Expr, env: Env, expected?: Type, showing = false): Type {
    const type = this.infer(expr, env, expected, showing);
    const path = this.path(expr, env);
    const lenient = path !== undefined && !env.facts.has(path) && env.lenient?.has(path);
    // The runtime admits an identity only with both ID and role. Its login key is required too.
    // A different field on the account may still be optional, even when signed in.
    const signed = type.kind === 'optional' && type.caller === path && env.facts.has('user.id')
      && typeof this.signIn === 'object' && (path === 'user.role' || path === (this.signIn.username ? 'user.username' : 'user.email'));
    const binding = expr.kind === 'name' && type.kind === 'optional' && env.vars.get(expr.name);
    const measured = binding && this.measured(binding, env);
    if (type.kind === 'optional' && path !== undefined && (env.facts.has(path) || signed || lenient || measured)) {
      expr.narrowed = true;
      if (lenient) expr.lenient = true;
      expr.type = type.of;
    } else expr.type = type;
    return expr.type;
  }

  /** Like check, for places where `none` would be meaningless. */
  value(expr: Expr, env: Env, expected?: Type): Type {
    return this.present(expr, this.check(expr, env, expected), env);
  }

  present(expr: Expr, type: Type, env: Env): Type {
    if (type.kind === 'none') return this.report('maybe-none', expr.span, '`none` cannot be used here.');
    if (type.kind !== 'optional') return type;
    // Of `a if c else b`, it is the side that can be `none` that is to be checked.
    if (expr.kind === 'cond') {
      const side = [expr.then, expr.otherwise].find((part) => part.type?.kind === 'optional');
      if (side) {
        this.present(side, side.type!, env);
        return type.of;
      }
    }
    // A sum or the like is `none` because of what it is made from: that is what to check.
    const from = madeFrom(expr).find((part) => part.type?.kind === 'optional');
    if (from) {
      this.present(from, from.type!, env);
      return type.of;
    }
    if (expr.unloaded) {
      this.report('maybe-none', expr.span, `\`${expr.unloaded}\` is loaded only under a \`when\`, so this can be \`none\`. Put the same condition on this line, or check \`${expr.unloaded} != none\` first.`);
      return type.of;
    }
    // The outermost item that may be `none` is what to check.
    let cause = expr;
    for (let at = expr; at.kind === 'member'; at = at.object) if (at.object.type?.kind === 'optional') cause = at.object;
    const path = this.path(cause, env);
    if (path !== undefined) {
      const why = cause === expr ? '' : ` because \`${path}\` can be`;
      const item = cause !== expr && env.vars.get(path)?.kind === 'item';
      const leave = item ? ` To leave such items out of the list: \`where ${path} != none and ...\`.` : '';
      this.report('maybe-none', expr.span, `\`${this.path(expr, env)}\` can be \`none\`${why}. Check it with \`${path} != none\` before using it here.${leave}`);
      return type.of;
    }
    const written = this.written(cause.span);
    const field = cause === expr ? '' : this.written(expr.span).slice(written.length);
    const why = cause === expr ? ', as `first`, `avg`, `min` and `max` of nothing are' : ` because \`${written}\` can be`;
    this.report('maybe-none', expr.span, `This can be \`none\`${why}. Name it on its own line, \`let found = ${written}\`, then use \`found${field}\` where \`found != none\`.`);
    return type.of;
  }

  /** The source a span covers. */
  /** The source line `span` is on. */
  line(span: Span): string {
    return this.lines.get(span.file)![span.line - 1]!;
  }

  written(span: Span): string {
    return this.lines.get(span.file)![span.line - 1]!.slice(span.column - 1, span.column - 1 + span.length);
  }

  path(expr: Expr, env: Env): string | undefined {
    if (env.firsts && expr.kind === 'first' && expr.source.kind === 'name') return `first(${expr.source.name})`;
    if (expr.kind === 'name') return env.vars.has(expr.name) ? expr.name : undefined;
    if (expr.kind === 'member') {
      const object = this.path(expr.object, env);
      return object === undefined ? undefined : `${object}.${expr.member.name}`;
    }
    return undefined;
  }

  infer(expr: Expr, env: Env, expected?: Type, showing = false): Type {
    switch (expr.kind) {
      case 'number':
        return NUMBER;
      case 'string':
        expr.parts.forEach((part, index) => {
          if (typeof part === 'string') return;
          const shown = bare(this.show(part, env));
          const before = expr.parts[index - 1];
          const sign = typeof before === 'string' ? /[£$€¥₹]\s*$/.exec(before)?.[0].trim() : undefined;
          if (sign && (part.kind === 'as' ? part.format.name === 'money' || part.format.name === 'moneyWhole' : shown.kind === 'Money')) {
            this.report('type-mismatch', part.span, `Money is shown with its currency sign already, so this prints two. Take the \`${sign}\` out from before the \`{\`; \`currency\` under \`app\` says which sign is used.`);
          }
        });
        return TEXT;
      case 'name':
        return this.name(expr, env, expected);
      case 'member':
        return this.member(expr, env);
      case 'not':
        this.condition(expr.operand, env);
        return BOOL;
      case 'negate': {
        const type = this.operand(expr.operand, env);
        const number = bare(type);
        if (number.kind === 'error' || category(number) === 'number') return type;
        return this.report('type-mismatch', expr.operand.span, `Arithmetic needs a number, but this is a ${typeName(type)}.`);
      }
      case 'binary':
        return this.binary(expr, env);
      case 'cond':
        return this.choose(expr, env, expected, showing);
      case 'as':
        return this.format(expr, env);
      case 'else': {
        // `??` asks about `none`, so an empty field of a form is not taken to be filled.
        const plain = expr.value.kind === 'name' || expr.value.kind === 'member';
        const value = this.check(expr.value, plain ? { ...env, lenient: undefined } : env, expected);
        const other = this.check(expr.otherwise, env, value.kind === 'none' || value.kind === 'error' ? expected : this.fallbackType(bare(value), expr.otherwise, env));
        if (value.kind === 'error' || other.kind === 'error') return ERROR;
        // Only a display can substitute words for a number, day or time. Its operands keep their own types.
        if (other.kind === 'Text' && (bare(value).kind === 'choice' || (showing && ['Number', 'Date', 'DateTime'].includes(bare(value).kind)))) return TEXT;
        const both = value.kind === 'none' ? other : this.unite(bare(value), other);
        this.whole([expr.value, expr.otherwise]);
        if (both) {
          // Where the left is always there, or never, only one side is left to write.
          // A field that may be hidden is `none` while it is.
          const hidden = expr.value.kind === 'name' && this.hideable.has(expr.value.name);
          if (value.kind === 'none' || (value.kind !== 'optional' && !hidden)) {
            this.foldedFallbacks.set(expr, { ...expr });
            Object.assign(expr, value.kind === 'none' ? expr.otherwise : expr.value);
          }
          return both;
        }
        return this.report('type-mismatch', expr.otherwise.span, `Both sides of \`??\` are the same kind of value: ${typeName(bare(value))} or ${typeName(other)}.`);
      }
      case 'list':
        return this.list(expr, env, expected);
      case 'object':
        return this.object(expr, env, expected);
      case 'duration':
        return this.report('type-mismatch', expr.span, `A length of time only means something added to or taken from a date: \`today - ${expr.unit === 'd' ? `${expr.amount}d` : '7d'}\`.`);
      case 'count': {
        if (this.headless(expr, expr.source, 'count', env)) return NUMBER;
        const loaded = this.tolerate(expr.source, env);
        expr.unloaded = loaded.unloaded;
        if (expr.source.kind === 'query') this.query(expr.source, loaded.env, true);
        else {
          const type = bare(this.check(expr.source, loaded.env));
          if (type.kind !== 'list' && type.kind !== 'error') {
            if (expr.any) this.report('type-mismatch', expr.source.span, 'A list is needed here, as in `any(orders)` or `any(o in orders where o.paid)`.');
            else this.report('type-mismatch', expr.source.span, `\`count\` counts a list, not a ${typeName(type)}.`);
          }
        }
        return loaded.unloaded && !expr.any ? optional(NUMBER) : NUMBER;
      }
      case 'sum': {
        // A record can hold a numeric list. Only a list of records needs a selector.
        const values = expr.source.source;
        if (expr.source.item.name === '$value' && values.kind === 'member' && values.object.kind === 'name') {
          const owner = env.vars.get(values.object.name);
          if (owner && bare(owner.type).kind === 'list') {
            const fn = expr.fn ?? 'sum';
            return this.report('syntax', expr.span, `\`${fn}\` names each item: \`${fn}(x in ${values.object.name}: x.${values.member.name})\`.`);
          }
        }
        const loaded = this.tolerate(expr.source, env);
        expr.unloaded = loaded.unloaded;
        const { inner } = this.query(expr.source, loaded.env, true);
        if (expr.fn === 'min' || expr.fn === 'max' || expr.fn === 'avg') {
          // These helpers ignore absent observations. Even a nonempty list may have no observations.
          const body = this.check(expr.body, inner);
          if (body.kind === 'error') return ERROR;
          const allowed = expr.fn === 'avg' ? ['number'] : ['number', 'Date', 'DateTime'];
          if (!allowed.includes(category(body))) {
            return this.report('type-mismatch', expr.body.span, `Use \`${expr.fn}(x in items: x.amount)\` with a number in place of ${typeName(body)}.`);
          }
          return this.filled(expr, expr.source, env, body);
        }
        const body = this.numeric(expr.body, inner, true);
        this.wholeResults.set(expr, this.isWholeCount(expr.body, inner));
        const result = body.kind === 'Money' ? body : NUMBER;
        return loaded.unloaded ? optional(result) : result;
      }
      case 'first': {
        if (this.headless(expr, expr.source, 'first', env)) return ERROR;
        const loaded = this.tolerate(expr.source, env);
        expr.unloaded = loaded.unloaded;
        if (expr.source.kind === 'query') return this.filled(expr, expr.source, env, this.itemOf(this.query(expr.source, loaded.env, true).type));
        const type = bare(this.check(expr.source, loaded.env));
        if (type.kind !== 'list' && type.kind !== 'error') {
          return this.report('type-mismatch', expr.source.span, `\`first\` takes a list, not a ${typeName(type)}.`);
        }
        return this.filled(expr, expr.source, env, this.itemOf(type));
      }
      case 'func':
        return this.func(expr, env);
      case 'query':
        return this.listOrTest(expr, env, expected);
    }
  }

  /** What `first`, `min`, `max` and `avg` give of `list`: it may be `none`, unless the list is known to have something. */
  private filled(expr: Expr, list: Expr, env: Env, type: Type): Type {
    // Unlike first(), these aggregates skip missing values. The count must
    // apply to the very same snapshot with no further filter or projection.
    if (this.api && !expr.unloaded && expr.kind === 'sum' && expr.fn && list.kind === 'query' &&
        !list.where && !list.limit && list.source.kind === 'name' && list.item.name === '$value' &&
        env.vars.get(list.source.name)?.kind === 'let' && env.facts.has(observedItems(list.source.name))) {
      expr.sure = true;
      return bare(type);
    }
    const fixed = list.kind === 'name' ? env.vars.get(list.name)?.nonempty : hasFixedItems(list);
    const known = !expr.unloaded && (fixed || env.facts.has(emptiness(list, env).key));
    expr.sure = known && type.kind !== 'optional' && type.kind !== 'error';
    return known ? type : optional(type);
  }

  /** `unique(e.name in items)`, where no `e` is in scope: the item was never named. */
  private headless(whole: Expr, source: Expr, fn: string, env: Env): boolean {
    if (source.kind !== 'binary' || source.op !== 'in' || source.left.kind !== 'member') return false;
    let root: Expr = source.left;
    while (root.kind === 'member') root = root.object;
    if (root.kind !== 'name' || env.vars.has(root.name)) return false;
    const right = `${fn}(${root.name} in ${this.written(source.right.span)}: ${this.written(source.left.span)})`;
    this.report('syntax', whole.span, `Name each item before the list: \`${right}\`.`, { replace: right, safe: true });
    return true;
  }

  /** A side of arithmetic: it may be `none`, which makes the result so, but not the word itself. */
  private operand(expr: Expr, env: Env): Type {
    const type = this.check(expr, env);
    return type.kind === 'none' ? this.present(expr, type, env) : type;
  }

  /** `range(0, n + 1)` is most likely meant to stop before `n + 1`, and both ends are included. */
  private fromNought(expr: Expr & { kind: 'func' }): void {
    const [from, to] = expr.args;
    if (from?.kind !== 'number' || Number(from.value) !== 0 || !to) return;
    const one = (side: Expr) => side.kind === 'number' && Number(side.value) === 1;
    const short = to.kind === 'binary' && to.op === '+' ? (one(to.right) ? to.left : one(to.left) ? to.right : undefined) : undefined;
    if (!short && to.kind !== 'count') return;
    const written = this.written((short ?? to).span);
    let code = `\`range(0, ${written}${short ? '' : ' - 1'})\``;
    if (short?.kind === 'func' && short.fn === 'days') code += `, or for the days themselves \`dates(${short.args.map((arg) => this.written(arg.span)).join(', ')})\``;
    const note = { file: expr.span.file, line: expr.span.line, message: `\`range\` includes both ends, so it starts at 0 and ends at its second number too. Write ${code}` };
    if (!this.notes.some((other) => other.line === note.line && other.file === note.file && other.message === note.message)) this.notes.push(note);
  }

  private func(expr: Expr & { kind: 'func' }, env: Env): Type {
    const [first, second] = expr.args as [Expr, Expr?];
    if ((expr.fn === 'unique' || expr.fn === 'flat') && this.headless(expr, first, expr.fn, env)) return ERROR;
    if (expr.fn === 'round' || expr.fn === 'floor' || expr.fn === 'ceil' || expr.fn === 'sqrt') {
      const type = this.check(first, env);
      if (second) this.numeric(second, env);
      if (type.kind === 'error') return ERROR;
      if (category(type) !== 'number') return this.report('type-mismatch', first.span, `\`${expr.fn}\` takes a number, not a ${typeName(type)}.`);
      // Of nothing, such as an `avg` over no items, it is nothing.
      const result = expr.fn !== 'sqrt' && bare(type).kind === 'Money' ? bare(type) : NUMBER;
      return type.kind === 'optional' ? optional(result) : result;
    }
    if (expr.fn === 'range') {
      for (const arg of expr.args) this.numeric(arg, env);
      const [from, to] = expr.args.map((arg) => (arg.kind === 'number' ? Number(arg.value) : undefined));
      if (from !== undefined && to !== undefined && to - from + 1 > RANGE_LIMIT) {
        this.report('bad-range', expr.span, `\`range\` builds at most ${RANGE_LIMIT} numbers.`);
      }
      this.fromNought(expr);
      return { kind: 'list', of: NUMBER };
    }
    if (expr.fn === 'unique') {
      const type = this.value(first, env);
      if (type.kind === 'list' || type.kind === 'error') return type;
      return this.report('type-mismatch', first.span, `\`unique\` takes a list, not a ${typeName(type)}.`);
    }
    if (expr.fn === 'flat') {
      const type = this.value(first, env);
      if (type.kind === 'error') return ERROR;
      const inner = type.kind === 'list' ? bare(type.of) : undefined;
      if (inner?.kind === 'list') return { kind: 'list', of: inner.of };
      return this.report('type-mismatch', first.span, `\`flat\` takes lists, such as \`flat(x in list: x.tags)\`, not ${typeName(type)}.`);
    }
    if (expr.fn === 'random') {
      const binding = env.draw;
      const fallback = binding?.kind === 'else' && binding.value === expr &&
        (binding.otherwise.kind === 'number' || (binding.otherwise.kind === 'string' && binding.otherwise.parts.every(p => typeof p === 'string')));
      if (binding !== expr && !fallback && !(binding?.kind === 'string' && binding.parts.includes(expr))) return this.report('type-mismatch', expr.span, 'Draw once on the server. Write `let chosen = random(list)` in an api or flow.');
      const type = bare(first.kind === 'query' ? this.query(first, env, true).type : this.check(first, env));
      if (type.kind === 'error') return ERROR;
      if (type.kind !== 'list') return this.report('type-mismatch', first.span, 'Draw from a list. Write `let chosen = random(list)`.');
      return this.filled(expr, first, env, type.of);
    }
    if (expr.fn === 'integer') {
      if (second) {
        this.check(second, env);
        if (second.kind !== 'number' || !/^(?:[1-9]|1[0-5])$/.test(second.value)) {
          return this.report('type-mismatch', second.span, 'Write `integer(text, 3)` with a whole number of decimal places from 1 to 15.');
        }
      }
      const type = bare(this.check(first, env));
      if (type.kind === 'error') return ERROR;
      if (category(type) !== 'text') return this.report('type-mismatch', first.span, 'Write `integer(text)` with a text value.');
      return optional(NUMBER);
    }
    if (expr.fn === 'codepoints') {
      const type = bare(this.check(first, env));
      if (type.kind === 'error') return ERROR;
      if (category(type) !== 'text') return this.report('type-mismatch', first.span, 'Write `codepoints(text)` with a text value.');
      return { kind: 'list', of: NUMBER };
    }
    if (expr.fn === 'split' || expr.fn === 'join') {
      const split = expr.fn === 'split';
      const source = bare(this.check(first, env));
      const separator = second && this.value(second, env);
      if (source.kind === 'error' || separator?.kind === 'error') return ERROR;
      const example = split ? '`split(text)` or `split(text, ",")`' : '`join(texts, ", ")`';
      if (separator && category(separator) !== 'text') return this.report('type-mismatch', second!.span, `Use a text separator. Write ${example}.`);
      if (split) {
        if (category(bare(source)) !== 'text') return this.report('type-mismatch', first.span, `Split a text. Write ${example}.`);
        return { kind: 'list', of: TEXT };
      }
      if (source.kind === 'list' && source.of.kind === 'optional') {
        if (source.of.of.kind === 'Number') return this.report('type-mismatch', first.span, 'A number may be missing. Write `join(n in numbers where n != none: n, ", ")` to leave it out.');
        return this.report('type-mismatch', first.span, 'A text may be missing. Write `join(x in texts where x != none: x, ", ")` to leave it out.');
      }
      if (source.kind !== 'list' || (category(source.of) !== 'text' && source.of.kind !== 'Number')) return this.report('type-mismatch', first.span, `Join a list of texts or numbers. Write ${example}.`);
      return TEXT;
    }
    if (expr.fn === 'plural') {
      const [count, ...named] = expr.args.map((arg, index) => (index ? this.value(arg, env) : this.check(arg, env)));
      if (count!.kind !== 'error' && category(bare(count!)) !== 'number') return this.report('type-mismatch', first.span, `\`plural\` takes a number and then the word, as in \`plural(count(list), "flow")\`, not ${typeName(count!)}.`);
      const wrong = named.findIndex((type) => type.kind !== 'error' && category(type) !== 'text');
      if (wrong >= 0) return this.report('type-mismatch', expr.args[wrong + 1]!.span, `\`plural\` takes its words as text, not ${typeName(named[wrong]!)}.`);
      return count!.kind === 'optional' || count!.kind === 'none' ? optional(TEXT) : TEXT;
    }
    if (expr.fn === 'lower' || expr.fn === 'upper' || expr.fn === 'replace' || expr.fn === 'trim') {
      // Of no text there is none; `from` and `to` of `replace` must be there.
      const types = expr.args.map((arg, index) => (index ? this.value(arg, env) : this.check(arg, env)));
      const wrong = types.findIndex((type, index) => type.kind !== 'error' && category(index ? type : bare(type)) !== 'text');
      if (wrong >= 0) return this.report('type-mismatch', expr.args[wrong]!.span, `\`${expr.fn}\` takes text, not a ${typeName(types[wrong]!)}.`);
      if (types.some((type) => type.kind === 'error')) return ERROR;
      return types[0]!.kind === 'optional' || types[0]!.kind === 'none' ? optional(TEXT) : TEXT;
    }
    if (expr.fn === 'length') {
      const type = this.check(first, env);
      if (type.kind === 'error') return ERROR;
      if (bare(type).kind === 'list') return this.report('type-mismatch', first.span, '`length` counts the characters of a text: a list has `count(...)`.');
      if (category(bare(type)) !== 'text') return this.report('type-mismatch', first.span, `\`length\` takes text, not a ${typeName(type)}.`);
      return type.kind === 'optional' || type.kind === 'none' ? optional(NUMBER) : NUMBER;
    }
    if (expr.fn === 'readingTime') {
      if (!this.surface.page || this.inServer) this.report('bad-view', expr.span, '`readingTime` counts the minutes to read a text on a `page` of a site.');
      const type = this.value(first, env);
      if (type.kind !== 'error' && category(type) !== 'text') return this.report('type-mismatch', first.span, `\`readingTime\` takes text, not a ${typeName(type)}.`);
      return NUMBER;
    }
    if (expr.fn === 'validEmail' || expr.fn === 'alphanumeric' || expr.fn === 'letters' || expr.fn === 'digits') {
      const type = bare(this.check(first, env));
      if (type.kind === 'error') return ERROR;
      if (category(type) !== 'text') return this.report('type-mismatch', first.span, `\`${expr.fn}\` takes text, not a ${typeName(type)}.`);
      return BOOL;
    }
    const time = expr.fn === 'hour' || expr.fn === 'minute';
    let missing = false;
    for (const arg of expr.args) {
      const actual = expr.fn === 'dates' ? this.value(arg, env) : this.check(arg, env);
      missing ||= actual.kind === 'optional';
      const type = bare(actual);
      if (type.kind === 'error' || type.kind === 'DateTime' || (type.kind === 'Date' && !time)) continue;
      const takes = expr.args.length === 2 ? 'two dates' : time ? 'a DateTime' : 'a date';
      this.report('type-mismatch', arg.span, `\`${expr.fn}\` takes ${takes}, not a ${typeName(type)}.`);
    }
    return expr.fn === 'dates' ? { kind: 'list', of: { kind: 'Date' } } : missing ? optional(NUMBER) : NUMBER;
  }

  itemOf(type: Type): Type {
    return type.kind === 'list' ? type.of : ERROR;
  }

  /** A screen that names a table: the line that loads it. */
  private tableInScreen(expr: Expr & { kind: 'name' }): Type {
    const of = this.server.tables.get(expr.name);
    const api = this.server.apis.find(({ decl, reply, inputs }) => {
      const rows = reply?.kind === 'list' && reply.of.kind === 'record' ? reply.of.name : undefined;
      return decl.method === 'GET' && !decl.params.length && rows !== undefined && rows === of && ![...inputs.values()].some((input) => input.required);
    });
    const line = api && `data ${expr.name}: [${of}] = GET ${api.decl.path}`;
    const on = this.surface.page ? 'page' : 'screen';
    return this.report(
      'unknown-name',
      expr.span,
      `\`${expr.name}\` is a table, which a ${on} reads through an api. ${line ? `Add \`${line}\` under \`${on} ${this.screen}\`.` : `Write an \`api GET /${expr.name}\` that returns it, and load it with a \`data\` line.`}`,
    );
  }

  /** A name in scope that is also a choice word, so the other side of a comparison decides which it is. */
  mayBeWord(expr: Expr, env: Env): boolean {
    return expr.kind === 'name' && this.choiceWords.has(expr.name) && env.vars.has(expr.name) && env.vars.get(expr.name)!.kind !== 'user';
  }

  name(expr: Expr & { kind: 'name' }, env: Env, expected?: Type): Type {
    const binding = env.vars.get(expr.name);
    // `user.role == user`: a role may share its name with the person signed in.
    const roleWord = binding?.kind === 'user' && expected && bare(expected).kind === 'choice' && (bare(expected) as Type & { kind: 'choice' }).options.includes(expr.name);
    if (binding?.kind === 'user' && !roleWord && this.inServer && binding.type.kind === 'record' && !this.ofCaller.has(expr)) {
      return this.report('type-mismatch', expr.span, '`user` is not a value by itself: use `user.id`, or another field, such as `user.role`.');
    }
    if (binding && !roleWord) {
      const choice = expected && bare(expected);
      if (choice?.kind === 'choice' && choice.options.includes(expr.name) && this.mayBeWord(expr, env)) {
        const own = bare(binding.type);
        // Only one reading type-checks unless the value is a choice that could be compared too.
        if (own.kind !== 'choice' && own.kind !== 'error') {
          expr.ref = 'choice';
          return choice;
        }
        if (own.kind === 'choice' && own.options.some((option) => choice.options.includes(option))) {
          this.report('shadowed-choice', expr.span, `\`${expr.name}\` could be the choice \`${expr.name}\` or the ${KINDS[binding.kind]} \`${expr.name}\`. Rename the ${KINDS[binding.kind]}.`);
          return ERROR;
        }
      }
      expr.ref = 'var';
      if (bare(binding.type).kind === 'Password' && !this.sanctioned.has(expr)) {
        return this.report('bad-password', expr.span, `\`${expr.name}\` is a \`Password\`, which is only written: \`add\` stores it from the \`input\`, and a form's \`field\` sends it. It cannot be read, compared, shown or passed on.`);
      }
      return binding.type;
    }
    const literal = LITERALS.get(expr.name);
    if (literal) {
      expr.ref = 'literal';
      return literal;
    }
    const foreign = FOREIGN.get(expr.name);
    if (foreign) {
      return this.report('unknown-name', expr.span, `Write \`${foreign}\`, not \`${expr.name}\`.`, { suggestion: foreign, replace: foreign, safe: true });
    }
    const want = expected && bare(expected);
    if (want?.kind === 'choice' && want.options.includes(expr.name)) {
      expr.ref = 'choice';
      return want;
    }
    // Compared with something already reported, such as `user.role` without sign-in.
    if (want?.kind === 'error' && (this.signIn === 'broken' || this.choiceWords.has(expr.name))) return ERROR;
    if (expr.name === 'visitor') {
      if (this.inServer && !this.inFlow && this.api?.allow.includes('anyone')) {
        this.api.visitor = true;
        expr.ref = 'var';
        return TEXT;
      }
      return this.report('unknown-name', expr.span, '`visitor` tells one caller from another in an `api` that says `allow anyone`, and only there.');
    }
    if (this.contents.has(expr.name)) {
      return this.report('unknown-name', expr.span, `\`${expr.name}\` is content, which only pages read.`);
    }
    if (expr.name === 'user' && this.surface.page && !this.inServer) {
      return this.report('no-users', expr.span, 'A page is drawn for everyone, so it has no `user`.');
    }
    if (expr.name === 'user' && this.publicScreens.has(this.screen)) {
      return this.report('no-users', expr.span, `\`${this.screen}\` is public: it is shown before anyone signs in, so there is no \`user\`.`);
    }
    if (expr.name === 'user' && this.inFlow) {
      return this.report('unknown-name', expr.span, 'A flow has no `user`: nobody is calling it. Take the id as a parameter.');
    }
    if (expr.name === 'user') {
      return this.report('no-users', expr.span, '`user` is who is signed in, and this app has no sign-in. Add `users table: Type` under `app`.');
    }
    if (Object.hasOwn(LONG_UNITS, expr.name) || (UNITS as readonly string[]).includes(expr.name)) {
      const unit = LONG_UNITS[expr.name]?.[1] ?? expr.name;
      return this.report('unknown-name', expr.span, `There is nothing called \`${expr.name}\` here. A length of time is one word, such as \`7${unit}\`; for as many as \`n\`, write \`n * 1${unit}\`.`);
    }
    if (this.refusedTables.has(expr.name)) return ERROR;
    if (!this.inServer && this.program.tables.some((table) => table.name.name === expr.name)) return this.tableInScreen(expr);
    if (want?.kind === 'choice') {
      // `hospital if treatment == hospital else ...`: the word tested for, given as the value.
      const line = this.lines.get(expr.span.file)![expr.span.line - 1]!;
      const tested = new RegExp(`(?<![\\w.])${expr.name} if ([\\w.]+) == ${expr.name}(?!\\w)`).exec(line)?.[1];
      if (tested) {
        const right = `${want.options[0]} if ${tested} == ${expr.name}`;
        return this.report('bad-choice', expr.span, `\`${expr.name}\` is not one of ${want.options.join(', ')}. It is what \`${tested}\` is tested for; before \`if\` goes what this value is then, as in \`${right}\`.`, { expected: want.options });
      }
      const near = closest(expr.name, want.options).suggestion ? want.options : [...want.options, ...env.vars.keys()];
      const { suggestion, sameCase } = closest(expr.name, near);
      return this.report(
        'bad-choice',
        expr.span,
        `\`${expr.name}\` is not one of ${want.options.join(', ')}.${suggestion ? ` Did you mean \`${suggestion}\`?` : ''}`,
        { expected: want.options, suggestion, replace: sameCase ? suggestion : undefined, safe: true },
      );
    }
    if (this.diagnostics.hyphenated.includes(expr.name)) {
      return this.report('unknown-name', expr.span, `\`${expr.name}\` is one word here, the value of a choice. To take one from the other, write \`${expr.name.replaceAll('-', ' - ')}\`.`);
    }
    if (this.typedRows(expr.name)) {
      return this.report('unknown-name', expr.span, `\`${expr.name}\` is what is typed in \`rows ${expr.name}\`: read it inside the form, for example \`text count(${expr.name})\`.`);
    }
    const forgotten = expr.label ? ` Text is written in quotes: \`"${expr.name}"\`.` : '';
    const said = `There is nothing called \`${expr.name}\` here.${forgotten}`;
    // One capital word where a label stands, near to no name, is the text it says.
    if (expr.label && /^[A-Z][a-z]+$/.test(expr.name) && !closest(expr.name, [...env.vars.keys()]).suggestion) {
      this.report('unknown-name', expr.span, said, { expected: [...env.vars.keys()], replace: `"${expr.name}"`, safe: true });
    } else this.diagnostics.unknown('unknown-name', expr.span, said, expr.name, [...env.vars.keys()]);
    return ERROR;
  }

  /** Where `user` may stand whole: before a `.`, and in a comparison. */
  private ofCaller = new WeakSet<Expr>();

  member(expr: Expr & { kind: 'member' }, env: Env): Type {
    this.ofCaller.add(expr.object);
    const read = this.check(expr.object, env);
    if (read.kind === 'none') return this.present(expr.object, read, env);
    if (read.kind === 'error') return ERROR;
    // A field of an item that may be `none` may be `none` too.
    const object = bare(read);
    // `.length` is `length(text)` and `count(list)`; a field of that name is still read as one.
    if (expr.member.name === 'length' && (object.kind === 'Text' || object.kind === 'Email' || object.kind === 'Url' || object.kind === 'list')) {
      const of = expr.object;
      delete (expr as Partial<typeof expr>).object;
      delete (expr as Partial<typeof expr>).member;
      Object.assign(expr, object.kind === 'list' ? { kind: 'count', source: of } : { kind: 'func', fn: 'length', args: [of] });
      // Where `none` would be meaningless, whoever asked for this says so.
      return this.infer(expr, env);
    }
    const found = this.field(expr, object);
    return read.kind === 'optional' && found.kind !== 'error' ? optional(found) : found;
  }

  private field(expr: Expr & { kind: 'member' }, object: Type): Type {
    const { name, span } = expr.member;
    if (object.kind === 'record') {
      const fields = this.fieldsOf(object.name);
      const type = fields.get(name);
      if (type?.kind === 'record' && object.sure) {
        const nested = object.sure.filter(path => path.startsWith(name + '.')).map(path => path.slice(name.length + 1));
        if (nested.length) return { ...type, sure: nested };
      }
      if (type?.kind === 'optional' && object.sure?.includes(name)) {
        expr.filtered = true;
        return type.of;
      }
      if (type) return type;
      if (name === this.password?.field && [this.password.record, '(user)', '(anyone)'].includes(object.name)) {
        return this.report('bad-password', span, `A \`Password\` is only written: nothing reads \`${name}\` back.`);
      }
      if ((object.name === '(user)' || object.name === '(anyone)') && !this.inServer) {
        return this.report('unknown-field', span, `A screen has only \`user.id\`, \`.role\`, \`.email\` and \`.name\`. For \`${name}\`, load it in an api and send it: \`return {${name}: user.${name}}\`.`);
      }
      this.diagnostics.unknown('unknown-field', span, `\`${typeName(object)}\` has no field \`${name}\`.`, name, [...fields.keys()]);
      return ERROR;
    }
    const hint = object.kind === 'list' ? ' Use `count(...)` or `sum(...)` on a list.' : '';
    return this.report('unknown-field', span, `A ${typeName(object)} has no fields.${hint}`);
  }

  /** A missing flag on a read-only label is neither yes nor no. Never infer a permission from it. */
  private displayCondition(expr: Expr, env: Env): Expr {
    if (expr.kind === 'binary' && expr.op === 'and') {
      expr.left = this.displayCondition(expr.left, env);
      return expr;
    }
    const flag = expr.kind === 'not' ? expr.operand : expr;
    if (flag.kind !== 'member' || !this.path(flag, env)) return expr;
    const { result, wrong } = this.diagnostics.aside(() => this.check(structuredClone(flag), env));
    if (wrong || result.kind !== 'optional' || result.of.kind !== 'Bool') return expr;
    const { span } = expr;
    const right: Expr = { kind: 'name', name: expr.kind === 'not' ? 'false' : 'true', span };
    return { kind: 'binary', op: '==', left: flag, right, opSpan: span, span };
  }

  condition(expr: Expr, env: Env): void {
    // `when item` asks whether there is one: no item is yes or no by itself.
    if ((expr.kind === 'name' || expr.kind === 'member') && !this.isBare(expr, env)) {
      const found = this.check(expr, env);
      if (found.kind === 'optional' && found.of.kind === 'record') {
        const left: Expr = { ...expr };
        const right: Expr = { kind: 'name', name: 'none', span: expr.span };
        Object.assign(expr, { kind: 'binary', op: '!=', opSpan: expr.span, left, right });
      }
    }
    const type = this.value(expr, env, BOOL);
    if (type.kind !== 'Bool' && type.kind !== 'error') {
      this.report('not-bool', expr.span, `A condition must be yes or no, but this is a ${typeName(type)}.`);
    }
  }

  numeric(expr: Expr, env: Env, skipMissing = false): Type {
    const type = skipMissing ? bare(this.check(expr, env)) : this.value(expr, env);
    if (type.kind === 'error' || category(type) === 'number') return type;
    return this.report('type-mismatch', expr.span, `Arithmetic needs a number, but this is a ${typeName(type)}.`);
  }

  isNone = (side: Expr): boolean => side.kind === 'name' && (side.name === 'none' || FOREIGN.get(side.name) === 'none');

  /** Only immutable request inputs can carry this proof across writes. */
  private inputChoice(expr: Expr, env: Env): string | undefined {
    if (expr.kind === 'binary' && expr.op === '==' && expr.left.kind === 'name' &&
        env.vars.get(expr.left.name)?.kind === 'input' && expr.right.kind === 'name' && expr.right.ref === 'choice') {
      return `${expr.left.name}=${expr.right.name}`;
    }
  }

  private testedInput(expr: Expr, env: Env, op: '==' | '!='): string | undefined {
    if (expr.kind === 'binary' && expr.op === op && expr.left.kind === 'name' && this.isNone(expr.right)
      && env.vars.get(expr.left.name)?.kind === 'input') return expr.left.name;
  }

  rememberPresence(test: Expr, condition: Expr, env: Env, op: '==' | '!='): void {
    const input = this.testedInput(test, env, op);
    if (!input) return;
    const facts = this.facts(condition, env)[0];
    // Writes can change the fields of a local row, but cannot rebind the local.
    const key = env.vars.get(input)!;
    const locals = new Map(env.localsWhenPresent?.get(key));
    for (const name of facts) {
      const binding = env.vars.get(name);
      if (binding?.kind === 'let') locals.set(name, binding);
    }
    if (locals.size) env.localsWhenPresent = new Map(env.localsWhenPresent).set(key, locals);
    const fields = facts.filter(path => {
      const parts = path.split('.');
      return parts.length === 2 && env.vars.get(parts[0]!)?.kind === 'load';
    });
    if (!fields.length) return;
    const known = new Map(env.requiredWhenPresent);
    known.set(input, [...new Set([...(known.get(input) ?? []), ...fields])]);
    env.requiredWhenPresent = known;
  }

  /** Only an OR can be established by either side on its own. A stored
   * decision stays fixed even if the original expression reads mutable data. */
  decisions(expr: Expr, env: Env, result = new Set<Binding>()): Set<Binding> {
    if (expr.kind === 'binary' && expr.op === 'or') {
      this.decisions(expr.left, env, result);
      this.decisions(expr.right, env, result);
    } else if (expr.kind === 'name' && expr.ref === 'var') {
      const flag = env.vars.get(expr.name);
      if (flag?.type.kind === 'Bool' && (flag.kind === 'let' || flag.kind === 'input')) {
        result.add(flag);
        for (const part of flag.alternatives ?? []) result.add(part);
      }
    }
    return result;
  }

  rememberRequired(when: Expr, condition: Expr, env: Env): void {
    const flags = this.decisions(when, env);
    if (flags.size) {
      const known = new Map(env.requiredByDecision);
      const present = this.facts(condition, env)[0];
      for (const flag of flags) {
        const values = new Map(known.get(flag));
        for (const name of present) {
          // A local snapshot cannot become absent. Its fields can still change.
          const binding = env.vars.get(name);
          if (binding?.kind === 'input' || binding?.kind === 'let') values.set(name, binding);
        }
        if (values.size) known.set(flag, values);
      }
      env.requiredByDecision = known;
    }
    const key = this.inputChoice(when, env);
    if (!key) return;
    const names = this.facts(condition, env)[0].filter(name => env.vars.get(name)?.kind === 'input');
    if (!names.length) return;
    // A nested block may never run. Do not mutate its parent's map.
    const known = new Map(env.requiredByChoice);
    known.set(key, [...new Set([...(known.get(key) ?? []), ...names])]);
    env.requiredByChoice = known;
  }

  /** Paths that are known not to be `none` when `expr` is true, and when it is false. */
  facts(expr: Expr, env: Env): [string[], string[]] {
    if (expr.kind === 'name') {
      const binding = env.vars.get(expr.name);
      const present = binding?.presentWhenTrue;
      const required = binding && expr.ref === 'var' && env.requiredByDecision?.get(binding);
      if (present || required) {
        const visible = (present ?? []).filter(path => env.vars.get(path)?.kind !== 'field');
        if (required) for (const [name, value] of required) {
          if (env.vars.get(name) === value) visible.push(name);
        }
        return [this.gated.size ? [...visible, term(expr)] : visible, []];
      }
    }
    const [yes, no] = this.comparisons(expr, env);
    if (env.requiredWhenPresent || env.localsWhenPresent) {
      const present = this.testedInput(expr, env, '!=');
      const input = present ?? this.testedInput(expr, env, '==');
      if (input) {
        const known = [...(env.requiredWhenPresent?.get(input) ?? [])];
        for (const [name, binding] of env.localsWhenPresent?.get(env.vars.get(input)!) ?? []) {
          if (env.vars.get(name) === binding) known.push(name);
        }
        return present ? [[...yes, ...known], no] : [yes, [...no, ...known]];
      }
    }
    if (env.requiredByChoice) {
      const key = this.inputChoice(expr, env);
      if (key) return [[...yes, ...(env.requiredByChoice.get(key) ?? [])], no];
    }
    // Loads run before form fields exist. Identical spelling inside a form
    // does not prove that a request guarded by an outer name ran.
    if (this.gated.size && [...namesRead(expr)].some(name => env.vars.get(name)?.kind === 'field')) return [yes, no];
    // On the right of "id == none or ...", the load guarded by "id != none" ran.
    if (this.gated.size && expr.kind === 'binary' && expr.op === '==' && this.isNone(expr.right)
      && expr.left.kind === 'name' && env.vars.get(expr.left.name)?.kind === 'param') {
      return [[...yes, term(expr)], [...no, term({ ...expr, op: '!=' })]];
    }
    // A single signed-in role excludes each other role. Only use a literal choice,
    // since a variable named like another role could hold the same value.
    if (this.gated.size && expr.kind === 'binary' && expr.op === '==' && this.isRole(expr.left) &&
        expr.right.kind === 'name' && expr.right.ref === 'choice' && typeof this.signIn === 'object') {
      const word = expr.right;
      const excluded = this.signIn.roles.filter(name => name !== word.name)
        .map(name => term({ ...expr, op: '!=', right: { ...word, name } }));
      return [[...yes, term(expr), ...excluded, ...(this.roleGates.get(word.name) ?? [])], no];
    }
    // An `and` holds what its parts hold; anything else is one part, known by how it is written.
    return this.gated.size && !(expr.kind === 'binary' && expr.op === 'and') ? [[...yes, term(expr)], no] : [yes, no];
  }

  private comparisons(expr: Expr, env: Env): [string[], string[]] {
    if (expr.kind === 'not') {
      const [yes, no] = this.facts(expr.operand, env);
      return [no, yes];
    }
    // Missing text is tested as the empty string, which all four checks reject.
    if (expr.kind === 'func' && ['letters', 'digits', 'alphanumeric', 'validEmail'].includes(expr.fn)) {
      const path = expr.args[0] && this.path(expr.args[0], env);
      if (path) return [present(path), []];
    }
    if (expr.kind !== 'binary') return [[], []];
    if (expr.op === 'and' || expr.op === 'or') {
      const [leftYes, leftNo] = this.facts(expr.left, env);
      const [rightYes, rightNo] = this.facts(expr.right, env);
      const both = (a: string[], b: string[]) => a.filter((path) => b.includes(path));
      return expr.op === 'and' ? [[...leftYes, ...rightYes], both(leftNo, rightNo)] : [both(leftYes, rightYes), [...leftNo, ...rightNo]];
    }
    const required = (type?: Type) => !!type && !['optional', 'none', 'error'].includes(type.kind);
    const sure = (side: Expr) => required(side.type);
    if (expr.op === 'in') {
      // A literal is checked item by item. Its list type alone can hide a missing item.
      const list = expr.right.type && bare(expr.right.type);
      const excludesNone = expr.right.kind === 'list' ? expr.right.items.every(sure)
        : list?.kind === 'list' && required(list.of);
      const path = excludesNone && this.path(expr.left, env);
      return [path ? present(path) : [], []];
    }
    const some = counted(expr, env, this);
    if (some) return some;
    if (expr.op !== '==' && expr.op !== '!=') return [[], []];
    const empty = (side: Expr) => side.kind === 'string' && side.parts.join('') === '';
    const text = empty(expr.right) ? expr.left : empty(expr.left) ? expr.right : undefined;
    if (text?.kind === 'name') return expr.op === '!=' ? [[`text:${text.name}`], []] : [[], [`text:${text.name}`]];
    const other = this.isNone(expr.right) ? expr.left : this.isNone(expr.left) ? expr.right : undefined;
    if (other) {
      const found = this.path(other, env);
      if (found === undefined) return [[], []];
      return expr.op === '!=' ? [present(found), []] : [[], present(found)];
    }
    // What equals a value that is always there is there too: `d.swap.status == offered` has a swap.
    const known = [[expr.left, expr.right], [expr.right, expr.left]].flatMap(([side, against]) => {
      const found = sure(against!) ? this.path(side!, env) : undefined;
      return found === undefined ? [] : present(found);
    });
    return expr.op === '==' ? [known, []] : [[], known];
  }

  binary(expr: Expr & { kind: 'binary' }, env: Env): Type {
    // `list.includes(x)` is `x in list`, which only the type of what was called on tells.
    if (expr.includes && bare(this.check(expr.left, env)).kind === 'list') {
      delete expr.includes;
      Object.assign(expr, { op: 'in', left: expr.right, right: expr.left });
    }
    const { op, left, right } = expr;
    // Comparing with `user` has a message of its own.
    if (op === '==' || op === '!=' || op === 'in') for (const side of [left, right]) this.ofCaller.add(side);
    switch (op) {
      case 'and':
      case 'or': {
        if (op === 'or' && !this.isBare(left, env)) {
          const given = bare(this.check(left, env, BOOL));
          if (given.kind !== 'Bool' && given.kind !== 'error' && given.kind !== 'record') {
            const written = `${this.written(left.span)} ?? ${this.written(right.span)}`;
            this.report('not-bool', expr.opSpan, `\`or\` joins conditions. For a value where there is none, write \`${written}\`.`);
            return ERROR;
          }
        }
        this.condition(left, env);
        const [yes, no] = this.facts(left, env);
        this.condition(right, this.child(env, op === 'and' ? yes : no));
        return BOOL;
      }
      case '==':
      case '!=':
        this.equality(expr, env);
        return BOOL;
      case '<':
      case '<=':
      case '>':
      case '>=': {
        const [a, b] = this.pair(left, right, env);
        // Only the comparison synthesized for a numeric or date aggregate skips missing readings.
        if (expr.extreme && (a.kind === 'none' || b.kind === 'none' || category(a) === category(b))
            && ['number', 'Date', 'DateTime'].includes(category(a.kind === 'none' ? b : a))) {
          this.checkCaller(left, env);
          this.checkCaller(right, env);
          return BOOL;
        }
        const l = this.present(left, a, env);
        const r = this.present(right, b, env);
        if (l.kind === 'error' || r.kind === 'error') return BOOL;
        const group = category(l);
        const numbers = (type: Type) => type.kind === 'list' && type.of.kind !== 'optional' && category(type.of) === 'number';
        if (numbers(l) && numbers(r)) return BOOL;
        if (l.kind === 'choice' && r.kind === 'choice') {
          if (l.options.length !== r.options.length || l.options.some((word, index) => word !== r.options[index])) {
            this.report('type-mismatch', expr.opSpan, `To compare positions, declare both choices in the same order, such as \`${typeName(l)}\`.`);
          }
          return BOOL;
        }
        if (group !== category(r) && !dates(l, r)) this.mismatch(expr, env, l, r);
        else if (!['number', 'text', 'Date', 'DateTime'].includes(group)) {
          this.report('type-mismatch', expr.opSpan, `\`${op}\` does not order ${typeName(l)} values.`);
        }
        return BOOL;
      }
      case 'in':
        this.membershipTest(expr, env);
        return BOOL;
      case 'contains':
      case 'startsWith':
      case 'endsWith': {
        for (const side of [left, right]) {
          const type = this.either(side, env);
          if (type.kind !== 'error' && type.kind !== 'none' && category(type) !== 'text') {
            this.report('type-mismatch', side.span, `\`${expr.op}\` works on text, not ${typeName(type)}.${expr.op === 'contains' ? ' For a list, use `x in list`.' : ''}`);
          }
          this.checkCaller(side, env);
        }
        return BOOL;
      }
      default:
        return this.arithmetic(expr, env);
    }
  }

  /** `date + 7d` and `date - 30m`. */
  shift(expr: Expr & { kind: 'binary' }, duration: Expr & { kind: 'duration' }, env: Env): Type {
    const given = this.operand(expr.left, env);
    const date = bare(given);
    duration.type = NUMBER;
    const text = `${duration.amount}${duration.unit}`;
    if (date.kind === 'error') return ERROR;
    if (date.kind !== 'Date' && date.kind !== 'DateTime') {
      return this.report('type-mismatch', duration.span, `\`${text}\` can only be added to or taken from a date, not a ${typeName(date)}.`);
    }
    let absent = given.kind === 'optional';
    if (duration.times) {
      const times = this.operand(duration.times, env);
      if (times.kind !== 'error' && category(bare(times)) !== 'number') {
        this.report('type-mismatch', duration.times.span, `Arithmetic needs a number, but this is a ${typeName(times)}.`);
      }
      absent ||= times.kind === 'optional';
    }
    // A time of day added to a date is a moment of it, counted from midnight.
    const result: Type = date.kind === 'Date' && (duration.unit === 's' || duration.unit === 'm' || duration.unit === 'h') ? { kind: 'DateTime' } : date;
    return absent ? optional(result) : result;
  }

  arithmetic(expr: Expr & { kind: 'binary' }, env: Env): Type {
    const { left, right, op } = expr;
    // Keep the unit outside the condition, as in `day + ((1 if short else 3) * 1d)`.
    if ((op === '+' || op === '-') && right.kind === 'cond') {
      const choice = durationChoice(right);
      if (choice) {
        expr.right = { kind: 'duration', unit: choice.unit, amount: 1, times: choice.amount, span: right.span };
        return this.shift(expr, expr.right, env);
      }
    }
    // `day + (n * 1d)`: that many lengths of time.
    if ((op === '+' || op === '-') && right.kind === 'binary' && right.op === '*') {
      const [length, times] = right.left.kind === 'duration' ? [right.left, right.right] : [right.right, right.left];
      if (length.kind === 'duration' && times.kind !== 'duration') Object.assign(right, { ...length, times, span: right.span });
    }
    if (right.kind === 'duration' && left.kind !== 'duration' && (op === '+' || op === '-')) return this.shift(expr, right, env);
    const duration = left.kind === 'duration' ? left : right.kind === 'duration' ? right : undefined;
    if (duration) {
      const text = `${duration.amount}${duration.unit}`;
      const message =
        op === '*' || op === '/'
          ? 'A length of time is multiplied only where it is added to or taken from a date, as in `day + (n * 1d)`.'
          : op === '+'
            ? `Write the date first: \`today + ${text}\`.`
            : `\`${text}\` can only be added to or taken from a date.`;
      // The same sum, the other way round.
      let turned;
      if (op === '+' && left.kind === 'duration' && right.kind !== 'duration') {
        const line = this.lines.get(expr.span.file)![expr.span.line - 1]!;
        const other = line.slice(right.span.column - 1, right.span.column - 1 + right.span.length);
        if (other === 'today' || other === 'now') turned = { fix: [{ line: duration.span.line, column: duration.span.column, length: right.span.column + right.span.length - duration.span.column, replacement: `${other} + ${text}` }], safe: true };
      }
      return this.report('type-mismatch', duration.span, message, turned);
    }
    const quoted = (side: Expr): boolean => side.kind === 'string' || (side.kind === 'binary' && side.op === '+' && (quoted(side.left) || quoted(side.right)));
    // `"Hi " + name` is the text `"Hi {name}"`, where `none` shows nothing. One side is written in quotes:
    // `total + name` is more likely a mistake.
    if (op === '+' && (quoted(left) || quoted(right))) {
      const sides = [left, right].map((side) => bare(this.check(side, env)).kind);
      if (!sides.includes('error')) {
        for (const side of [left, right]) this.show(side, env);
        const parts = [left, right].flatMap((side) => (side.kind === 'string' ? side.parts : [side]));
        Object.assign(expr, { kind: 'string', parts });
        return TEXT;
      }
    }
    // A literal of blank slots gets its item type from the other list.
    const blanks = (side: Expr) => op === '+' && side.kind === 'list' && side.items.length > 0 && side.items.every(this.isNone);
    const slots = (side: Expr, other: Type) => other.kind === 'list' && other.of.kind !== 'error'
      ? this.check(side, env, { kind: 'list', of: optional(other.of) })
      : this.operand(side, env);
    let a: Type, b: Type;
    if (blanks(left)) {
      b = this.operand(right, env);
      a = slots(left, b);
    } else {
      a = this.operand(left, env);
      b = blanks(right) ? slots(right, a) : this.operand(right, env);
    }
    if (a.kind === 'error' || b.kind === 'error') return ERROR;
    if (op === '+' && a.kind === 'list' && b.kind === 'list') {
      // Use the same element checks and copying semantics as flat([left, right]).
      const common = this.unite(a, b);
      if (!common) return this.report('type-mismatch', expr.opSpan, `Join lists of the same type, such as \`[1] + [2]\`. These hold ${typeName(a.of)} and ${typeName(b.of)}.`);
      const lists: Expr = { kind: 'list', items: [left, right], span: expr.span, type: { kind: 'list', of: common } };
      Object.assign(expr, { kind: 'func', fn: 'flat', args: [lists] });
      return common;
    }
    const [l, r] = [bare(a), bare(b)];
    // `none` in, `none` out.
    const given = (type: Type): Type => (a.kind === 'optional' || b.kind === 'optional' ? optional(type) : type);
    if (op === '+' && l.kind === 'Text' && r.kind === 'Text') return given(TEXT);
    const dated = (type: Type) => category(type) === 'Date' || category(type) === 'DateTime';
    if (dated(l) && dated(r)) {
      const line = this.lines.get(expr.span.file)![expr.span.line - 1]!;
      const text = (side: Expr) => line.slice(side.span.column - 1, side.span.column - 1 + side.span.length);
      const call = `(${text(right)}, ${text(left)})`;
      return this.report('type-mismatch', expr.opSpan, `Dates cannot be ${op === '-' ? 'subtracted' : 'used in arithmetic'}. The time between them is \`days${call}\` or \`hours${call}\`; to compare them, write \`a < b - 7d\`.`);
    }
    if (dated(l) && category(r) === 'number' && (op === '+' || op === '-')) {
      return this.report('type-mismatch', expr.opSpan, `Say how long, as a number with its unit against it: \`${right.kind === 'number' ? right.value : '7'}d\`.`);
    }
    if (category(l) !== 'number' || category(r) !== 'number') {
      return this.report('type-mismatch', expr.opSpan, `\`${expr.op}\` needs two numbers, not ${typeName(l)} and ${typeName(r)}.`);
    }
    const money = [l, r].filter((type) => type.kind === 'Money').length;
    if (expr.op === '*' && money === 2 && !this.isWholeCount(left, env) && !this.isWholeCount(right, env)) {
      return this.report('type-mismatch', expr.opSpan, 'Money needs a numeric weight. For a proportional share write `amount * (part / total)`.');
    }
    if (expr.op === '/') return given({ kind: l.kind === 'Money' && r.kind !== 'Money' ? 'Money' : 'Number' });
    return given({ kind: money ? 'Money' : 'Number' });
  }

  /** Checks two sides of a comparison, letting a bare word take its type from the other one. */
  pair(left: Expr, right: Expr, env: Env): [Type, Type] {
    if (this.isBare(left, env) && !this.isBare(right, env)) {
      const r = this.check(right, env);
      return [this.check(left, env, r), r];
    }
    const l = this.check(left, env);
    return [l, this.check(right, env, l)];
  }

  /**
   * Where `none` is a value like any other: a plain read is taken as it is, and no form rule skips it.
   * Returns the type without its `?`.
   */
  either(expr: Expr, env: Env, expected?: Type): Type {
    const plain = expr.kind === 'name' || expr.kind === 'member';
    return bare(this.check(expr, plain ? { ...env, lenient: undefined } : env, expected));
  }

  /**
   * Under `allow anyone` there may be no caller, and `none` must not pass for one of them. Call once the
   * expression has been checked.
   */
  checkCaller(expr: Expr, env: Env): void {
    const type = expr.type;
    if (type?.kind !== 'optional' || !type.caller) return;
    const path = this.path(expr, env) ?? type.caller;
    this.report('maybe-none', expr.span, `\`${path}\` can be \`none\` under \`allow anyone\`. Check it first: \`${path} != none and ...\`.`);
  }

  equality(expr: Expr & { kind: 'binary' }, env: Env): void {
    if (this.isNone(expr.left) || this.isNone(expr.right)) {
      for (const side of [expr.left, expr.right]) this.either(side, env);
      return;
    }
    if (this.roleWord(expr, env)) return;
    const open = (side: Expr) => this.isBare(side, env) || this.mayBeWord(side, env);
    const swapped = open(expr.left) && !open(expr.right);
    const [first, second] = swapped ? [expr.right, expr.left] : [expr.left, expr.right];
    const a = this.either(first, env);
    const b = this.either(second, env, a);
    for (const side of [expr.left, expr.right]) this.checkCaller(side, env);
    this.comparable(expr, env, expr.left, swapped ? b : a, expr.right, swapped ? a : b);
  }

  /**
   * `user.role == member` where `member` is also the name of an item or a list: a role is never either,
   * so the word is the role.
   */
  private rolesNamed(expr: Expr | undefined): string[] {
    if (expr?.kind !== 'binary') return [];
    const word = [expr.right, expr.left].find((side, index) => this.isRole([expr.left, expr.right][index]!) && side.kind === 'name');
    const roles = typeof this.signIn === 'object' ? this.signIn.roles : [];
    return [...(word?.kind === 'name' && roles.includes(word.name) ? [word.name] : []), ...this.rolesNamed(expr.left), ...this.rolesNamed(expr.right)];
  }

  private isRole = (side: Expr): boolean => side.kind === 'member' && side.member.name === 'role' && side.object.kind === 'name' && side.object.name === 'user';

  private roleWord(expr: Expr & { kind: 'binary' }, env: Env): boolean {
    const roles = typeof this.signIn === 'object' ? this.signIn.roles : [];
    for (const [role, word] of [[expr.left, expr.right], [expr.right, expr.left]] as const) {
      if (!this.isRole(role) || word.kind !== 'name' || !roles.includes(word.name)) continue;
      const bound = env.vars.get(word.name);
      // A `data` declared further down has no type yet.
      if (!bound || !(['record', 'list'].includes(bare(bound.type).kind) || (bound.kind === 'data' && bound.type.kind === 'error'))) continue;
      this.either(role, env);
      this.checkCaller(role, env);
      word.ref = 'choice';
      word.type = { kind: 'choice', options: [word.name] };
      return true;
    }
    return false;
  }

  comparable(expr: Expr & { kind: 'binary' }, env: Env, left: Expr, l: Type, right: Expr, r: Type): void {
    if (l.kind === 'error' || r.kind === 'error' || dates(l, r)) return;
    const group = category(l);
    // Items of a table are equal when their `id` is.
    if (l.kind === 'record' && r.kind === 'record' && l.name === r.name && (this.records.get(l.name) ?? (this.replyShapes.has(l.name) ? this.hidden.get(l.name) : undefined))?.get('id')) return;
    const caller = (type: Type) => type.kind === 'record' && (type.name === '(user)' || type.name === '(anyone)');
    if (caller(l) || caller(r)) {
      const [other, at] = caller(l) ? [r, right] : [l, left];
      const source = this.written(at.span);
      this.report('type-mismatch', expr.opSpan, `\`user\` is who is signed in, not a stored item. Compare ids: \`${source}${other.kind === 'record' ? '.id' : ''} ${expr.op} user.id\`.`);
      return;
    }
    if (l.kind === 'list' && right.kind === 'list' && !right.items.length) {
      this.report('type-mismatch', expr.opSpan, `A list is empty when \`count(${this.written(left.span)}) ${expr.op} 0\`.`);
      return;
    }
    if ((expr.op === '==' || expr.op === '!=') && l.kind === 'list' && r.kind === 'list') {
      const a = bare(l.of);
      const b = bare(r.of);
      if (['Text', 'Bool', 'Id', 'Number', 'Money', 'choice', 'Date'].includes(a.kind)
        && a.kind === b.kind && (assignable(a, b) || assignable(b, a))) return;
    }
    for (const [item, other, at] of [[l, r, left], [r, l, right]] as const) {
      if (item.kind !== 'record' || other.kind !== 'Id') continue;
      const source = this.written(at.span);
      this.report('type-mismatch', at.span, `\`${source}\` is a whole ${item.name} and the other side is an Id. Write \`${source}.id\`.`, { replace: `${source}.id`, safe: true });
      return;
    }
    if (group === category(r) && group !== 'other') {
      if (l.kind === 'choice' && r.kind === 'choice' && !l.options.some((option) => r.options.includes(option))) {
        this.report('type-mismatch', expr.opSpan, `These can never be equal: ${typeName(l)} and ${typeName(r)} share no choice.`);
      }
      return;
    }
    // `status == "open"` wants the bare word.
    for (const [side, other] of [[right, l], [left, r]] as const) {
      const text = side.kind === 'string' && side.parts.length === 1 ? side.parts[0] : undefined;
      if (other.kind === 'choice' && typeof text === 'string') {
        const word = other.options.find((option) => option.toLowerCase() === text.toLowerCase());
        this.report('type-mismatch', side.span, `Choices are bare words, without quotes.${word ? ` Write \`${word}\`.` : ''}`, {
          expected: other.options,
          suggestion: word,
          replace: word,
          safe: true,
        });
        return;
      }
    }
    this.mismatch(expr, env, l, r);
  }

  /** `status == shipped` where a `shipped` in scope hides the choice word. */
  shadows(expr: Expr, env: Env, wanted: Type): boolean {
    const choice = bare(wanted);
    if (expr.kind !== 'name' || expr.ref !== 'var' || choice.kind !== 'choice' || !choice.options.includes(expr.name)) return false;
    const what = KINDS[env.vars.get(expr.name)!.kind];
    this.report('shadowed-choice', expr.span, `\`${expr.name}\` here is the ${what} \`${expr.name}\`, which hides the choice \`${expr.name}\`. Rename the ${what}.`);
    return true;
  }

  mismatch(expr: Expr & { kind: 'binary' }, env: Env, l: Type, r: Type): void {
    if (this.shadows(expr.right, env, l) || this.shadows(expr.left, env, r)) return;
    this.report('type-mismatch', expr.opSpan, `Cannot compare ${typeName(l)} with ${typeName(r)}.`);
  }

  membershipTest(expr: Expr & { kind: 'binary' }, env: Env): void {
    const { left, right } = expr;
    // A list may explicitly contain `none`, which matches a missing value.
    const same = (l: Type, value: Expr, r: Type) => {
      if (category(l) !== category(r) && this.shadows(value, env, l)) return;
      if (l.kind !== 'none' && r.kind !== 'none') this.comparable(expr, env, left, l, value, r);
    };
    if (right.kind === 'list') {
      const first = right.items[0];
      const hint = this.isBare(left, env) && first && !this.isBare(first, env) ? bare(this.check(first, env)) : undefined;
      const type = this.either(left, env, hint);
      for (const item of right.items) same(type, item, this.either(item, env, type));
      for (const side of [left, ...right.items]) this.checkCaller(side, env);
      right.type = { kind: 'list', of: type };
      return;
    }
    const list = bare(this.check(right, env));
    const of = list.kind === 'list' ? list.of : ERROR;
    if (list.kind !== 'list' && list.kind !== 'error') {
      this.report('type-mismatch', right.span, `\`in\` looks inside a list, not a ${typeName(list)}. For text, use \`contains\`.`);
    }
    same(this.either(left, env, bare(of)), right, bare(of));
    this.checkCaller(left, env);
  }

  /** A fallback may extend a choice only with words declared together in one field. */
  private fallbackType(type: Type, alternative: Expr, env: Env): Type {
    const choice = bare(type);
    if (choice.kind !== 'choice') return type;
    const extra = (expr: Expr): string[] => {
      if (expr.kind === 'cond') return [...extra(expr.then), ...extra(expr.otherwise)];
      return expr.kind === 'name' && this.isBare(expr, env) && !choice.options.includes(expr.name) ? [expr.name] : [];
    };
    const words = extra(alternative);
    if (!words.length) return type;
    const options = [...new Set([...choice.options, ...words])];
    for (const record of this.program.types) for (const field of record.fields) {
      const declared = field.type;
      if (declared?.kind === 'choice' && options.every(word => declared.options.some(option => option.name === word))) {
        return { kind: 'choice', options };
      }
    }
    return type;
  }

  choose(expr: Expr & { kind: 'cond' }, env: Env, expected?: Type, showing = false): Type {
    this.condition(expr.condition, env);
    const [yes, no] = this.facts(expr.condition, env);
    const thenEnv = this.child(env, yes);
    const elseEnv = this.child(env, no);
    let a: Type;
    let b: Type;
    if (!expected) {
      const words = this.words(expr, env);
      if (words?.length) expected = { kind: 'choice', options: [...new Set(words)] };
    }
    if (!expected && this.isBare(expr.then, env)) {
      b = this.check(expr.otherwise, elseEnv);
      a = this.check(expr.then, thenEnv, b);
    } else {
      a = this.check(expr.then, thenEnv, expected);
      b = this.check(expr.otherwise, elseEnv, expected ?? this.fallbackType(a, expr.otherwise, env));
    }
    if (a.kind === 'error' || b.kind === 'error') return ERROR;
    this.whole([expr.then, expr.otherwise]);
    // In a display, an explicit test of the same missing value can spell out a ?? fallback.
    const guard = expr.condition;
    if (showing && guard.kind === 'binary' && (guard.op === '!=' || guard.op === '==')) {
      const tested = this.isNone(guard.right) ? guard.left : this.isNone(guard.left) ? guard.right : undefined;
      const value = guard.op === '!=' ? expr.then : expr.otherwise;
      const fallback = guard.op === '!=' ? expr.otherwise : expr.then;
      const path = tested && this.path(tested, env);
      if (path && tested?.type?.kind === 'optional' && this.path(value, env) === path &&
          fallback.kind === 'string' && ['Number', 'Date', 'DateTime'].includes(value.type!.kind)) return TEXT;
    }
    if (guard.kind === 'binary' && guard.extreme) {
      if (a.kind === 'none') return b;
      if (b.kind === 'none') return a;
    }
    if (a.kind === 'none') return optional(b);
    if (b.kind === 'none') return optional(a);
    let x = bare(a);
    let y = bare(b);
    if (sureness(x) !== sureness(y)) [x, y] = [unsure(x), unsure(y)];
    let result: Type;
    if (x.kind === 'choice' && y.kind === 'choice') result = { kind: 'choice', options: [...new Set([...x.options, ...y.options])] };
    else if (x.kind === 'list' && y.kind === 'list' && x.of.kind === 'choice' && y.of.kind === 'choice') {
      result = { kind: 'list', of: { kind: 'choice', options: [...new Set([...x.of.options, ...y.of.options])] } };
    }
    // An empty literal provides no item type. Keep the other branch's type in either order.
    else if (x.kind === 'list' && y.kind === 'list' && expr.then.kind === 'list' && !expr.then.items.length) result = y;
    else if (assignable(y, x)) result = y.kind === 'Money' ? y : x;
    else if (x.kind === 'record' && y.kind === 'record' && !x.name.startsWith('{') && this.fits(y, x)) result = x;
    else if (x.kind === 'record' && y.kind === 'record' && !y.name.startsWith('{') && this.fits(x, y)) result = y;
    else if (x.kind === 'list' && y.kind === 'list' && x.of.kind === 'record' && y.of.kind === 'record') {
      // A saved list may name the record that a live projection writes out field by field.
      const of = this.uniteRecords(x.of.name, y.of.name)
        ?? (!x.of.name.startsWith('{') && this.fits(y, x) ? x.of : undefined)
        ?? (!y.of.name.startsWith('{') && this.fits(x, y) ? y.of : undefined);
      if (!of) return this.report('type-mismatch', expr.otherwise.span, 'Give each list the same fields, using `none` for missing values, as in `[{id: none}]`.');
      result = { kind: 'list', of };
    } else if (this.unformatted(expr, x, y)) return ERROR;
    else return this.report('type-mismatch', expr.otherwise.span, `Both sides of \`if ... else\` must be the same kind of value: ${typeName(x)} or ${typeName(y)}.`);
    if (a.kind !== 'optional' && b.kind !== 'optional') return result;
    if (guard.kind === 'binary' && guard.extreme && (a.kind !== 'optional' || b.kind !== 'optional')) return result;
    const caller = (a.kind === 'optional' ? a.caller : undefined) ?? (b.kind === 'optional' ? b.caller : undefined);
    return caller ? { kind: 'optional', of: bare(result), caller } : optional(result);
  }

  /**
   * One branch is text made with `as` or quotes and the other is a bare number or date, most likely
   * because `as` was taken to cover the whole `if ... else`. Shows the line as it should be.
   */
  unformatted(expr: Expr & { kind: 'cond' }, x: Type, y: Type): boolean {
    const textFirst = category(x) === 'text';
    const [text, other, type] = textFirst ? [expr.then, expr.otherwise, y] : [expr.otherwise, expr.then, x];
    const textual = (e: Expr): boolean => e.kind === 'as' || e.kind === 'string' || (e.kind === 'cond' && (textual(e.then) || textual(e.otherwise)));
    if (category(textFirst ? x : y) !== 'text' || !textual(text) || !['number', 'Date', 'DateTime'].includes(category(type))) return false;

    const line = this.lines.get(expr.span.file)![expr.span.line - 1]!;
    const slice = (from: Span, to: Span) => line.slice(from.column - 1, to.column - 1 + to.length);
    const replaced = (at: Span, by: string) => `\`${(line.slice(0, at.column - 1) + by + line.slice(at.column - 1 + at.length)).trim()}\``;
    const given = text.kind === 'as' && APPLIES[text.format.name]?.includes(category(type)) ? this.written(text.format.span) : undefined;
    const format = given ?? FITTING[type.kind];
    const grouped = other.kind === 'cond' && !other.parens;
    const source = grouped ? `(${slice(other.span, other.span)})` : slice(other.span, other.span);
    const formatted = format ? `${source} as ${format}` : `"{${slice(other.span, other.span)}}"`;

    // Both branches the same kind of value, and only the last one formatted.
    if (given && text === expr.otherwise && text.kind === 'as' && category(text.operand.type!) === category(type)) {
      const all = `${slice(expr.span, text.operand.span)}`;
      this.report(
        'type-mismatch',
        other.span,
        `\`as ${format}\` formats only the value after \`else\`. Format both: ${replaced(expr.span, `${formatted} if ${slice(expr.condition.span, expr.condition.span)} else ${slice(text.span, text.span)}`)}, or group them: ${replaced(expr.span, `(${all}) as ${format}`)}.`,
      );
      return true;
    }
    this.report(
      'type-mismatch',
      other.span,
      `One side of \`if ... else\` is Text and the other is ${typeName(type)}: \`as\` formats only what is just before it. Write ${replaced(other.span, formatted)}.`,
    );
    return true;
  }

  /**
   * `a if c else b as T` casts only `b`, which would send the whole of `a`. So where one of several values
   * is cast, the others are cast too, or are that type already.
   */
  private whole(values: Expr[]): void {
    if (!this.casting) return;
    const cast = values.find((value): value is Expr & { kind: 'as' } => value.kind === 'as' && this.records.has(value.format.name));
    if (!cast) return;
    const name = cast.format.name;
    for (const value of values) {
      if (value.kind === 'as' || !value.type) continue;
      const list = bare(value.type);
      const item = list.kind === 'list' ? list.of : list;
      if (item.kind === 'record' && item.name !== name) this.report('type-mismatch', value.span, `\`as ${name}\` casts only the value right before it, not this one. Write it after each, or around them all: \`(a if c else b) as ${name}\`.`);
    }
  }

  /** Set while apis and flows are checked: what `value as Type` gives there. */
  casting: ((type: Type, value: Expr, to: Name) => Type) | undefined;

  format(expr: Expr & { kind: 'as' }, env: Env): Type {
    const { name, span } = expr.format;
    // In an api or a flow, `as Type` keeps the type's fields and no others, wherever it is written.
    const type = this.check(expr.operand, env);
    if (this.casting && this.records.has(name)) return this.casting(type, expr.operand, expr.format);
    if (this.records.has(name)) return this.report('unknown-format', span, `\`as ${name}\` goes on a \`return\` in an api, where it sends only those fields. Here the value is used as it is: take \`as ${name}\` out.`);
    const chosen = bare(type);
    // A stored date is a choice of how to write it; a choice is stored as its word.
    if (chosen.kind === 'choice' && name === 'iso') {
      expr.format = { name: 'word', span };
      return this.format(expr, env);
    }
    // Multi-word formats are stored without the space. Use their written form in diagnostics.
    const known = Object.hasOwn(APPLIES, name);
    if (chosen.kind === 'choice' && name !== 'word') {
      const source = this.written(expr.operand.span);
      return this.report(known ? 'type-mismatch' : 'unknown-format', span, `\`as ${this.written(span)}\` is not for a choice. \`{${source}}\` shows the word for people (\`onRoute\` is "On route"), and \`{${source} as word}\` the one stored.`);
    }
    if (name.startsWith('"')) return this.shownAs(expr, type, name.slice(1, -1), span);
    if (name === 'Number' && category(chosen) === 'text') {
      return this.report('unknown-format', span, `To read digits, write \`let n = integer(${this.written(expr.operand.span)})\` and check \`n != none\` before comparing it.`);
    }
    if (!known) {
      this.diagnostics.unknown('unknown-format', span, `\`${name}\` is not a format.`, name, FORMATS);
      return ERROR;
    }
    const inner = bare(type);
    if (inner.kind === 'error') return ERROR;
    if (!APPLIES[name]!.includes(category(inner))) {
      return this.report('type-mismatch', span, `\`as ${this.written(span)}\` cannot format a ${typeName(inner)}.`);
    }
    return type.kind === 'optional' ? optional(TEXT) : TEXT;
  }

  /** `as "m:ss"` and the rest: a value shown as it would be typed. */
  private shownAs(expr: Expr & { kind: 'as' }, type: Type, written: string, span: Span): Type {
    const clock = CLOCK_FORMATS.includes(written);
    if (!clock && !DAY_FORMATS.includes(written)) {
      return this.report('unknown-format', span, noFormat(written));
    }
    const inner = bare(type);
    if (inner.kind === 'error') return ERROR;
    const source = this.written(expr.operand.span);
    if (clock ? inner.kind !== 'Number' : inner.kind !== 'Date' && inner.kind !== 'DateTime') {
      const fix = clock
        ? `\`as "${written}"\` shows a \`Number\` of ${written === 'm:ss' ? 'seconds' : 'minutes'}.${inner.kind === 'DateTime' ? ` For the time of day of a \`DateTime\`, write \`${source} as time\`.` : ''}`
        : `\`as "${written}"\` shows a calendar value of type \`Date\` or \`DateTime\`. Write \`today as "${written}"\`.`;
      return this.report('type-mismatch', span, `${fix} \`${source}\` is ${typeName(inner)}.`);
    }
    return type.kind === 'optional' ? optional(TEXT) : TEXT;
  }

  /**
   * A list written out. Its items are of one kind; objects have the same fields, and what one of them leaves
   * optional or one choice among several, the list's item type does too.
   */
  list(expr: Expr & { kind: 'list' }, env: Env, expected?: Type): Type {
    // In a form's body, a hidden field is `none` in a list written out.
    if (this.hideable.size) {
      const hidden = this.child(env);
      // Preview expressions can wait for empty boxes. A hidden list member
      // is sent as null, so waiting cannot give it a value.
      if (env.lenient) hidden.lenient = new Set([...env.lenient].filter(name => !this.hideable.has(name)));
      for (const name of this.hideable) {
        const binding = hidden.vars.get(name);
        if (binding?.kind === 'field') hidden.vars.set(name, { ...binding, type: optional(bare(binding.type)) });
      }
      env = hidden;
    }
    const wanted = expected?.kind === 'list' ? bare(expected.of) : undefined;
    let of: Type | undefined;
    for (const item of expr.items) {
      const type = this.listed(item, env, wanted ?? (of && of.kind !== 'error' ? bare(of) : undefined));
      if (type.kind === 'error') of = ERROR;
      else if (!of) of = type;
      else if (of.kind !== 'error') {
        const both = this.unite(of, type);
        if (both) of = both;
        else this.report('type-mismatch', item.span, of.kind === 'record' && type.kind === 'record' ? `Every item of a list has the same fields, with the same kind of value: ${typeName(of)} or ${typeName(type)}.` : `This list holds ${typeName(of)}, not ${typeName(type)}.`);
      }
    }
    this.whole(expr.items);
    if (of && expr.items.some((item) => item.type && sureness(item.type) !== sureness(of!))) of = unsure(of);
    if (of?.kind === 'none') of = expected?.kind === 'list' && expected.of.kind === 'optional'
      ? expected.of : this.report('maybe-none', expr.span, 'Every item here is `none`.');
    return { kind: 'list', of: of ?? ERROR };
  }

  /**
   * `returned if x else open`, with no type to say what the words are: where one of them is a choice word, the
   * others are too, if nothing goes by their names. Nothing is returned where that is not what was written.
   */
  private chosen(item: Expr & { kind: 'cond' }, env: Env, field: string): Type | undefined {
    const leaves = (expr: Expr): Expr[] => (expr.kind === 'cond' ? [...leaves(expr.then), ...leaves(expr.otherwise)] : [expr]);
    const names = leaves(item).filter((leaf): leaf is Expr & { kind: 'name' } => leaf.kind === 'name' && !LITERALS.has(leaf.name) && !FOREIGN.has(leaf.name));
    const known = names.filter((leaf) => this.isBare(leaf, env) && this.choiceWords.has(leaf.name));
    if (!known.length) return undefined;
    const near = [...this.choiceWords, ...env.vars.keys()];
    for (const leaf of names) {
      if (known.includes(leaf)) continue;
      const bound = env.vars.get(leaf.name);
      // A name that holds a choice is one of the values.
      if (bound && ['choice', 'error'].includes(bare(bound.type).kind)) continue;
      const like = bound ? undefined : closest(leaf.name, near).suggestion;
      if (!bound && !like) continue;
      const words = [...new Set([...known.map((word) => word.name), bound ? 'other' : leaf.name])];
      const why = bound ? `\`${leaf.name}\` is a name here, not a choice word.` : `There is nothing called \`${leaf.name}\` here. Did you mean \`${like}\`?`;
      return this.report('unknown-name', leaf.span, `${why} For words of your own, declare the type, \`type Row\` with \`${field}: ${words.join(' | ')}\`, and write \`{...} as Row\` around the object.`);
    }
    const options = [...new Set(names.filter((leaf) => this.isBare(leaf, env)).map((leaf) => leaf.name))];
    return this.check(item, env, { kind: 'choice', options });
  }

  /** One value of a list written out, where a bare choice word is that choice and `none` may stand. */
  listed(item: Expr, env: Env, expected?: Type, field = 'state'): Type {
    if (expected?.kind !== 'choice' && item.kind === 'cond') {
      const chosen = this.chosen(item, env, field);
      if (chosen) return chosen;
    }
    // `late if x else active`: choice words on both sides make a choice.
    const words = expected?.kind !== 'choice' && item.kind === 'cond' ? this.words(item, env) : undefined;
    if (words?.length) return this.check(item, env, { kind: 'choice', options: [...new Set(words)] });
    if (this.isBare(item, env) && item.kind === 'name' && this.choiceWords.has(item.name) && expected?.kind !== 'choice') {
      item.ref = 'choice';
      return (item.type = { kind: 'choice', options: [item.name] });
    }
    const word = expected?.kind === 'choice' && this.isBare(item, env) && item.kind === 'name' && this.choiceWords.has(item.name);
    if (word) {
      item.ref = 'choice';
      return (item.type = { kind: 'choice', options: [item.name] });
    }
    return this.check(item, env, expected);
  }

  /** The choice words that are all a value can be, when it is written as nothing else. */
  private words(expr: Expr, env: Env): string[] | undefined {
    // A missing branch contributes no choice word. choose() handles its optionality.
    if (expr.kind === 'name' && expr.name === 'none') return [];
    if (expr.kind === 'name') return this.isBare(expr, env) && this.choiceWords.has(expr.name) ? [expr.name] : undefined;
    if (expr.kind !== 'cond') return undefined;
    const [a, b] = [this.words(expr.then, env), this.words(expr.otherwise, env)];
    return a && b && [...a, ...b];
  }

  /** The type that holds values of both, when there is one. */
  unite(a: Type, b: Type): Type | undefined {
    if (a.kind === 'error' || b.kind === 'error') return ERROR;
    if (a.kind === 'none') return optional(b);
    if (b.kind === 'none') return optional(a);
    // What holds of one of them only does not hold of both.
    if (sureness(a) !== sureness(b)) [a, b] = [unsure(a), unsure(b)];
    const maybe = a.kind === 'optional' || b.kind === 'optional';
    const [x, y] = [bare(a), bare(b)];
    let both: Type | undefined;
    if (x.kind === 'choice' && y.kind === 'choice') both = { kind: 'choice', options: [...new Set([...x.options, ...y.options])] };
    else if (x.kind === 'record' && y.kind === 'record' && x.name !== y.name) both = this.uniteRecords(x.name, y.name);
    else if (assignable(y, x)) both = y.kind === 'Money' ? y : x;
    // Objects written out stand beside those of a `type` with the same fields, and are of that type.
    else if (this.fits(y, x)) both = x;
    else if ((x.kind === 'list' || x.kind === 'record') && this.fits(x, y)) both = y;
    else if (x.kind === 'list' && y.kind === 'list' && x.of.kind === 'record' && y.of.kind === 'record') {
      // Two anonymous row lists can have complementary missing fields.
      const of = this.uniteRecords(x.of.name, y.of.name);
      if (of) both = { kind: 'list', of };
    }
    return both && (maybe ? optional(both) : both);
  }

  /** Two records made by writing values out, with the same fields, as one. */
  uniteRecords(a: string, b: string): Type | undefined {
    const [x, y] = [this.hidden.get(a), this.hidden.get(b)];
    if (!x || !y || x.size !== y.size || !a.startsWith('{') || !b.startsWith('{')) return undefined;
    const fields = new Map<string, Type>();
    for (const [name, type] of x) {
      const other = y.get(name);
      const both = other && this.unite(type, other);
      if (!both) return undefined;
      fields.set(name, both);
    }
    return this.shape(fields);
  }

  /** The record with these fields and no `type` line, named by them. */
  shape(fields: Map<string, Type>): Type {
    fields = new Map([...fields].map(([field, type]) => [field, unsure(type)]));
    const name = `{${[...fields].map(([field, type]) => `${field}: ${typeName(type)}`).join(', ')}}`;
    this.hidden.set(name, fields);
    return { kind: 'record', name };
  }

  object(expr: Expr & { kind: 'object' }, env: Env, expected?: Type): Type {
    const want = expected?.kind === 'record' ? this.fieldsOf(expected.name) : undefined;
    const fields = new Map<string, Type>();
    if (!this.expand(expr.entries, env)) return ERROR;
    for (const { name, value } of expr.entries) {
      if (fields.has(name.name) || name.name === '__proto__') this.duplicate(name, 'a field');
      const type = this.listed(value, env, want?.get(name.name) && bare(want.get(name.name)!), name.name);
      fields.set(name.name, type);
    }
    return this.shape(fields);
  }

  query(query: Query, env: Env, emptyIfMissing = false): { type: Type; inner: Env } {
    const source = emptyIfMissing ? bare(this.check(query.source, env)) : this.value(query.source, env);
    if (query.limit) this.limit(query.limit, env);
    if (source.kind !== 'list' && source.kind !== 'error') {
      this.report('type-mismatch', query.source.span, `\`${query.item.name} in ...\` needs a list, not a ${typeName(source)}.`);
    }
    const of = source.kind === 'list' ? source.of : ERROR;
    let inner = this.child(env);
    // The name of a row that `add` made may be an item's too: among the items, it is the item.
    if (inner.vars.has(query.item.name) && inner.vars.get(query.item.name)!.kind !== 'added') this.duplicate(query.item, 'a name');
    const whole = this.wholeValue(query.source, env);
    inner.vars.set(query.item.name, { type: of, kind: 'item', rows: this.rowsOf(query.source, env), whole });
    if (query.where) {
      this.condition(query.where, inner);
      inner = this.child(inner, this.facts(query.where, inner)[0]);
    }
    for (const { value } of query.sort) {
      if (value.kind === 'as') {
        this.report('type-mismatch', value.span, 'Sort by the value itself, without `as`: formatted text sorts alphabetically.');
        continue;
      }
      const type = this.check(value, inner);
      const key = bare(type);
      if (key.kind === 'list' && key.of.kind !== 'optional' && category(key.of) === 'number') continue;
      if (type.kind === 'none' || (key.kind !== 'error' && !['number', 'text', 'Date', 'DateTime', 'choice', 'Bool'].includes(category(key)))) {
        this.report('type-mismatch', value.span, `Cannot sort by a ${typeName(type)}. Write \`sort x.name\` for text or \`sort x.path\` for a list of numbers.`);
      }
    }
    let item = of;
    // What the `where` leaves out has none of what it asks to be there.
    if (query.where && of.kind === 'optional' && inner.facts.has(query.item.name)) {
      item = of.of;
      query.present = true;
    }
    if (query.where && item.kind === 'record') {
      const of = item;
      const asked = [...this.fieldsOf(of.name)].filter(([field, type]) => type.kind === 'optional' && inner.facts.has(`${query.item.name}.${field}`));
      if (asked.length) item = { ...of, sure: [...new Set([...(of.sure ?? []), ...asked.map(([field]) => field)])] };
    }
    // A stored or joined list draws once per output item, after filtering and sorting.
    const drawnList = env.draw?.kind === 'func' && env.draw.fn === 'join' ? env.draw.args[0] : env.draw;
    if (drawnList === query && (query.map?.kind === 'func' || query.map?.kind === 'else')) inner.draw = query.map;
    let mapped = query.map ? this.listed(query.map, inner) : item;
    // `b in all where ...: b` keeps what is known of `b`.
    if (query.map?.kind === 'name' && query.map.name === query.item.name && mapped.kind === 'record' && item.kind === 'record' && item.sure) mapped = item;
    // Keep facts on this result only. Other queries can share the same unnamed record type.
    if (query.map?.kind === 'object' && mapped.kind === 'record' && item.kind === 'record' && item.sure) {
      const sure: string[] = [];
      for (const { name, value } of query.map.entries) {
        if (value.kind === 'name' && value.name === query.item.name && value.ref === 'var') {
          for (const path of item.sure) sure.push(`${name.name}.${path}`);
        }
      }
      if (sure.length) mapped = { ...mapped, sure };
    }
    // Of two of one day or moment, sorted latest first, the one added last is first.
    const dated = query.sort.some((key) => key.desc && ['Date', 'DateTime'].includes(bare(key.value.type ?? ERROR).kind));
    if (dated && this.added(query.source, env)) query.newest = true;
    this.wholeResults.set(query, query.map ? this.wholeValue(query.map, inner) : whole);
    query.type = { kind: 'list', of: mapped };
    if (query.map?.kind === 'object' && mapped.kind === 'record') {
      this.built(query, mapped.name, bare(item));
      // A direct table query visits each row once. Only the item itself carries that guarantee.
      const table = query.source.kind === 'name' && env.vars.get(query.source.name)?.kind === 'table';
      if (table && item.kind === 'record' && this.records.get(item.name)?.get('id')?.kind === 'Id') {
        const copies = query.map.entries.filter(({ value }) => value.kind === 'name' && value.name === query.item.name && value.ref === 'var');
        if (copies.length === 1) query.keyBy = `${copies[0]!.name.name}.id`;
      }
    }
    return { type: query.type, inner };
  }

  private built(query: Query, shape: string, item: Type): void {
    const map = query.map as Expr & { kind: 'object' };
    const name = query.item.name;
    const own = item.kind === 'record' && (this.records.get(item.name) ?? this.hidden.get(item.name))?.has('id') === true;
    // What no two items share: the `id` of one that has it, or a day or number of a list that holds each once.
    const single = query.source.kind === 'func' && ['dates', 'range', 'unique'].includes(query.source.fn);
    const field = map.entries.find(({ value }) =>
      own ? value.kind === 'member' && value.member.name === 'id' && value.object.kind === 'name' && value.object.name === name : single && value.kind === 'name' && value.name === name,
    )?.name.name;
    const before = this.builds.get(shape);
    this.builds.set(shape, { span: before?.span ?? map.span, item: before?.item ?? name, own: before?.own ?? own, ...(!before || before.field === field ? (field ? { field } : {}) : {}) });
  }

  /** Follow the actual reply, never an unrelated list with the same field types. */
  private projection(expr: Expr, env: Env): Expr | undefined {
    if (expr.kind === 'name' && expr.ref === 'var') return env.vars.get(expr.name)?.projection;
    if (expr.kind !== 'member') return;
    const object = this.projection(expr.object, env);
    if (object?.kind === 'object') return object.entries.find((entry) => entry.name.name === expr.member.name)?.value;
    return;
  }

  /**
   * What the rows of a `list` are told apart by when it loads again. Its `id` wherever an item has one. Rows that
   * hold what is typed or open must not be told apart by their place, which would hand it to another row.
   */
  private rowsApart(view: View & { kind: 'list' }, item: Type, source: Expr | undefined): void {
    const type = bare(item);
    if (type.kind === 'error') return;
    const fields = type.kind === 'record' ? (this.records.get(type.name) ?? this.hidden.get(type.name)) : undefined;
    const id = fields?.get('id');
    if (id && !['list', 'record', 'error', 'Photo'].includes(bare(id).kind)) {
      view.source.keyBy = 'id';
      return;
    }
    const held = (views: View[], seen: Set<string>): string | undefined => {
      for (const child of views) {
        if (child.kind === 'form' || child.kind === 'date' || child.kind === 'pick' || (child.kind === 'select' && child.from)) return child.kind;
        const used = child.kind === 'use' && !seen.has(child.component.name) ? this.viewDecls.get(child.component.name) : undefined;
        const found = used ? held(used.views, new Set([...seen, used.name.name])) : held(child.children, seen);
        if (found) return found;
      }
      return undefined;
    };
    const what = held(view.children, new Set());
    if (!what) return;
    if (!fields) {
      view.source.keyBy = '';
      return;
    }
    const made = this.builds.get(type.kind === 'record' ? type.name : '');
    if (made?.field) {
      view.source.keyBy = made.field;
      return;
    }
    if (source?.kind === 'query' && source.keyBy) {
      view.source.keyBy = source.keyBy;
      return;
    }
    const why = `Each row of this list holds a \`${what}\`, which has to stay with its item when the list changes, and these items have no \`id\`.`;
    const at = view.source.source.span;
    if (made?.own) {
      const { file, line, column } = made.span;
      const add = `id: ${made.item}.id`;
      this.report('bad-list', at, `${why} Where they are built (${file} line ${line}) add \`${add}\`: \`{${add}, ...}\`.`, made.span.file === at.file ? { fix: [{ line, column: column + 1, length: 0, replacement: `${add}, ` }], safe: false } : {});
    } else {
      const named = type.kind === 'record' && !type.name.startsWith('{') ? `\`type ${type.name}\`` : 'their type, or to the objects that are built';
      this.report('bad-list', at, `${why} Add \`id: Id\` to ${named}, and give each item its own.`);
    }
  }

  /** The table that `expr` is a row of, or a list of rows of. */
  rowsOf(expr: Expr, env: Env): string | undefined {
    if (expr.kind === 'name') return env.vars.get(expr.name)?.rows;
    // A list built from items holds rows only when each is the item itself.
    if (expr.kind === 'query' && expr.map && !(expr.map.kind === 'name' && expr.map.name === expr.item.name)) return undefined;
    if (expr.kind === 'func' && expr.fn === 'random') return this.rowsOf(expr.args[0]!, env);
    if (expr.kind === 'query' || expr.kind === 'first') return this.rowsOf(expr.source, env);
    if (expr.kind === 'else') {
      const rows = this.rowsOf(expr.value, env);
      return rows && rows === this.rowsOf(expr.otherwise, env) ? rows : undefined;
    }
    if (expr.kind === 'cond') {
      const none = (side: Expr) => side.kind === 'name' && side.name === 'none' && side.ref !== 'var';
      if (none(expr.otherwise)) return this.rowsOf(expr.then, env);
      if (none(expr.then)) return this.rowsOf(expr.otherwise, env);
      const rows = this.rowsOf(expr.then, env);
      return rows === this.rowsOf(expr.otherwise, env) ? rows : undefined;
    }
    return undefined;
  }

  /** A list of values is shown joined; of anything else, one value of each is asked for. */
  private showList(expr: Expr, of: Type): void {
    if (of.kind === 'error') return;
    if (of.kind !== 'record' && of.kind !== 'list') return;
    const fields = of.kind === 'record' ? [...this.fieldsOf(of.name)] : [];
    const field = fields.find(([name]) => name === 'name') ?? fields.find(([, type]) => bare(type).kind === 'Text');
    const source = this.written(expr.span);
    const item = /(\w)\w*$/.exec(source)?.[1]?.toLowerCase() ?? 'x';
    const way = field ? `Write \`(${item} in ${source}: ${item}.${field[0]})\` in place of \`${source}\`, or show them in a \`list\`.` : 'Use `list` or `count(...)`.';
    this.report('type-mismatch', expr.span, `A list of items cannot be shown as a value. ${way}`);
  }

  /** A value put on screen: a single one or a list of such; `none` shows nothing. */
  show(expr: Expr, env: Env): Type {
    const type = this.check(expr, env, undefined, true);
    const inner = bare(type);
    if (inner.kind === 'list') this.showList(expr, bare(inner.of));
    if (inner.kind === 'record') {
      const fields = [...this.fieldsOf(inner.name).keys()];
      this.report('type-mismatch', expr.span, `A whole ${typeName(inner)} cannot be shown. Pick one of its fields.`, { expected: fields });
    }
    return type;
  }

  /** `assignable`, where values written out also fit a `type` with the same fields. */
  fits(from: Type, to: Type): boolean {
    if (assignable(from, to)) return true;
    if (to.kind === 'optional') return this.fits(bare(from), to.of);
    if (from.kind === 'list' && to.kind === 'list') return this.fits(from.of, to.of);
    if (from.kind !== 'record' || to.kind !== 'record' || !from.name.startsWith('{')) return false;
    const have = this.fieldsOf(from.name);
    const want = this.fieldsOf(to.name);
    return have.size === want.size && [...want].every(([name, type]) => have.has(name) && this.fits(have.get(name)!, type));
  }

  /** The first field in which values written out are not the `type` wanted. */
  differs(from: Type, to: Type): string {
    const [have, want] = [bare(from), bare(to)];
    if (have.kind === 'list' && want.kind === 'list') return this.differs(have.of, want.of);
    if (have.kind !== 'record' || want.kind !== 'record' || !have.name.startsWith('{')) return '';
    const fields = this.fieldsOf(have.name);
    const wanted = this.fieldsOf(want.name);
    for (const [name, type] of wanted) {
      const own = fields.get(name);
      if (!own) return ` Add \`${name}\`: every field of \`${want.name}\` is written.`;
      if (!this.fits(own, type)) return ` \`${name}\` is ${typeName(own)} where ${typeName(type)} is wanted.`;
    }
    const extra = [...fields.keys()].find((name) => !wanted.has(name));
    return extra ? ` \`${want.name}\` has no \`${extra}\`.` : '';
  }

  private assignState(expr: Expr, env: Env, target: Type, what: string): void {
    if (expr.kind === 'as' && !expr.format.list && target.kind === 'record' && expr.format.name === target.name) {
      this.assign(expr.operand, env, target, what, 'bad-assign', 'explicit');
      expr.type = target;
    } else this.assign(expr, env, target, what);
  }

  assign(expr: Expr, env: Env, target: Type, what: string, code = 'bad-assign', viewArgument: boolean | 'explicit' = false): void {
    let type = this.check(expr, env, target);
    if (type.kind === 'optional' && target.kind !== 'optional') type = this.present(expr, type, env);
    if (!this.fits(type, target)) {
      // A screen can pass a richer projection to a view, without passing its extra fields.
      if (viewArgument && type.kind === 'record' && target.kind === 'record') {
        const included = this.includedTypes.get(type.name)?.has(target.name);
        const have = this.fieldsOf(type.name);
        const want = this.fieldsOf(target.name);
        const project = included || viewArgument === 'explicit' || (type.name.startsWith('{') && have.size > want.size);
        if (project && [...want].every(([name, field]) => have.has(name) && this.fits(have.get(name)!, field))) {
          expr.only = { maybe: false, fields: [...want.keys()].map(name => [name, undefined]) };
          return;
        }
      }
      if (this.shadows(expr, env, target)) return;
      const choice = bare(target);
      const text = expr.kind === 'string' && expr.parts.length === 1 ? expr.parts[0] : undefined;
      if (choice.kind === 'choice' && typeof text === 'string') {
        const word = choice.options.find((option) => option.toLowerCase() === text.toLowerCase());
        this.report(code, expr.span, `Choices are bare words, without quotes.${word ? ` Write \`${word}\`.` : ''}`, {
          expected: choice.options,
          suggestion: word,
          replace: word,
          safe: true,
        });
        return;
      }
      // Two records say little side by side: name what differs.
      const differs = bare(type).kind === 'DateTime' && choice.kind === 'Date' && expr.kind !== 'string'
        ? ` To keep the day it falls on, write \`first(dates(${this.written(expr.span)}, ${this.written(expr.span)})) ?? today\`.`
        : this.differs(type, target);
      this.report(code, expr.span, `${what} holds ${typeName(target)}, not ${type.kind === 'none' ? '`none`' : typeName(type)}.${differs}`);
    }
  }

  // Views

  /** `form` is set for a view inside one. */
  checkView(view: View, outer: Env, form = false): void {
    if (view.kind === 'field') return; // The form checks its fields together.
    const holder = form && holdsFields(view);
    if (view.kind === 'broken') {
      const inner = this.child(outer);
      for (const name of view.names) inner.vars.set(name, { type: ERROR, kind: 'item' });
      for (const child of view.children) this.checkView(child, inner, form);
      return;
    }

    if (this.inView && HELD.includes(view.kind)) {
      this.report('bad-view', view.span, `A \`view\` holds no \`${view.kind}\`: it keeps what it changes on the screen. Put it on the screen, beside the \`use\`.`);
      return;
    }
    if (view.icon) this.icon(view.icon);
    this.drawable(view);

    let env = outer;
    if (view.when) {
      if (this.surface.screen && !form && !view.action && (view.kind === 'text' || view.kind === 'badge')) {
        view.when = this.displayCondition(view.when, outer);
      }
      // Around fields, `when` has been checked as part of theirs.
      if (!holder) this.condition(view.when, outer);
      const visible = this.facts(view.when, outer)[0];
      env = this.child(outer, visible);
      // Derive this once at the view boundary. A later set clears the fact.
      for (const name of visible) {
        const selection = outer.vars.get(name)?.selection;
        if (selection && outer.vars.get(selection.name) === selection.binding) env.facts.add(selection.name);
      }
    }
    for (const style of view.styles) this.style(style, view.kind, env);

    // Empty messages have no current item. Their condition narrows only the message.
    if ((view.kind === 'list' || view.kind === 'bars') && view.empty) {
      if (view.emptyWhen) this.condition(view.emptyWhen, env);
      this.show(view.empty, view.emptyWhen ? this.child(env, this.facts(view.emptyWhen, env)[0]) : env);
    }

    const links = this.surface.page && (view.kind === 'link' || view.kind === 'section');
    if (view.action && view.kind !== 'button' && view.kind !== 'list' && view.kind !== 'form' && !links && !(this.surface.screen && (view.kind === 'section' || view.kind === 'toggle' || view.kind === 'pick'))) {
      this.report('bad-action', view.span, `\`${view.kind}\` cannot take an action. Put a \`button "Open" -> ...\` inside it, or make each item of a list tappable: \`list x in items -> go Screen(x.id)\`.`);
    }

    switch (view.kind) {
      case 'text':
      case 'badge':
        this.show(view.value, env);
        if (this.surface.page && view.value.type?.kind === 'Text' && view.value.type.markdown) {
          const { span } = view;
          const word = this.lines.get(span.file)![span.line - 1]!.slice(span.column - 1, span.column + 3);
          this.report('bad-view', view.value.span, `This is Markdown: write \`markdown ${this.written(view.value.span)}\`.`, word === 'text' ? { fix: [{ line: span.line, column: span.column, length: 4, replacement: 'markdown' }], safe: true } : {});
        }
        break;
      case 'aside':
        this.show(view.title, env);
        break;
      case 'hero':
        this.show(view.title, env);
        if (view.line) this.show(view.line, env);
        if (this.surface.screen) this.inHero(view);
        break;
      case 'markdown':
      case 'contents': {
        const type = this.check(view.value, env);
        if (type.kind !== 'error' && bare(type).kind !== 'Text') this.report('type-mismatch', view.value.span, `\`${view.kind}\` shows a Text of Markdown, not a ${typeName(type)}.`);
        break;
      }
      case 'code':
        this.show(view.value, env);
        break;
      case 'quote':
        this.show(view.value, env);
        if (view.who) this.show(view.who, env);
        break;
      case 'link':
        this.show(view.label, env);
        if (!view.action) this.report('missing-action', view.span, 'A `link` says where it goes: `link "Label" -> go Page` or `-> open "https://..."`.');
        else this.actions(view.action, env);
        break;
      case 'stat':
        this.show(view.label, env);
        this.show(view.value, env);
        break;
      case 'image': {
        const type = this.check(view.value, env);
        if (type.kind !== 'error' && bare(type).kind !== 'Text' && bare(type).kind !== 'Url' && bare(type).kind !== 'Photo') {
          this.report('type-mismatch', view.value.span, `\`image\` shows the https address in a Text, not a ${typeName(type)}.`);
        }
        this.show(view.label, env);
        if (this.surface.screen) this.drawnByTheApp(view.value);
        break;
      }
      case 'bars': {
        const loaded = this.tolerate(view.source, env);
        view.source.unloaded = loaded.unloaded;
        const there = this.absent(view.source, loaded.env);
        view.source.absent = there.absent;
        const { inner } = this.query(view.source, there.env);
        this.show(view.label, inner);

        // An average, say, of nothing draws no bar.
        const value = this.check(view.value, inner);
        if (value.kind !== 'error' && category(value) !== 'number') {
          this.report('type-mismatch', view.value.span, `A bar is a number, not a ${typeName(value)}.`);
        }
        break;
      }
      case 'icon':
        this.icon(view.name);
        break;
      case 'button':
        this.show(view.label, env);
        if (view.icon && view.label.kind === 'string' && !view.label.parts.join('').trim()) {
          this.report('syntax', view.label.span, 'A button with an icon still needs a label, which says what it does: `button "Delete" icon trash -> ...`.');
        }
        if (view.never) {
          if (view.action) this.report('bad-action', view.disabled!.span, '`disabled` alone is for a button with no action. To press it sometimes, write `disabled if condition`.');
          break;
        }
        if (view.disabled) {
          this.condition(view.disabled, env);
          // The action runs only while the button can be pressed.
          if (view.action) this.actions(view.action, this.child(env, this.facts(view.disabled, env)[1]));
          else this.report('missing-action', view.span, 'A button needs an action: `button "Label" -> action`. One that does nothing is `button "Full" disabled`, with `when` for when to show it.');
          break;
        }
        if (!view.action) this.report('missing-action', view.span, 'A button needs an action: `button "Label" -> action`.');
        else this.actions(view.action, env);
        break;
      case 'search':
        this.input(view, env, ['Text']);
        break;
      case 'toggle':
        this.input(view, env, ['Bool']);
        if (view.action && this.surface.screen) {
          const write = view.action[0];
          if (form || view.action.length !== 1 || write?.kind !== 'request' || write.method === 'GET' || write.as) {
            this.report('bad-action', view.span, 'Use one write outside a form, such as `toggle visible "Visible" -> POST /prefs {show: visible}`. For more steps use a button.');
          } else this.actions(view.action, env);
        }
        break;
      case 'select':
        this.input(view, env, view.from ? ['Text'] : ['choice']);
        if (view.from) this.choicesFrom(view.from, env);
        break;
      case 'date': {
        this.input(view, env, ['Date']);
        for (const side of ['min', 'max'] as const) {
          const bound = view[side];
          if (bound) this.assign(bound, env, optional({ kind: 'Date' }), `\`${side}\` of \`date\``);
        }
        break;
      }
      case 'progress':
        for (const expr of [view.value, view.goal]) {
          const type = this.check(expr, env);
          if (type.kind !== 'error' && category(type) !== 'number') this.report('type-mismatch', expr.span, `\`progress\` takes two numbers, the value and the goal, not a ${typeName(type)}: \`progress raised, goal\`.`);
        }
        break;
      case 'tick':
        this.tick(view, env);
        break;
      case 'pick':
        this.input(view, env, ['Id']);
        this.items(view.from, env);
        if (view.action && this.surface.screen) {
          const clear = view.action[0];
          if (form || view.action.length !== 1 || clear?.kind !== 'set' || clear.value.kind !== 'name' ||
              clear.value.name !== 'none' || clear.target.name === view.state.name || env.vars.get(clear.target.name)?.kind !== 'state') {
            this.report('bad-action', view.span, 'Outside a form, clear another optional state with `pick slot "Time" from s in slots: s.name -> set result = none`. For other actions use a button.');
          } else this.actions(view.action, env);
        }
        break;
      case 'section':
        this.show(view.title, env);
        if (view.line) this.show(view.line, env);
        if (view.action && this.surface.page) this.actions(view.action, env);
        break;
      case 'use': {
        const decl = this.viewDecls.get(view.component.name);
        if (decl) {
          this.use(view, decl, env);
          break;
        }
        const near = [...this.viewDecls.keys()].find((name) => name.toLowerCase() === view.component.name.toLowerCase());
        if (near) this.report('unknown-name', view.component.span, `There is no \`${view.component.name}\`. Write \`${near}\`.`, { replace: near, safe: true });
        for (const prop of view.props) {
          if (view.props.find((other) => other.name.name === prop.name.name) !== prop) this.duplicate(prop.name, 'a prop');
          this.check(prop.value, env);
        }
        break;
      }
      case 'list': {
        const loaded = this.tolerate(view.source, env);
        view.source.unloaded = loaded.unloaded;
        const there = this.absent(view.source, loaded.env);
        view.source.absent = there.absent;
        const { inner } = this.query(view.source, there.env);
        if (this.surface.screen) {
          const item = inner.vars.get(view.source.item.name)!;
          const source = this.projection(view.source.source, env);
          if (source?.kind === 'query' && source.map) item.projection = source.map;
          this.rowsApart(view, item.type, source);
        }

        let tapped = inner;
        if (view.tap) {
          this.condition(view.tap, inner);
          tapped = this.child(inner, this.facts(view.tap, inner)[0]);
        }
        if (view.action) this.actions(view.action, tapped);
        if (view.action && this.surface.page) pageAction(this, view, () => false);
        if (!view.children.length) this.report('syntax', view.span, 'A `list` needs views indented under it to show each item.');
        for (const child of view.children) this.checkView(child, inner, form);
        return;
      }
      case 'form':
        this.form(view, env);
        if (this.surface.page) this.pageForm(view);
        return;
    }
    if (view.action && this.surface.page && ['button', 'link', 'section'].includes(view.kind)) {
      const replies = view.action.flatMap((step) => (step.kind === 'request' && step.as ? [step.as.name] : []));
      pageAction(this, view, (expr) => replies.some((name) => namesRead(expr).has(name)));
    }
    if (['row', 'column', 'card', 'grid', 'section', 'aside'].includes(view.kind) && !view.children.length && !(this.surface.page && view.kind === 'section' && view.line)) {
      this.report('empty-view', view.span, `\`${view.kind}\` needs views indented under it.`);
    }
    for (const child of view.children) this.checkView(child, env, form);
  }

  /** An app's `hero` opens a screen with little: what is not one of these goes under it. */
  private inHero(view: View): void {
    for (const child of view.children) {
      if (!['badge', 'image', 'stat', 'button', 'broken'].includes(child.kind)) this.report('bad-view', child.span, `A \`hero\` holds \`badge\`, \`image\`, \`stat\` and \`button\`, not \`${child.kind}\`. Put it under the \`hero\`.`);
    }
  }

  /** React Native draws no SVG, so an app cannot show one of the project's files that is. */
  private drawnByTheApp(value: Expr): void {
    if (value.kind !== 'string') return;
    const first = value.parts[0];
    const last = value.parts.at(-1);
    if (typeof first === 'string' && first.startsWith('/files/') && typeof last === 'string' && /\.svg$/i.test(last)) {
      this.report('bad-view', value.span, 'An app cannot draw an SVG picture. Save it as `.png`, `.jpg` or `.webp` in `files/`.');
    }
  }

  /** Whether this view can be drawn where it is, and what to write if not. */
  private drawable(view: View): void {
    const { page, screen } = this.surface;
    const refuse = (message: string) => this.report('bad-view', view.span, message);
    if (screen) {
      const instead = (PAGE_VIEWS as readonly string[]).includes(view.kind) ? NOT_ON_SCREEN[view.kind as keyof typeof NOT_ON_SCREEN] : undefined;
      if (instead) refuse(`\`${view.kind}\` is for a \`page\` of a site. ${instead}`);
      else if (view.kind === 'section' && (view.line || view.action)) refuse('A line under a `section` title, and `->`, are for a `page` of a site. On a screen write `text` and `button` in the section.');
      else if (view.clamp) refuse('`clamp` is for a `page` of a site.');
    }
    if (page) {
      const instead = NOT_ON_PAGE[view.kind];
      if (instead) refuse(instead);
      else if (view.kind === 'use' && !this.viewDecls.has(view.component.name) && !this.program.views.some(({ name }) => name.name === view.component.name)) {
        this.report('bad-view', view.component.span, `A page has no components of your own, which are drawn by the app. Write \`view ${view.component.name}(...)\` out of views, or use \`card\`, \`row\`, \`text\` and the like.`);
      }
    }
  }

  /** `select name "Label" from unique(...)`: the choices are what the list holds. */
  private choicesFrom(from: Expr, env: Env): void {
    const type = from.kind === 'query' ? this.query(from, env).type : this.value(from, env);
    if (type.kind === 'error') return;
    const of = type.kind === 'list' ? bare(type.of) : undefined;
    if (!of || !['Text', 'Url', 'choice', 'error'].includes(of.kind)) {
      const nested = of?.kind === 'list' ? ' A list of lists is made one with `flat`: `unique(flat(x in list: x.tags))`.' : '';
      this.report('type-mismatch', from.span, `\`from\` takes a list of the choices, such as \`unique(x in list sort x.name: x.name)\`, not ${typeName(type)}.${nested}`);
    }
    from.type = type;
  }

  /** A form of a page is drawn once and sent by the browser: fields only, none depending on another. */
  private pageForm(view: View & { kind: 'form' }): void {
    const unseen = view.fields.find((field) => field.unseen);
    if (unseen) this.report('bad-view', unseen.name.span, `A form of a page shows every field: give \`${unseen.name.name}\` a label, or work its value out in the api.`);
    const names = new Set(view.fields.map((field) => field.name.name));
    const depends = "On a page a form's fields cannot depend on each other. Use separate forms, or make this a screen of the app.";
    const others = (expr: Expr | undefined) => (expr ? [...namesRead(expr)].find((name) => names.has(name)) : undefined);
    const inside = (views: View[]) => {
      for (const child of views) {
        if (child.kind !== 'field') this.report('bad-view', child.span, `A \`form\` of a page holds only \`field\` lines. Put this before or after the form.`);
      }
    };
    inside(view.children);
    for (const field of view.fields) {
      if (field.rows) this.report('bad-view', field.name.span, 'A page has no `rows`: ask for one thing with `field` lines.');
      if (field.when) this.report('bad-view', field.when.span, `${depends} (A \`when\` may be on the whole \`form\`.)`);
      const read = [field.label, field.fallback, field.min?.value, field.max?.value].map(others).find((name) => name !== undefined);
      if (read) this.report('bad-view', field.name.span, `${depends} (\`${field.name.name}\` reads \`${read}\`; the api can \`require\` what must hold.)`);
    }
    const request = view.action?.find((step) => step.kind === 'request');
    // A page's address is made before anything is typed.
    const typed = request?.path.flatMap((part) => (typeof part === 'string' ? [] : [...namesRead(part)])).find((name) => names.has(name));
    if (request && typed) {
      const path = request.path.map((part) => (typeof part === 'string' ? part : '')).join('').replace(/\/{2,}/g, '/').replace(/(?<=.)\/$/, '');
      const field = view.fields.find((one) => one.name.name === typed)!;
      const kind = field.type ? typeName(bare(this.fieldType(field))) : 'Text';
      this.report('bad-view', view.span, `On a page the address is made before the form is filled in, so it cannot hold \`${typed}\`. Send it in the body: \`form ${this.written(view.label.span)} -> ${request.method} ${path}\`, and make the api \`api ${request.method} ${path}\` with \`input ${typed}: ${kind}\`.`);
    }
    for (const { name, value } of request?.body ?? []) {
      const read = others(value);
      if (read && value.kind !== 'name') this.report('bad-action', name.span, `A form of a page sends a field as it was typed. Send \`${read}\` alone and work the rest out in the api.`);
    }
    if (view.action) {
      const replies = view.action.flatMap((step) => (step.kind === 'request' && step.as ? [step.as.name] : []));
      pageAction(this, view, (expr) => [...namesRead(expr)].some((name) => replies.includes(name) || names.has(name)));
    }
  }

  style(style: Style, view: string, env: Env, otherwise = false): void {
    const { name, span } = style.word;
    // `quiet` and `small` are how an app's buttons are made to stand back; a page sets its own.
    const allowed = view === 'button' && this.surface.page ? ['danger'] : (STYLES_FOR[view] ?? []);
    if (name === 'numbered' && style.kind === 'cond') this.report('bad-style', span, '`numbered` is always or never: write it alone.');
    const known = Object.values(STYLES_FOR).some((words) => words.includes(name));
    // After `else`, `muted` reads as "no emphasis" wherever styles apply at all.
    const plain = otherwise && name === 'muted' && allowed.length > 0;
    if (known && !allowed.includes(name) && !plain) {
      this.report('bad-style', span, `\`${name}\` does not apply to \`${view}\`.`, { expected: allowed });
    }
    if (style.kind === 'cond') {
      this.condition(style.condition, env);
      this.style(style.otherwise, view, env, true);
    }
  }

  input(view: View & { kind: 'search' | 'select' | 'toggle' | 'date' | 'pick' }, env: Env, types: string[]): void {
    const { name, span } = view.state;
    const binding = env.vars.get(name);
    const states = [...this.current.states.keys()];
    if (!binding) {
      this.diagnostics.unknown('unknown-name', span, `There is no state \`${name}\`.`, name, states);
      return;
    }
    if (binding.kind !== 'state') {
      this.report('type-mismatch', span, `\`${view.kind}\` changes a \`state\`, and \`${name}\` is not one.`, { expected: states });
      return;
    }
    // These can also show, or go back to, `none`.
    const gatedSwitch = view.kind === 'toggle' && this.gated.has(name) && env.facts.has(name);
    const kind = gatedSwitch || view.kind === 'select' || view.kind === 'date' || view.kind === 'pick' ? bare(binding.type).kind : binding.type.kind;
    if (binding.type.kind !== 'error' && !types.includes(kind)) {
      const wanted = types[0] === 'choice' ? 'choice' : types[0];
      this.report('type-mismatch', span, `\`${view.kind}\` needs a ${wanted} state, but \`${name}\` is ${typeName(binding.type)}.`);
    }
    if (view.kind === 'date' && view.typed && (this.surface.page || bare(binding.type).kind === 'Date' || bare(binding.type).kind === 'DateTime')) this.typed(view.typed, name, binding.type, false, view.format, true);
    this.show(view.label, env);
  }

  private tick(view: View & { kind: 'tick' }, env: Env): void {
    const { name, span } = view.state;
    const binding = env.vars.get(name);
    this.show(view.label, env);
    if (binding?.kind === 'state' && binding.type.kind === 'list') {
      this.assign(view.value, env, binding.type.of, `An item of \`${name}\``);
      return;
    }
    if (binding?.type.kind === 'error') return;
    const lists = [...this.current.states].flatMap(([state, type]) => (type.kind === 'list' ? [state] : []));
    if (!binding && !lists.length) this.report('unknown-name', span, `There is no state \`${name}\`. Declare it under \`screen\`: \`state ${name}: [Id] = []\`.`);
    else this.report('type-mismatch', span, `\`tick\` changes a list state, such as \`state ${name}: [Id] = []\`.`, { expected: lists });
  }

  /**
   * The rules of the inputs a form's fields fill are rules of the fields too, so they need not be said
   * again. Where both say one, the stricter holds. A bound that depends on something stays on the server.
   */
  private inherit(view: View & { kind: 'form' }, types: Type[], parts: ReadonlyMap<Field, Type>): void {
    const fields = new Map(view.fields.map((field, index) => [field.name.name, { field, type: bare(types[index]!) }]));
    const explicit = view.fields.flatMap(field => [field, ...(field.rows ?? [])]).filter(field => field.exact);
    const preserved = new Set<Field>();
    const trimmed = new Set<Field>();
    const requests = view.action?.filter((step) => step.kind === 'request') ?? [];
    const buttons = (views: View[]): View[] => views.flatMap(child => [child, ...buttons(child.children)]);
    const other = buttons(view.children).flatMap(child => child.action?.filter(step => step.kind === 'request') ?? []);
    [...requests, ...other].forEach((step, index) => {
      // As `sentFields`: the first request without a body of its own sends the fields.
      const sent: [string, string][] = step.body
        ? step.body.flatMap(({ name, value }): [string, string][] => (value.kind === 'name' && fields.has(value.name) ? [[value.name, name.name]] : []))
        : index === 0
          ? [...fields.keys()].map((name) => [name, name])
          : [];
      const inputs = sent.length ? apiFor(this.server, step)?.inputs : undefined;
      for (const [own, filled] of sent) {
        const input = inputs?.get(filled);
        const { field, type } = fields.get(own)!;
        if (!input) continue;
        if (input.exact && type.kind === 'Text') {
          preserved.add(field);
          field.exact ??= { name: 'exact', span: field.name.span };
        } else if (type.kind === 'Text') trimmed.add(field);
        // An alternate button does not impose its validation rules on the main action.
        if (index >= requests.length) continue;
        if (!field.rows) {
          // What is not shown has no box to say anything under.
          if (!field.unseen) this.follow(field, type, input);
          continue;
        }
        // The count of rows follows the input's, and each field the field of the input's type.
        if (!field.from) this.follow(field, NUMBER, { ...input, required: false, whole: false, type: NUMBER });
        const list = bare(input.type);
        const item = list.kind === 'list' ? bare(list.of) : undefined;
        if (item?.kind !== 'record') continue;
        const rules = this.rulesOfType.get(item.name);
        for (const part of field.rows) {
          const wanted = this.fieldsOf(item.name).get(part.name.name);
          // What is not shown comes from the item, and has no box to say anything under.
          if (!wanted || part.unseen) continue;
          // This request can store a cell in a field with stricter limits than the input type.
          const stored = input.within?.get(`[].${part.name.name}`);
          this.follow(part, bare(parts.get(part)!), { type: wanted, required: wanted.kind !== 'optional', ...limitsOf(rules?.get(part.name.name)), ...stored });
        }
      }
    });
    for (const field of explicit) {
      if (preserved.has(field) && !trimmed.has(field)) continue;
      this.report('bad-field-rule', field.exact!.span, `Preserve spaces on the server too. Send this field directly to \`input ${field.name.name}: Text exact\` or take \`exact\` off the field.`);
    }
  }

  /** `required`, `min`, `max` and `whole` of what a field fills, where it has none of its own or a looser one. */
  private follow(field: Field, type: Type, input: InputTypes): void {
    if (type.kind === 'error') return;
    const rule = { name: 'required', span: field.name.span };
    if (input.required && type.kind !== 'Bool') field.required ??= rule;
    const textual = (kind: Type['kind']) => kind === 'Text' || kind === 'Email' || kind === 'Url';
    const wanted = bare(input.type).kind;
    const alike = type.kind === wanted || (textual(type.kind) && textual(wanted));
    const numbers = category(type) === 'number' && category(bare(input.type)) === 'number';
    if (!alike && !numbers) return;
    if (input.passwordMessages && type.kind === 'Password') {
      field.messages = { ...input.passwordMessages, ...field.messages };
    }
    if (field.passwordChars && field.passwordChars.value !== input.passwordChars) {
      this.report('bad-field-rule', field.passwordChars.rule.span, 'Remove `ascii` or `alnum` from the field to inherit the Password input rule.');
    }
    if (input.passwordChars !== undefined && type.kind === 'Password') {
      field.passwordChars ??= { rule: { ...rule, name: input.passwordChars === true ? 'ascii' : 'alnum' }, value: input.passwordChars };
    }
    if (field.noSpaces && !input.noSpaces) {
      this.report('bad-field-rule', field.noSpaces.span, 'Match the Password input. Add `noSpaces` to the input or remove `noSpaces` from the field.');
    }
    if (input.noSpaces && type.kind === 'Password') field.noSpaces ??= { ...rule, name: 'noSpaces' };
    if (field.passwordFirst && input.passwordHere) {
      this.report('bad-field-rule', field.passwordFirst.span, 'The Password input sets the order with `here`. Remove `first` from the field.');
    }
    if (field.passwordFirst && input.passwordLast) {
      this.report('bad-field-rule', field.passwordFirst.span, 'The Password input says `last`. Remove `first` from the field or `last` from the input.');
    }
    if (input.passwordLast && type.kind === 'Password') field.passwordLast ??= { ...rule, name: 'last' };
    if (field.passwordLast && input.passwordFirst) {
      this.report('bad-field-rule', field.passwordLast.span, 'The Password input says `first`. Remove `last` from the field or `first` from the input.');
    }
    if (input.passwordFirst && type.kind === 'Password') field.passwordFirst ??= { ...rule, name: 'first' };
    if (input.whole && numbers) field.whole ??= { ...rule, name: 'whole' };
    for (const side of ['min', 'max'] as const) {
      const bound = input[side];
      const limit = bound && constant(bound);
      if (!limit) continue;
      const mine = field[side] && constant(field[side].value);
      const looser = mine && mine.kind === limit.kind && (side === 'min' ? mine.value < limit.value : mine.value > limit.value);
      if (type.kind === 'Password' && looser
        && (field.messages?.[side] !== undefined || !Number.isInteger(mine.value) || mine.value < 8 || mine.value > 200)) {
        this.report('bad-field-rule', field[side]!.name.span, `Match the Password input. Write \`${side} ${limit.value}\` on the field and check its message.`);
      }
      if (!field[side] || looser) field[side] = { name: { ...rule, name: side }, value: structuredClone(bound) };
    }
  }

  /** `typed` asks for a plain box: for a day, or in one of the formats, for a day or a number of seconds or minutes. */
  private typed(word: Name, name: string, type: Type, unseen?: boolean, format?: string, onDate?: boolean): void {
    const kind = bare(type).kind;
    const report = (why: string) => this.report('bad-field-rule', word.span, why);
    if (this.surface.page) return void report(format ? `A page's form has no formats: take \`typed "${format}"\` out, and ask for a \`Date\` or a \`Number\` as it is.` : "A page's date box can be typed into already: take `typed` out.");
    if (kind === 'error') return;
    const clock = !!format && CLOCK_FORMATS.includes(format);
    if (format && !clock && !DAY_FORMATS.includes(format)) return void report(noFormat(format));
    const written = format ? `typed "${format}"` : 'typed';
    if (unseen) return void report(`\`${name}\` is not shown, so nothing is typed into it: give it a label, or take \`${written}\` out.`);
    if (onDate && clock) return void report(`\`date\` changes a day. \`${written}\` fills a \`Number\`, so it goes on a \`field\` of a form.`);
    if (kind === 'DateTime') return void report(`\`${written}\` takes ${clock ? 'a `Number`' : 'a day alone'}, and a \`DateTime\` keeps its picker: take \`${written}\` out.`);
    if (clock) {
      if (kind !== 'Number') report(`\`${written}\` fills a \`Number\` with ${format === 'm:ss' ? 'seconds' : 'minutes'}: write \`field ${name}: Number "..." ${written}\`. \`${name}\` is ${typeName(type)}.`);
    } else if (kind === 'Number' && !format) report(`\`typed\` alone is for a \`Date\`. On a \`Number\` say how it is typed: \`typed "m:ss"\`, \`typed "HH:mm"\` or \`typed "H:mm"\`.`);
    else if (kind !== 'Date') report(`\`${written}\` is a box to type a date in, so it goes on a \`Date\`, as in \`field due: Date "Due" ${written}\`. \`${name}\` is ${typeName(type)}: take \`${written}\` out.`);
  }

  form(view: View & { kind: 'form' }, env: Env): void {
    const types = view.fields.map((field) => (field.rows ? ERROR : this.fieldType(field)));
    const parts = new Map(view.fields.flatMap((field) => (field.rows ?? []).map((part): [Field, Type] => [part, this.fieldType(part)])));
    this.inherit(view, types, parts);
    view.fields.forEach((field, index) => {
      if (field.typed && bare(types[index]!).kind !== 'Photo') this.typed(field.typed, field.name.name, types[index]!, field.unseen, field.format);
      for (const part of field.rows ?? []) if (bare(parts.get(part)!).kind === 'Photo') this.report('bad-field-type', part.type!.span, 'There is no picture in `rows`: each picture has a form of its own.');
      for (const part of field.rows ?? []) if (bare(parts.get(part)!).kind === 'Password') this.report('bad-field-type', part.type!.span, 'There is no `Password` in `rows`: one form sends one.');
      for (const part of field.rows ?? []) if (part.typed) this.typed(part.typed, part.name.name, parts.get(part)!, part.unseen, part.format);
      for (const one of this.surface.page ? [field] : []) {
        if (one.messages) this.report('bad-field-rule', one.name.span, `A page's form says what the browser and the api say: take \`else "..."\` off \`${one.name.name}\`. For words of your own, write \`require cond else "..."\` under the api.`);
      }
    });
    view.fields.forEach((field, index) => {
      if (field.rows) types[index] = this.rowsType(field, parts);
    });
    const seen = new Set<string>();
    /** A number, money, date or choice box can always be emptied, whatever it starts with. */
    const emptiable = (type: Type) => ['Number', 'Money', 'Date', 'DateTime', 'choice'].includes(type.kind);
    /** As a choice, an item field that starts with one can be changed but not emptied. */
    const kept = (field: Field, type: Type) => (type.kind === 'choice' || !!field.from) && !!field.fallback;
    const typed = (field: Field, type: Type, present: boolean): Binding => {
      if (present) return { type: bare(type), kind: 'field' };
      // A choice that starts with a value can be changed but never emptied.
      const empty = (emptiable(type) || !!field.from) && !kept(field, type);
      return { type: empty ? { kind: 'optional', of: bare(type), soft: true } : type, kind: 'field' };
    };

    // A field can hide an outer name. Its box starts with its own guarantees.
    const bindField = (scope: Env, name: string, binding: Binding) => {
      if (scope.vars.has(name)) {
        for (const fact of scope.facts) {
          if (fact === name || fact === `text:${name}` || fact.startsWith(`${name}.`)) scope.facts.delete(fact);
        }
      }
      scope.vars.set(name, binding);
    };

    const suppliedIds = new Set<Field>();
    // Defaults see the fields above them, at their starting values.
    const earlier = this.child(env);
    const scope = this.child(env);
    view.fields.forEach((field, index) => {
      const type = types[index]!;
      this.current.fields.set(field, type);
      if (seen.has(field.name.name)) this.duplicate(field.name, 'a field');
      seen.add(field.name.name);
      // Rows are available to previews after defaults and field rules are checked.
      if (field.rows) return;
      let filled = field.fallback !== undefined;
      if (field.fallback) {
        // A box that can be empty may start from a value that may be missing: it starts empty then.
        // So can a box of text, which `required` then asks to be filled.
        const got = emptiable(type) || field.from || (!field.unseen && ['Text', 'Email', 'Url'].includes(type.kind)) ? this.check(field.fallback, earlier, type) : undefined;
        if (got?.kind === 'optional') {
          filled = false;
          this.assign(field.fallback, earlier, optional(type), `\`${field.name.name}\``);
        } else this.assign(field.fallback, earlier, type, `\`${field.name.name}\``);
        // An unseen id taken directly from a loaded reply cannot be cleared by the editor.
        const start = field.fallback;
        if (field.unseen && bare(type).kind === 'Id' && start.kind === 'member' && start.type?.kind === 'Id'
            && !start.lenient && start.object.kind === 'name' && earlier.vars.get(start.object.name)?.kind === 'data') {
          suppliedIds.add(field);
        }
      }
      bindField(earlier, field.name.name, typed(field, type, filled));
      const box = typed(field, type, false);
      if (this.surface.screen && !field.unseen && !field.when && !field.within.length && !field.required && type.kind === 'optional') {
        const kind = bare(type).kind;
        if (kind === 'Date' || kind === 'DateTime') box.clearBox = field.typed ? 'text' : 'picker';
        else if (['Number', 'Money', 'Text', 'Email', 'Url'].includes(kind)) box.clearBox = 'text';
      }
      bindField(scope, field.name.name, box);
    });
    this.show(view.label, env);

    /** For each `from`, what is in scope for one item. */
    const itemEnv = new Map<Field, Env>();
    for (const field of view.fields) {
      // A list that may be `none` is an empty one here.
      if (field.rows || field.from) this.startingLists(field, env);
      if (!field.from) continue;
      const other = [...namesRead(field.from)].find((name) => seen.has(name) && !env.vars.has(name));
      if (other) this.report('bad-pick', field.from.span, `The list of an item field cannot read another field, such as \`${other}\`.`);
      else itemEnv.set(field, this.items(field.from, env, field.rows ? field : undefined));
    }

    // Labels, conditions and limits see every field, filled in or not.
    const names = (wanted: (field: Field) => boolean) => new Set(view.fields.filter(wanted).map((field) => field.name.name));
    const conditions = { ...this.child(scope), lenient: names((field) => field.fallback !== undefined && !field.type?.optional) };
    const limits = { ...this.child(scope), lenient: names(() => true) };
    const checked = new Set<Expr>();
    view.fields.forEach((field, index) => {
      this.show(field.label, scope);
      // Its own `when` and those of the views around it.
      const facts: string[] = [];
      for (const when of field.when ? [...field.within, field.when] : field.within) {
        const here = { ...this.child(conditions, facts), lenient: conditions.lenient };
        if (!checked.has(when)) this.condition(when, here);
        checked.add(when);
        facts.push(...this.facts(when, here)[0]);
      }
      if (field.rows) this.rowRules(field, parts, itemEnv.get(field), env, seen);
      else if (!field.unseen) this.rules(field, bare(types[index]!), { ...this.child(limits, facts), lenient: limits.lenient });
    });
    this.hidesItself(view.children);

    // Previews read the same typed rows as buttons. Missing required cells hide the preview.
    const rows = view.fields.flatMap((field, index) => (field.rows ? [{ field, type: types[index]! }] : []));
    for (const { field, type } of rows) bindField(limits, field.name.name, { type, kind: 'field' });
    this.formRules = new Map(rows.map(({ field }) => [field.name.name, rulesOf(field)]));
    this.formRows = new Map(rows.map(({ field }) => [field.name.name, field]));
    // Buttons inside the form can send literal lists too. A conditional field
    // contributes none to such a list even if it has a default.
    this.hideable = names(field => !!field.when || field.within.length > 0);
    for (const child of view.children) this.checkView(child, limits, true);
    this.formRules = new Map();
    this.formRows = new Map();

    const registration = registrationFor(this.server, view);
    for (const field of view.fields.flatMap(field => [field, ...(field.rows ?? [])])) {
      if (field.clearOnFailure && (this.surface.page || !registration?.checkedRequest || field.name.name === registration.email ||
          !view.fields.includes(field) || field.unseen || field.from || field.fallback)) {
        this.report('bad-field-rule', field.clearOnFailure.span, 'Remove `clear` or use it on visible registration text without a default, as in `field invitation: Text? "Invitation" clear`. Keep the login name.');
      }
    }
    if (view.action) {
      const request = view.action.find((step) => step.kind === 'request');
      if (request?.method === 'GET' && !request.body) {
        // Reuse the ordinary query checks and escaping. Never put hidden fields,
        // Password fields, pictures or repeated rows into an implicit URL.
        const api = apiFor(this.server, request);
        const plain = api && !this.surface.page && request.path.every(part => typeof part === 'string' && !part.includes('?'))
          && view.fields.every((field, i) => !field.unseen && !field.when && !field.within.length && !field.rows
            && !['Password', 'Photo', 'record', 'list'].includes(bare(types[i]!).kind));
        if (!plain) this.report('bad-action', request.span, 'Use `form "Save" -> POST /save`. A search form needs a declared GET route with a fixed path and visible fields that each hold one value.');
        else {
          request.inAddress = new Set();
          view.fields.forEach(({ name }, i) => {
            request.path.push(`${i ? '&' : '?'}${name.name}=`, { kind: 'name', name: name.name, span: name.span });
            request.inAddress!.add(name.name);
          });
        }
      }
      // Once the form is sent, a required field (by rule or by type) that is always shown has a value.
      // A body leaves out what reads a hidden field, so there a conditional one has a value too.
      const action = this.child(env);
      const body = this.child(env);
      view.fields.forEach((field, index) => {
        const type = types[index]!;
        const needed = field.required !== undefined || type.kind !== 'optional';
        bindField(action, field.name.name, typed(field, type, needed && !field.when && !field.within.length));
        bindField(body, field.name.name, typed(field, type, needed));
      });
      this.sentFields(view, types, suppliedIds);
      this.formRules = new Map(view.fields.map((field) => [field.name.name, rulesOf(field)]));
      this.formRows = new Map(view.fields.filter((field) => field.rows).map((field) => [field.name.name, field]));
      // A success message before or after the destination does not move focus.
      const steps = view.action.filter(step => step.kind !== 'toast');
      const last = steps.at(-1);
      for (const field of view.fields) {
        if (field.passwordLast && (!registration?.checkedRequest || registration.password !== field.name.name)) {
          this.report('bad-field-rule', field.passwordLast.span, 'Password ordering needs a direct registration request. Remove `last` or put registration first on the form.');
        }
      }
      // Navigating first would blur the form and cancel sign-in, even for a public tab.
      let manualDestination: Step | undefined;
      if (this.publicScreens.has(this.screen) && last?.kind === 'go') {
        const request = registration?.checkedRequest;
        if (request && request === steps.at(-2)) {
          if (registration.manual) manualDestination = last;
          else last.afterRegistration = true;
        }
      }
      this.actions(view.action, action, body, manualDestination);
      this.formRules = new Map();
      this.formRows = new Map();
    }
    this.hideable = new Set();
  }

  /**
   * Rows start from what there is: a list they read that may be `none` is an empty one then, both the list
   * they are made from and those their start values look in.
   */
  private startingLists(field: Field, env: Env): void {
    const emptied = (source: Expr): Expr => {
      if (source.kind !== 'name' && source.kind !== 'member') return source;
      // Asked aside: what is wrong with it is said where it is checked.
      const { result: type, wrong } = this.diagnostics.aside(() => this.check(structuredClone(source), env));
      return !wrong && type.kind === 'optional' && type.of.kind === 'list' ? { kind: 'else', value: source, otherwise: { kind: 'list', items: [], span: source.span }, span: source.span } : source;
    };
    const walk = (expr: Expr): void => {
      if (expr.kind === 'query') expr.source = emptied(expr.source);
      else if (expr.kind === 'count' || expr.kind === 'first') expr.source = emptied(expr.source);
      children(expr).forEach(walk);
    };
    if (field.from) walk(field.from);
    for (const part of field.rows ?? []) for (const expr of [part.from, part.fallback]) if (expr) walk(expr);
  }

  /** The list of objects that the rows of a form are sent as. */
  private rowsType(field: Field, parts: ReadonlyMap<Field, Type>): Type {
    const fields = new Map<string, Type>();
    for (const part of field.rows!) {
      const type = parts.get(part)!;
      if (fields.has(part.name.name) || part.name.name === '__proto__') this.duplicate(part.name, 'a field');
      const inner = bare(type);
      const textual = inner.kind === 'Text' || inner.kind === 'Email' || inner.kind === 'Url';
      // As a field of its own: a box that may be left empty, unless a rule or its type says otherwise.
      fields.set(part.name.name, part.unseen ? type : part.required || (type.kind !== 'optional' && !textual) || inner.kind === 'Bool' ? inner : optional(inner));
    }
    return { kind: 'list', of: this.shape(fields) };
  }

  /** The count of rows, and the fields of one: all known before the app runs. */
  private rowRules(field: Field, parts: ReadonlyMap<Field, Type>, item: Env | undefined, outer: Env, fields: ReadonlySet<string>): void {
    // With `from` the parser has refused `min` and `max`.
    const [least, most] = [field.min, field.max].map((rule) => {
      if (!rule) return undefined;
      const found = constant(rule.value);
      if (found?.kind === 'number' && Number.isInteger(found.value) && found.value >= 0 && found.value <= 100) return found.value;
      this.report('bad-field-rule', rule.value.span, `\`${rule.name.name}\` of \`rows\` is a whole number up to 100.`);
      return undefined;
    });
    if (most !== undefined && (most < 1 || most < (least ?? 1))) this.report('bad-field-rule', field.max!.name.span, '`rows` can never have this few: `max` is at least 1, and at least `min`.');
    const alone: Env = { vars: new Map(), facts: new Set() };
    const limits = this.child(alone);
    for (const part of field.rows!) {
      if (!part.unseen && bare(parts.get(part)!).kind === 'Date') {
        limits.vars.set(part.name.name, { type: optional({ kind: 'Date' }), kind: 'field' });
      }
    }
    limits.lenient = new Set(limits.vars.keys());
    for (const part of field.rows!) {
      const type = bare(parts.get(part)!);
      this.current.fields.set(part, parts.get(part)!);
      this.show(part.label, alone);
      if (part.when) this.report('bad-field-rule', part.when.span, 'Every row has the same fields: there is no `when` in `rows`.');
      if (part.from) {
        // Use the fixed row's item only if read. A picker on a shared list
        // may already use that name for its own items.
        const usesItem = item && field.from && namesRead(part.from, undefined, undefined, true).has(field.from.item.name);
        const source = usesItem ? item : outer;
        if (usesItem) this.startingLists(part, source);
        // The fields stand as names here, so that reading one is said as such.
        const others = [...fields, ...field.rows!.map((one) => one.name.name)].filter((name) => !source.vars.has(name));
        const inside = this.child(source);
        for (const name of others) inside.vars.set(name, { type: ERROR, kind: 'field' });
        this.items(part.from, inside);
        const read = namesRead(part.from);
        const other = others.find((name) => read.has(name));
        if (other) this.report('bad-pick', part.from.span, `The list of an item field cannot read another field, such as \`${other}\`.`);
      }
      if (item && !part.unseen && !part.from && type.kind === 'Id') this.report('bad-field-rule', part.name.span, `An id is not something to type: leave out the label, as in \`field ${part.name.name}: Id = o.id\`, and it is sent without being shown.`);
      // In a row for an item, a value may start from the item's, and may be one the item does not have yet.
      if (part.fallback && item) {
        const got = part.unseen ? undefined : this.check(part.fallback, item, type);
        this.assign(part.fallback, item, got?.kind === 'optional' ? optional(type) : type, `\`${part.name.name}\``);
      } else if (part.fallback) this.assign(part.fallback, alone, type, `\`${part.name.name}\``);
      if (!part.when && !part.unseen) this.rules(part, type, limits);
      for (const rule of [part.min, part.max]) {
        if (!rule || constant(rule.value)) continue;
        const bound = rule.value;
        if (type.kind === 'Date' && bound.kind === 'name' && bound.name !== part.name.name && limits.vars.has(bound.name)) continue;
        this.report('bad-field-rule', bound.span, 'Use a constant in a row, or compare dates in that row with `field end: Date "End" min start`.');
      }
    }
  }

  /** Matches the emitter: the first request without a body of its own sends the shown fields. */
  sentFields(view: View & { kind: 'form' }, types: Type[], suppliedIds: Set<Field>): void {
    let sent: Sent[] | undefined = view.fields.map((field, index) => {
      const declared = types[index]!;
      const value = bare(declared);
      const textual = value.kind === 'Text' || value.kind === 'Email' || value.kind === 'Url';
      // Sent empty, a Text reaches the server as if it were not there at all.
      const fixedText = field.unseen && declared.kind === 'Text' && field.fallback?.kind === 'string'
        && field.fallback.parts.length === 1 && typeof field.fallback.parts[0] === 'string' && field.fallback.parts[0].trim() !== ''
        ? field.fallback.parts[0] : undefined;
      const none = !field.required && fixedText === undefined && !suppliedIds.has(field) && (declared.kind === 'optional' || textual);
      return { name: field.name.name, type: value, span: field.name.span, none, fixedText, absent: this.hideable.has(field.name.name), field: true, rules: rulesOf(field), rows: !!field.rows, ...(field.rows ? { form: field } : {}), ...(field.rows && field.from ? { each: field.from.item.name, eachIds: this.idsOf(field.from) } : {}) };
    });
    for (const step of view.action!) {
      if (step.kind !== 'request') continue;
      if (sent && !step.body && step.method !== 'GET') this.formCalls.set(step, sent);
      sent = undefined;
    }
  }

  /** A `when` that reads a field it hides could never be undone by typing in that field. */
  hidesItself(views: View[]): void {
    for (const view of views) {
      if (view.kind !== 'field' && view.when) {
        const read = namesRead(view.when);
        const inside = fieldsIn(view).find((field) => read.has(field.name.name));
        if (inside) {
          this.report('bad-when', view.when.span, `This \`${view.kind}\` is hidden by \`${inside.name.name}\`, which is inside it. Put that field outside the \`${view.kind}\`.`);
        }
      }
      this.hidesItself(view.children);
    }
  }

  fieldType(field: Field): Type {
    const type = this.resolve(field.type, true);
    if (type.kind === 'Password' && (field.from || field.fallback || field.unseen)) {
      this.report('bad-field-type', field.type!.span, 'A `Password` field is a box to type in: it has a label, and no `from` and no `=`.');
      return ERROR;
    }
    if (['list', 'record'].includes(bare(type).kind)) {
      this.report('bad-field-type', field.type!.span, `A form has no input for ${typeName(bare(type))}.`, {
        expected: ['Text', 'Email', 'Url', 'Number', 'Money', 'Bool', 'Date', 'DateTime', 'a | b'],
      });
      return ERROR;
    }
    if (field.from && !['Id', 'error'].includes(bare(type).kind)) {
      this.report('bad-field-type', field.type!.span, `A field with \`from\` picks an item and holds its id: its type is \`Id\` or \`Id?\`, not ${typeName(type)}.`);
      return ERROR;
    }
    return type;
  }

  rules(field: Field, type: Type, env: Env): void {
    if (type.kind === 'error') return;
    const kind = type.kind;
    const reject = (rule: Name, reason: string) => this.report('bad-field-rule', rule.span, `\`${rule.name}\` ${reason}`);
    if (kind === 'Photo') return this.photoRules(field, env);
    if (kind === 'Password') {
      // A page writes what was typed back into its HTML.
      if (this.surface.page) return void this.report('bad-field-rule', field.name.span, "A website's form cannot send a password: put this form on a screen of the app.");
      const minimum = field.min?.value;
      const size = minimum?.kind === 'number' ? Number(minimum.value) : 0;
      const valid = Number.isInteger(size) && size >= 8 && size <= 200;
      const maximum = field.max?.value;
      const cap = maximum?.kind === 'number' ? Number(maximum.value) : 0;
      const validCap = Number.isInteger(cap) && cap >= (valid ? size : 8) && cap <= 200;
      for (const rule of [valid ? undefined : field.min?.name, validCap ? undefined : field.max?.name, field.whole, field.lines?.name, field.typed]) {
        if (rule) reject(rule, 'is invalid here. Write `field password: Password "Password" min 10 max 64` with whole limits in order from 8 to 200.');
      }
      return;
    }
    if (field.required && kind === 'Bool') reject(field.required, 'does not apply to a Bool: a switch is always yes or no.');
    if (field.whole && category(type) !== 'number') this.report('bad-field-rule', field.whole.span, noWhole(type), this.without(field.whole.span));
    if (field.lines && kind !== 'Text') reject(field.lines.name, `only applies to Text, not ${typeName(type)}.`);
    for (const rule of [field.min, field.max]) {
      if (!rule) continue;
      if (kind === 'Bool' || kind === 'choice' || kind === 'Id') {
        reject(rule.name, `does not apply to ${typeName(type)}.`);
        continue;
      }
      const dated = kind === 'Date' || kind === 'DateTime';
      const wanted: Type = dated ? { kind } : NUMBER;
      const actual = this.value(rule.value, env, wanted);
      // A date and time may be bounded by a day, such as `min today`.
      if (!assignable(actual, wanted) && !(kind === 'DateTime' && actual.kind === 'Date')) {
        const what = kind === 'Text' || kind === 'Email' || kind === 'Url' ? 'a length' : dated ? `a ${kind}` : 'a number';
        this.report('bad-field-rule', rule.value.span, `\`${rule.name.name}\` on ${typeName(type)} needs ${what}, not ${typeName(actual)}.`);
      }
    }
  }

  /** A picture's `max` is in MB, judged on the file that was chosen. */
  private photoRules(field: Field, env: Env): void {
    const reject = (span: Span, why: string) => void this.report('bad-field-rule', span, why);
    if (this.surface.page) return reject(field.name.span, `A website's form cannot send a picture: put this form on a screen of the app, where people are signed in.`);
    for (const rule of [field.min?.name, field.whole, field.lines?.name, field.typed]) {
      if (rule) reject(rule.span, `\`${rule.name}\` does not apply to a \`Photo\`.`);
    }
    if (field.max) {
      const found = constant(field.max.value);
      if (found?.kind !== 'number' || !(found.value > 0)) reject(field.max.value.span, '`max` of a `Photo` is a number of MB, such as `max 5`.');
      else this.value(field.max.value, env, NUMBER);
    }
  }

  // Actions

  checkPath(path: (string | Expr)[], env: Env): void {
    let query = false;
    for (const [index, part] of path.entries()) {
      if (typeof part === 'string') {
        query ||= part.includes('?');
        continue;
      }
      // A whole query value, `?name={value}`, may be `none`: the `name=` is then left out.
      const before = path[index - 1];
      const after = path[index + 1] ?? '';
      const whole = query && typeof before === 'string' && before.endsWith('=') && typeof after === 'string' && (after === '' || after.startsWith('&'));
      const type = whole ? this.check(part, env) : this.value(part, env);
      if (part.kind === 'name' && env.vars.get(part.name)?.kind === 'state' && this.emptyStates.has(part.name) && !env.facts.has(`text:${part.name}`)) this.blank.add(part);
      if (type.kind === 'list' && whole && /[?&][A-Za-z][A-Za-z0-9_]*=$/.test(before) &&
          !['list', 'record', 'optional', 'none'].includes(type.of.kind)) continue;
      if (bare(type).kind === 'list' || bare(type).kind === 'record') {
        this.report('type-mismatch', part.span, `A path takes a single value, not a ${typeName(type)}.`);
      }
    }
  }

  /** A bare word in a request body is a choice word, sent as that text. */
  word(expr: Expr & { kind: 'name' }, names: string[]): void {
    if (this.choiceWords.has(expr.name)) {
      expr.ref = 'choice';
      expr.type = { kind: 'choice', options: [expr.name] };
      return;
    }
    const words = [...this.choiceWords];
    const choice = closest(expr.name, words);
    const sameCase = choice.sameCase;
    const suggestion = choice.suggestion ?? closest(expr.name, names).suggestion;
    const hint = suggestion ? ` Did you mean \`${suggestion}\`?` : expr.label ? ` Text is written in quotes: \`"${expr.name}"\`.` : ' A bare word must be a value of a choice type, or a name in scope.';
    this.report('unknown-name', expr.span, `There is nothing called \`${expr.name}\` here.${hint}`, {
      suggestion,
      // One capital word where a label stands, near to no name, is the text it says.
      replace: sameCase ? suggestion : !suggestion && expr.label && /^[A-Z][a-z]+$/.test(expr.name) ? `"${expr.name}"` : undefined,
      safe: true,
    });
  }

  /** A value of a request body, where a bare word, also behind a condition, is a choice word. */
  private bodyValue(value: Expr, env: Env): Type {
    // A field sent as it is to an input: that the input is a `Password` too is checked with the call.
    if (value.kind === 'name' && env.vars.get(value.name)?.type.kind === 'Password') this.sanctioned.add(value);
    if (this.isBare(value, env) && value.kind === 'name') {
      this.word(value, [...env.vars.keys()]);
      return value.type ?? ERROR;
    }
    const bareWord = (expr: Expr): boolean => (expr.kind === 'cond' ? bareWord(expr.then) || bareWord(expr.otherwise) : this.isBare(expr, env));
    if (value.kind !== 'cond' || !bareWord(value)) return this.check(value, env);
    this.condition(value.condition, env);
    const [yes, no] = this.facts(value.condition, env);
    const sides = [this.bodyValue(value.then, this.child(env, yes)), this.bodyValue(value.otherwise, this.child(env, no))];
    const given = sides.filter((side) => side.kind !== 'none').map(bare);
    const one = given.length === 2 ? this.unite(given[0]!, given[1]!) : given[0];
    const words = given.every((side) => side.kind === 'choice') ? { kind: 'choice' as const, options: [...new Set(given.flatMap((side) => (side as Type & { kind: 'choice' }).options))] } : undefined;
    const both = words && given.length ? words : one;
    if (!both) {
      return (value.type = this.report('type-mismatch', value.otherwise.span, `Both sides of the condition are the same kind of value: ${given.map(typeName).join(' or ')}.`));
    }
    value.type = sides.some((side) => side.kind === 'none' || side.kind === 'optional') ? optional(both) : both;
    return value.type;
  }

  actions(steps: Step[], outer: Env, body?: Env, manualDestination?: Step): void {
    // `then toast reply.message` can name the sole request's result. Never take
    // a name already used by a field, variable, choice or local query item.
    const [request, second] = steps.filter((step) => step.kind === 'request');
    if (this.surface.screen && !this.surface.page && request && !second && !request.as &&
        !outer.vars.has('reply') && !body?.vars.has('reply') && !this.choiceWords.has('reply')) {
      const later = steps.slice(steps.indexOf(request) + 1).flatMap(stepExprs);
      if (later.some((expr) => namesRead(expr, undefined, undefined, true).has('reply')) && apiFor(this.server, request)?.reply) {
        request.as = { name: 'reply', span: request.span };
      }
    }

    // A lone clear edits a visible box. A state of the same name still takes precedence.
    const only = steps.length === 1 && !body ? steps[0] : undefined;
    if (only?.kind === 'set' && only.value.kind === 'name' && only.value.name === 'none' && !this.current.states.has(only.target.name)) {
      const box = outer.vars.get(only.target.name)?.clearBox;
      if (box && this.check(only.value, outer).kind === 'none') {
        only.clearBox = box;
        return;
      }
    }

    // `set` changes what is known for the steps after it.
    const env = this.child(outer);
    for (const step of steps) {
      if (step.kind === 'signOut' && step !== steps.at(-1)) {
        this.report('bad-action', step.span, '`signOut` must come last so the next visitor cannot see private details. Write `button "Leave" -> confirm "Sign out?" then signOut`.');
      }
      this.step(step, env, body ? { ...body, facts: env.facts } : env, step === manualDestination);
      // After a step that waits or changes something, the lists may be other ones.
      if (step.kind !== 'go' && step.kind !== 'back' && step.kind !== 'toast') forget(env, 'wla');
    }
  }

  /** `as name`: the reply, for the steps after. */
  private replyName(step: Step & { kind: 'request' }, name: Name, env: Env, bodyEnv: Env): void {
    const api = apiFor(this.server, step);
    // A request that no api answers is reported as that.
    if (api && !api.reply && !api.decl.broken) {
      this.report('api-mismatch', name.span, `\`api ${api.decl.method} ${api.decl.path}\` returns nothing to call \`${name.name}\`: take \`as ${name.name}\` away, or add \`return\` to the api.`);
    }
    if (!this.program.apis.length && !this.program.brokenApi) {
      this.report('api-mismatch', name.span, `\`as\` names what an api replies, and this project has no \`api\`: write \`api ${step.method} ...\` with a \`return\`, or take \`as ${name.name}\` away.`);
    }
    if (env.vars.has(name.name) || bodyEnv.vars.has(name.name)) this.duplicate(name, 'a name');
    step.reply = api?.reply ?? ERROR;
    for (const scope of [env, bodyEnv]) scope.vars.set(name.name, { type: step.reply, kind: 'let' });
  }

  step(step: Step, env: Env, bodyEnv: Env, manualDestination = false): void {
    switch (step.kind) {
      case 'request': {
        this.checkPath(step.path, env);
        if (step.body && step.method === 'GET') this.report('bad-action', step.span, '`GET` cannot send a body.');
        const seen = new Set<string>();
        const body: Sent[] = [];
        if (step.body) this.expand(step.body, env);
        for (const { name, value } of step.body ?? []) {
          if (seen.has(name.name)) this.duplicate(name, 'a body field');
          seen.add(name.name);
          this.bodyValue(value, bodyEnv);
          const type = value.type ?? ERROR;
          const absent = needsShown(value, this.hideable).some((read) => this.hideable.has(read));
          const rules = value.kind === 'name' && value.ref === 'var' ? this.formRules.get(value.name) : undefined;
          const literal = value.kind === 'string' && value.parts.every((part) => typeof part === 'string');
          const emptied = value.kind === 'else' && value.value.kind === 'name' && this.formRules.has(value.value.name) && value.otherwise.kind === 'string' && !value.otherwise.parts.join('') ? value.value.name : undefined;
          const form = value.kind === 'name' && value.ref === 'var' ? this.formRows.get(value.name) : undefined;
          body.push({ ...(emptied ? { emptied } : {}), name: name.name, value, type: bare(type), span: name.span, none: type.kind === 'optional' || type.kind === 'none', absent, literal, blank: literal && value.kind === 'string' && !value.parts.join('').trim(), rules, field: rules !== undefined, rows: !!form, ...(step.body!.some((part) => part.spreadOf && part.value === value) ? { spread: true } : {}), ...(form ? { form } : {}),
            ...(form?.from ? { each: form.from.item.name, eachIds: this.idsOf(form.from) } : {}) });
        }
        this.calls.push({ method: step.method, step, path: step.path, span: step.span, body: step.body ? body : this.formCalls.get(step), from: this.screen, page: this.surface.page });
        if (step.as) this.replyName(step, step.as, env, bodyEnv);
        break;
      }
      case 'go': {
        const { page, screen } = this.surface;
        const all: ReadonlyMap<string, ScreenTypes> = page ? this.pages : this.screens;
        const target = all.get(step.screen.name);
        if (page && screen && target && !this.screens.has(step.screen.name)) {
          this.report('unknown-screen', step.screen.span, `This view is on pages and on screens, and there is no screen \`${step.screen.name}\`. Put \`-> go\` on a list where the view is used.`);
        }
        if (!target) {
          const what = page ? 'page' : 'screen';
          const other = (page ? this.screens : this.pages).has(step.screen.name);
          if (other) this.report('unknown-screen', step.screen.span, page ? `\`${step.screen.name}\` is a screen of the app; a page goes to pages.` : `\`${step.screen.name}\` is a page of the site; a screen goes to screens.`);
          else this.diagnostics.unknown('unknown-screen', step.screen.span, `There is no ${what} \`${step.screen.name}\`.`, step.screen.name, [...all.keys()]);
          for (const arg of step.args) if (!this.isBare(arg, env)) this.check(arg, env);
          break;
        }
        if (!page && !step.afterRegistration && this.publicScreens.has(this.screen) && !this.publicScreens.has(step.screen.name)) {
          if (manualDestination) {
            const mode = typeof this.signIn === 'object' && this.signIn.exactUsername;
            const spelling = mode === true || mode === 'distinct' ? ' Case-sensitive login needs the original spelling, including spaces.' : '';
            this.report('no-role', step.screen.span, `Registration cannot guarantee automatic sign-in with the submitted name.${spelling} Write \`then signIn\` instead of the private destination.`);
          } else this.report('no-role', step.screen.span, `\`${this.screen}\` is public, so it can only go to other public screens: write \`button "Sign in" -> signIn\` to return to sign-in.`);
        }
        const params = [...target.params];
        // A screen's optional parameters at the end may be left out. A page's are part of its address.
        let needed = params.length;
        while (!page && needed > 0 && params[needed - 1]![1].kind === 'optional') needed--;
        if (step.args.length < needed || step.args.length > params.length) {
          const signature = params.map(([name, type]) => `${name}: ${typeName(type)}`).join(', ');
          this.report(
            'wrong-arg-count',
            step.screen.span,
            `\`${step.screen.name}\` takes ${params.length} argument${params.length === 1 ? '' : 's'}${signature ? ` (${signature})` : ''}, but got ${step.args.length}.`,
          );
        }
        step.args.forEach((arg, index) => {
          const param = params[index];
          if (param) this.assign(arg, env, param[1], `The parameter \`${param[0]}\``, 'wrong-arg-type');
          else if (!this.isBare(arg, env)) this.check(arg, env);
        });
        break;
      }
      case 'set': {
        const { name, span } = step.target;
        const binding = env.vars.get(name);
        // Only state is writable. The field still shadows it in expressions, so
        // assigning to state must never establish a fact about the field.
        const state = binding?.kind === 'field' && this.current.states.get(name);
        if (state) {
          this.assignState(step.value, env, this.gated.has(name) ? bare(state) : state, `\`${name}\``);
          break;
        }
        if (binding?.kind !== 'state') {
          const states = [...this.current.states.keys()];
          if (binding) this.report('bad-assign', span, `\`set\` changes a \`state\`, and \`${name}\` is not one.`, { expected: states });
          else this.diagnostics.unknown('unknown-name', span, `There is no state \`${name}\`.`, name, states);
          if (!this.isBare(step.value, env)) this.check(step.value, env);
          break;
        }
        this.assignState(step.value, env, this.gated.has(name) ? bare(binding.type) : binding.type, `\`${name}\``);
        for (const fact of env.facts) if (fact === name || fact === `text:${name}` || fact.startsWith(`${name}.`)) env.facts.delete(fact);
        const value = step.value.type;
        if (binding.type.kind === 'optional' && value && value.kind !== 'optional' && value.kind !== 'none' && value.kind !== 'error') {
          env.facts.add(name);
        }
        break;
      }
      case 'confirm':
      case 'toast':
        this.show(step.message, env);
        if (step.kind === 'confirm' && step.yes) for (const label of [step.yes, step.no!]) this.show(label, env);
        break;
      case 'open': {
        if (this.surface.screen) this.report('bad-action', step.span, '`open` leaves a page of a site for another address; a screen has no such step.');
        const type = this.value(step.url, env);
        if (type.kind !== 'error' && bare(type).kind !== 'Text' && bare(type).kind !== 'Url') this.report('type-mismatch', step.url.span, `\`open\` takes an address in a Text, not a ${typeName(type)}.`);
        break;
      }
      case 'signIn':
        if (this.surface.page || !this.publicScreens.has(this.screen)) {
          this.report('no-users', step.span, 'Use `button "Sign in" -> signIn` on a public screen only. On a private screen write `button "Sign out" -> signOut`.');
        }
        break;
      case 'signOut':
        if (this.publicScreens.has(this.screen)) this.report('no-users', step.span, 'A public screen is shown before anyone signs in, so there is nobody to sign out.');
        else if (!this.signIn) this.report('no-users', step.span, '`signOut` needs sign-in, and this app has none. Add `users table: Type` under `app`.');
        else if (step.screen) {
          const { name, span } = step.screen;
          const target = this.screens.get(name);
          if (!target) this.report('unknown-screen', span, `There is no screen \`${name}\`. Write \`signOut\` alone or name a public screen after it.`);
          else if (!this.app?.public?.includes(name)) this.report('no-role', span, `\`${name}\` is private. Write \`signOut\` alone or name a public screen after it.`);
          else if ([...target.params.values()].some((type) => type.kind !== 'optional')) {
            this.report('wrong-arg-count', span, `\`${name}\` needs arguments. Write \`signOut\` alone or name a public screen without required parameters.`);
          }
        }
        break;
    }
  }
}

/** The `use` views among these, at any depth. */
const uses = (views: View[]): (View & { kind: 'use' })[] => views.flatMap((view) => [...(view.kind === 'use' ? [view] : []), ...uses(view.children)]);

/** The parts an `and` joins. */
export const parts = (expr: Expr): Expr[] => (expr.kind === 'binary' && expr.op === 'and' ? [...parts(expr.left), ...parts(expr.right)] : [expr]);

/**
 * The facts that say a list is not empty. `w` is a filtered one, which a change to any item may
 * empty; `l` a `let` that is a list as it was read; `a` any other.
 */
const SOME = 'some:';
export const tableMatch = (name: string) => `${SOME}a:match:${name}`;
export const tablePresent = (name: string) => `${SOME}a:table:${name}`;
function emptiness(list: Expr, env: Env): { key: string; base: string } {
  const source = list.kind === 'query' ? list.source : list;
  const item = list.kind === 'query' ? list.item.name : undefined;
  const written = (expr: Expr) =>
    JSON.stringify(expr, (key, value: unknown) => {
      if (UNWRITTEN.has(key) || key === 'sure') return undefined;
      return key === 'name' && value === item ? '$' : value;
    });
  const binding = source.kind === 'name' ? env.vars.get(source.name) : undefined;
  const whole = source.kind === 'name' && binding?.kind === 'table'
    ? tablePresent(source.name)
    : `${SOME}${binding?.kind === 'let' ? 'l' : 'a'}:${written(source)}`;
  const where = list.kind === 'query' ? list.where : undefined;
  const key = where ? `${SOME}w:${written(source)}:${written(where)}` : whole;
  // A `limit` that might be 0 leaves nothing of a list that has something.
  const limit = list.kind === 'query' ? list.limit : undefined;
  const some = !limit || (limit.kind === 'number' && Number(limit.value) >= 1);
  return { key: some ? key : `${key}:limit ${written(limit)}`, base: whole };
}

/** Drops what a change may have made untrue; with `all`, whatever was said of any list. */
/** Drops what a `where` made sure of, after a step that may have emptied `field`, or any field. */
export function forgetSure(env: Env, field?: string): void {
  for (const binding of env.vars.values()) {
    if (field === undefined || sureness(binding.type).split(',').some(path => path.split('.').includes(field))) binding.type = unsure(binding.type);
  }
}

export function forget(env: Env, kinds: string): void {
  for (const fact of env.facts) if (fact.startsWith(SOME) && kinds.includes(fact.charAt(SOME.length))) env.facts.delete(fact);
}

const observedItems = (name: string) => `${SOME}l:observed:${name}`;

function observationFact(list: Expr, env: Env): string | undefined {
  if (list.kind !== 'query' || list.source.kind !== 'name' || env.vars.get(list.source.name)?.kind !== 'let') return;
  const test = list.where;
  if (test?.kind === 'binary' && test.op === '!=' && test.left.kind === 'name' && test.left.name === list.item.name
      && test.right.kind === 'name' && test.right.name === 'none') return observedItems(list.source.name);
}

/** When a comparison excludes zero, the list or text cannot be empty. */
function counted(expr: Expr & { kind: 'binary' }, env: Env, checker: Checker): [string[], string[]] | undefined {
  const mirrored: Record<string, string> = { '==': '==', '!=': '!=', '<': '>', '<=': '>=', '>': '<', '>=': '<=' };
  const flipped = expr.left.kind === 'number';
  const [count, limit] = flipped ? [expr.right, expr.left] : [expr.left, expr.right];
  const op = flipped ? mirrored[expr.op] : expr.op;
  if (limit.kind !== 'number' || !op) return undefined;
  const n = Number(limit.value);
  const holds = (op === '>' && n >= 0) || ((op === '>=' || op === '==') && n >= 1) || (op === '!=' && n === 0);
  const fails = (op === '==' && n === 0) || (op === '<' && n === 1) || (op === '<=' && n === 0);
  if (count.kind === 'func' && count.fn === 'length') {
    const arg = count.args[0];
    if (arg?.kind !== 'else' || arg.otherwise.kind !== 'string' || arg.otherwise.parts.join('') !== '') return undefined;
    const path = checker.path(arg.value, env);
    if (!path) return undefined;
    return [holds ? present(path) : [], fails ? present(path) : []];
  }
  if (count.kind === 'name') {
    const fact = env.vars.get(count.name)?.observations;
    if (fact) return [holds ? [fact] : [], fails ? [fact] : []];
  }
  if (count.kind !== 'count') return undefined;
  const { key, base } = emptiness(count.source, env);
  const facts = key === base ? [key] : [key, base];
  // Both conversions return an empty list for missing text.
  if (count.source.kind === 'func' && (count.source.fn === 'split' || count.source.fn === 'codepoints')) {
    const input = count.source.args[0];
    const path = input && checker.path(input, env);
    if (path) facts.push(...present(path));
  }
  const observed = checker.api && observationFact(count.source, env);
  if (observed) facts.push(observed);
  return [holds ? facts : [], fails ? facts : []];
}

/** A condition as written, to tell that two are the same. No name holds a space, so it stands apart among the facts. */
const UNWRITTEN = new Set(['span', 'opSpan', 'parens', 'type', 'ref', 'narrowed', 'only', 'filtered', 'lenient', 'sure', 'unloaded', 'blank', 'membership', 'newest', 'present']);
const term = (expr: Expr): string => `when ${JSON.stringify(expr, (key, value: unknown) => (UNWRITTEN.has(key) ? undefined : value))}`;

/** The rules of a type field, as those of an input. */
const limitsOf = (rules: FieldRules | undefined) => ({ min: rules?.min?.value, max: rules?.max?.value, whole: !!rules?.whole });

const rulesOf = (field: Field): NonNullable<Sent['rules']> => ({ unseen: !!field.unseen, required: field.required !== undefined, min: field.min?.value, max: field.max?.value, whole: field.whole !== undefined });

/** Match rangeOf's inclusive whole-number bounds. A filter or limit can remove every item. */
function hasFixedItems(list: Expr): boolean {
  if (list.kind === 'query') {
    if (list.where || list.limit) return false;
    list = list.source;
  }
  if (list.kind === 'list') return list.items.length > 0;
  if (list.kind === 'func' && list.fn === 'split') {
    const [text, separator] = list.args;
    if (text?.kind !== 'string' || text.parts.some(part => typeof part !== 'string')) return false;
    const literal = text.parts.join('');
    return separator ? literal.length > 0 : /\S/u.test(literal);
  }
  if (list.kind !== 'func' || list.fn !== 'range') return false;
  const [from, to] = list.args;
  return from?.kind === 'number' && to?.kind === 'number' && Math.ceil(Number(from.value)) <= Math.floor(Number(to.value));
}
