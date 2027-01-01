import type { Span } from './diagnostics.ts';
import type { Type } from './types.ts';

export interface Name {
  name: string;
  span: Span;
  /** A type written `as [T]`: what it casts is a list. */
  list?: true;
}

/** What to keep of a value that holds more than the input it is sent to takes. */
export interface Only {
  maybe: boolean;
  /** Of each item of a list. */
  each?: Only | undefined;
  fields?: [string, Only | undefined][] | undefined;
  /** Of each item of a list, this field alone: `rows` of one field, where a list of values is taken. */
  pluck?: string;
}

/** `type`, `ref` and `narrowed` are filled in by the checker. */
export type Expr = {
  span: Span;
  type?: Type;
  narrowed?: boolean;
  /** A field that a `where` has made sure of. */
  filtered?: boolean;
  /** Set on a value a request sends. */
  only?: Only;
  /** The source of a `list` or `bars` that may itself be `none`, gone over as an empty list. */
  blank?: boolean;
  /** A `first`, `min`, `max` or `avg` of a list that was checked to have something. */
  sure?: boolean;
  /** Narrowed only because a form rule skips an empty field, so the code must still test for it. */
  lenient?: boolean;
  /** A count, sum or first over `data` that may not have been loaded, which it names. */
  unloaded?: string;
  /** A `count` written as `any(...)`: of nothing loaded it is 0, not `none`. */
  any?: boolean;
  /** Written in parentheses, which its span then includes. */
  parens?: boolean;
} & (
  | { kind: 'number'; value: string }
  | { kind: 'string'; parts: (string | Expr)[] }
  /** `label`: written where text is wanted, as in `button name`, where quotes may have been forgotten. */
  | { kind: 'name'; name: string; ref?: 'var' | 'choice' | 'literal'; label?: boolean; /** Text of a `search` that a request sends. */ typed?: 'text' | 'optional' }
  | { kind: 'member'; object: Expr; member: Name }
  | { kind: 'not'; operand: Expr }
  | { kind: 'negate'; operand: Expr }
  /** `value ?? otherwise`. */
  | { kind: 'else'; value: Expr; otherwise: Expr }
  /** `includes`: written `a.includes(b)`, which is `b in a` where `a` is a list. */
  | { kind: 'binary'; op: string; opSpan: Span; left: Expr; right: Expr; includes?: true; extreme?: 'min' | 'max' }
  | { kind: 'cond'; then: Expr; condition: Expr; otherwise: Expr }
  | { kind: 'as'; operand: Expr; format: Name }
  | { kind: 'list'; items: Expr[] }
  /** `{name: value}`, written only as an item of a list. */
  | { kind: 'object'; entries: Entry[] }
  | { kind: 'count'; source: Expr }
  /** `7d`: only ever added to or taken from a date. */
  | { kind: 'duration'; amount: number; unit: 's' | 'm' | 'h' | 'd' | 'w' | 'mo' | 'y'; times?: Expr }
  /** `sum`, or with `fn` one of the others written the same way. */
  | { kind: 'sum'; fn?: 'avg' | 'min' | 'max'; source: Query; body: Expr }
  | { kind: 'first'; source: Expr }
  | { kind: 'func'; fn: FunctionName; args: Expr[] }
  | Query
);

export type FunctionName = 'days' | 'hours' | 'round' | 'floor' | 'ceil' | 'sqrt' | 'unique' | 'range' | 'dates' | 'weekday' | 'year' | 'month' | 'hour' | 'minute' | 'lower' | 'length' | 'upper' | 'replace' | 'split' | 'join' | 'random' | 'validEmail' | 'alphanumeric' | 'letters' | 'digits' | 'readingTime' | 'plural' | 'flat' | 'trim' | 'codepoints' | 'integer';

export interface Query {
  kind: 'query';
  span: Span;
  type?: Type;
  /** What tells rows apart: a field path (such as `entry.id`), or '' for the item itself. Without it, by place. */
  keyBy?: string;
  narrowed?: boolean;
  /** Its `where` leaves out `none`, which the source may hold. */
  present?: boolean;
  /** A field that a `where` has made sure of. */
  filtered?: boolean;
  /** Set on a value a request sends. */
  only?: Only;
  /** The source of a `list` or `bars` that may itself be `none`, gone over as an empty list. */
  blank?: boolean;
  sure?: boolean;
  lenient?: boolean;
  item: Name;
  source: Expr;
  /** `: expr` after a list: what each item of the new list is. */
  map?: Expr;
  where?: Expr;
  /** Empty when the list keeps its order. */
  sort: SortKey[];
  /** `limit n`: no more than the first `n`. */
  limit?: Expr;
  /** A `list` or `bars` over `data` that may not have been loaded, which it names: then it shows nothing. */
  unloaded?: string;
  /** Written in `[ ]`: a list, never a question. */
  bracketed?: boolean;
  /** Parts of the source of a `list` or `bars` that may be `none`, which shows nothing then. */
  absent?: Expr[];
  /** Set by the checker when `x in y` turns out to be a membership test. */
  membership?: Expr & { kind: 'name' };
  /** Of items alike in all it is sorted by, the last added comes first. */
  newest?: boolean;
}

export interface SortKey {
  value: Expr;
  desc: boolean;
}

export type TypeRef = { span: Span; optional: boolean } & (
  | { kind: 'named'; name: string }
  | { kind: 'list'; of: TypeRef }
  | { kind: 'choice'; options: Name[] }
);

/** `min`, `max` and `whole` on a field of a `type`: they hold for what comes in through an `input`. */
export interface FieldRules {
  min?: { name: Name; value: Expr };
  max?: { name: Name; value: Expr };
  whole?: Name;
}

export interface TypeDecl {
  name: Name;
  /** `from`: a `...Type` line. `copied`: a field written out from one, which a later field replaces. */
  fields: ({ name: Name; type?: TypeRef; from?: Name; copied?: true; /** Of a `Photo`: anyone may see it. */ public?: Name } & FieldRules)[];
}

export type Style =
  | { kind: 'word'; word: Name }
  | { kind: 'cond'; word: Name; condition: Expr; otherwise: Style };

export type Step = { span: Span } & (
  /** `as` names the reply for the steps after it; `reply` is its type, set by the checker. */
  | { kind: 'request'; method: string; path: (string | Expr)[]; body?: Entry[]; as?: Name; reply?: Type; inAddress?: Set<string>; optional?: Set<Expr> }
  | { kind: 'go'; screen: Name; args: Expr[]; afterRegistration?: boolean }
  | { kind: 'back' }
  | { kind: 'refresh' }
  | { kind: 'signOut'; screen?: Name }
  | { kind: 'signIn' }
  /** `open "https://..."`: a page leaving for another address. */
  | { kind: 'open'; url: Expr }
  | { kind: 'set'; target: Name; value: Expr; clearBox?: 'picker' | 'text' }
  /** `yes` and `no`: what its two buttons say, written together or not at all. */
  | { kind: 'confirm'; message: Expr; yes?: Expr; no?: Expr }
  | { kind: 'toast'; message: Expr }
);

export interface Field {
  clearOnFailure?: Name;
  noSpaces?: Name;
  passwordChars?: { rule: Name; value: true | string };
  passwordLast?: Name;
  exact?: Name;
  name: Name;
  /** Of `rows` of one field sent where a list of its values is taken: that field. */
  pluck?: string;
  /** Of `rows ... from` items with no `id`: the `Id` fields of the item that a row is kept by. */
  keys?: string[];
  type?: TypeRef;
  label: Expr;
  fallback?: Expr;
  required?: Name;
  min?: { name: Name; value: Expr };
  max?: { name: Name; value: Expr };
  whole?: Name;
  lines?: { name: Name; value: number };
  /** `typed`: typed into a plain box. */
  typed?: Name;
  /** `typed "DD/MM/YYYY"` and the like: how it is typed and shown. */
  format?: string;
  /** `first`: report a password error before asking the server to check an invitation. */
  passwordFirst?: Name;
  confirm?: string;
  /** `else "…"`: after the label, what is shown for anything wrong here; after a rule, for that one. */
  messages?: Partial<Record<'label' | 'required' | 'min' | 'max' | 'whole' | 'typed' | 'confirm' | 'noSpaces' | 'passwordChars', string>>;
  /** Of `rows`: what its buttons say. */
  add?: string;
  remove?: string;
  when?: Expr;
  /** `from c in list: c.name`: the field picks an item and holds its `id`. */
  from?: Query;
  /** A field of an item's row with no label: not shown, it sends its starting value. */
  unseen?: boolean;
  /** `rows name "Label"`: a list of objects, one row of these fields for each. With `from`, one for each item. */
  rows?: Field[];
  /** The `when` of each view around the field inside its form, outermost first. */
  within: Expr[];
}

interface ViewBase {
  span: Span;
  styles: Style[];
  when?: Expr;
  /** Of a `list`, `when` after `->`: which rows can be tapped. */
  tap?: Expr;
  /** `disabled if`, of a button. */
  disabled?: Expr;
  /** `disabled` with no condition. */
  never?: boolean;
  action?: Step[];
  /** `icon name` on a button, badge, stat or section. */
  icon?: Name;
  /** `clamp 2` on a text: that many lines at most. */
  clamp?: { span: Span; lines: number };
  children: View[];
}

export type View = ViewBase &
  (
    | { kind: 'text' | 'badge'; value: Expr }
    | { kind: 'stat'; label: Expr; value: Expr }
    /** `value` is an https address; `label` says what the picture shows. */
    | { kind: 'image'; value: Expr; label: Expr }
    | { kind: 'bars'; source: Query; label: Expr; value: Expr; empty?: Expr; emptyWhen?: Expr }
    | { kind: 'button'; label: Expr }
    /** `from`, of a `select`: its choices come from data. */
    /** `typed`, of a `date`: a plain box. `min` and `max`: the days that can be chosen. */
    | { kind: 'search' | 'select' | 'toggle' | 'date'; state: Name; label: Expr; from?: Expr; typed?: Name; format?: string; min?: Expr; max?: Expr }
    | { kind: 'progress'; value: Expr; goal: Expr }
    | { kind: 'pick'; state: Name; label: Expr; from: Query }
    /** A checkbox that puts `value` in or takes it out of the list `state`. */
    | { kind: 'tick'; state: Name; value: Expr; label: Expr }
    | { kind: 'row' | 'column' | 'card' }
    | { kind: 'icon'; name: Name }
    | { kind: 'grid'; columns: number }
    /** `line` and `-> go` are only for pages. */
    | { kind: 'section'; title: Expr; line?: Expr }
    | { kind: 'hero'; title: Expr; line?: Expr }
    | { kind: 'aside'; title: Expr }
    | { kind: 'markdown' | 'contents' | 'code'; value: Expr }
    | { kind: 'quote'; value: Expr; who?: Expr }
    | { kind: 'link'; label: Expr }
    | { kind: 'list'; source: Query; empty?: Expr; emptyWhen?: Expr }
    | { kind: 'use'; component: Name; props: { name: Name; value: Expr }[] }
    /** `fields` are those of its `field` views, at any depth, in order. */
    | { kind: 'form'; label: Expr; fields: Field[]; firstOnly?: boolean }
    | { kind: 'field'; field: Field }
    /** A line that did not parse; its names are still declared so nothing else complains. */
    | { kind: 'broken'; names: string[] }
  );

export interface Declaration {
  name: Name;
  type?: TypeRef;
}

export interface Screen {
  guest?: Name & { redirect?: Name };
  standalone?: boolean;
  file: string;
  name: Name;
  params: Declaration[];
  title?: Expr;
  /** `when`: the data is loaded only while this is true, and is `none` until then. */
  data: (Declaration & { path?: (string | Expr)[]; pathSpan?: Span; when?: Expr; nullable?: boolean })[];
  states: (Declaration & { value?: Expr; shared?: boolean })[];
  lets: (Declaration & { value?: Expr })[];
  views: View[];
  /** Set for a `page` of a site. `address` is the text written after `at`, in the parts its `{}` divide it into. */
  page?: { span: Span; address: (string | Name)[]; about?: Expr };
}

/** `site "Name"`: what every page of it shares. */
export interface SiteDecl {
  span: Span;
  name: string;
  theme?: { span: Span; color: { span: Span; value: string }; character?: Name; scheme?: Name };
  menu?: { span: Span; pages: Name[] };
  footer?: { span: Span; text: string };
  url?: { span: Span; text: string };
  still?: Span;
  broken: boolean;
}

/** `content name: Type from "folder/*.md"`. */
export interface ContentDecl {
  file: string;
  name: Name;
  type?: TypeRef;
  from?: { span: Span; value: string };
}

/** `view Name(params)`: views to use again with `use`. */
export interface ViewDecl {
  file: string;
  name: Name;
  params: Declaration[];
  lets: (Declaration & { value?: Expr })[];
  views: View[];
}

export interface TableDecl {
  name: Name;
  type?: TypeRef;
}

export interface Entry {
  name: Name;
  value: Expr;
  /** `value as Type`: sent with only that type's fields. */
  cast?: Name;
  /** `...value`, until the checker writes its fields out in its place. */
  spread?: true;
  /** Written out from a `...`: it may be left out of an `as Type`, or replaced. */
  spreadOf?: Expr;
}

export type PasswordMessages = Partial<Record<'label' | 'required' | 'min' | 'max' | 'noSpaces' | 'passwordChars', string>>;

export interface Input {
  messages?: PasswordMessages;
  noSpaces?: Name;
  passwordChars?: { rule: Name; value: true | string };
  passwordHere?: Name;
  exact?: Name;
  /** Inherited by registration forms. The server's guard order stays the same. */
  passwordFirst?: Name;
  passwordLast?: Name;
  name: Name;
  type?: TypeRef;
  min?: { name: Name; value: Expr };
  max?: { name: Name; value: Expr };
  whole?: Name;
  fallback?: Expr;
}

/** One statement of an `api` or a `flow`. Which are allowed where is the checker's business. */
export type Statement = {
  span: Span;
  when?: Expr;
  onFail?: { span: Span; steps: Statement[] };
  retry?: { span: Span; value: number };
} & (
  | { kind: 'allow'; roles: Name[] }
  | ({ kind: 'input' } & Input)
  | { kind: 'load'; name: Name; type?: TypeRef; id: Expr }
  | { kind: 'require'; condition: Expr; message: Expr; status?: { value: number; span: Span } }
  | { kind: 'add'; name: Name; type?: TypeRef; fields: Entry[] }
  | { kind: 'set'; target: Name; field: Name; value: Expr }
  | { kind: 'remove'; target: Name }
  | { kind: 'run'; flow: Name; args: Expr[] }
  | { kind: 'collect'; name: Name; type: TypeRef }
  | { kind: 'append'; target: Name; value: Expr }
  | { kind: 'let'; name: Name; value: Expr }
  | { kind: 'return'; value?: Expr; fields?: Entry[]; cast?: Name }
  | { kind: 'wait'; ms: number; text: string }
  | { kind: 'send'; to: Expr; subject: Expr; body: Expr }
  | { kind: 'post'; url: Expr; body: Entry[] }
  | { kind: 'ask'; role: Name; question: Expr }
  /** `bulk` is `remove x in list where ...`: a `for` whose one step removes the item. */
  | { kind: 'for'; query: Query; body: Statement[]; bulk?: boolean }
);

export interface ApiDecl {
  file: string;
  span: Span;
  method: string;
  /** As written, such as `/orders/{id}`. */
  path: string;
  pathSpan: Span;
  params: Name[];
  body: Statement[];
  /** Some line was not understood, so what is missing may be on it. */
  broken: boolean;
  /** Names that lines which did not parse would have declared. */
  lost: string[];
}

export interface FlowDecl {
  file: string;
  name: Name;
  params: Declaration[];
  every?: { span: Span; text: string };
  body: Statement[];
  broken: boolean;
  lost: string[];
  /** The source without spacing and comments, which the version of a flow is made from. */
  source: string;
}

export interface AppDecl {
  span: Span;
  name: string;
  /** The `tabs` or `home` line, when written. */
  tabs?: { span: Span; screens: Name[]; fresh?: Name[]; visitorOnly?: Name[]; conditions?: { screen: Name; roles: Name[]; exclude: boolean }[]; icons?: (Name | undefined)[]; labels?: (string | undefined)[] };
  home?: { span: Span; screen: Name; byRoleOnly?: boolean; overrides?: { role: Name; screen: Name }[] };
  users?: { span: Span; table: Name; type?: TypeRef; exactUsername?: boolean | 'spaces' | 'distinct'; labels?: [string, string]; blank?: string; failure?: string; lock?: { minutes: number; message: string } };
  signOut?: Name;
  public?: { span: Span; screens: Name[]; visitorHome?: Name; guest?: (Name & { redirect?: Name })[]; inlineJoin?: Name; sharedLogin?: true | [string, string]; signInPage?: Name; homeAfterLogin?: boolean; privateNotice?: string };
  errors?: 'above';
  offline?: string;
  currency?: { span: Span; code: Name };
  theme?: { span: Span; color: { span: Span; value: string }; character?: Name };
  /** Some line was not understood, so what is missing may be on it. */
  broken: boolean;
}

export interface Program {
  apps: AppDecl[];
  types: TypeDecl[];
  screens: Screen[];
  views: ViewDecl[];
  tables: TableDecl[];
  apis: ApiDecl[];
  flows: FlowDecl[];
  sites: SiteDecl[];
  contents: ContentDecl[];
  pages: Screen[];
  /** An `api` line that could not be read: requests are then not reported as unmatched. */
  brokenApi?: boolean;
}
