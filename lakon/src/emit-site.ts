// `site`, `page` and `content` as `server/site.ts`, on the page engine of the runtime.
import type { Declaration, Expr, Field, Query, Screen, Step, Style, View, ViewDecl } from './ast.ts';
import type { Checked, ScreenTypes } from './checker.ts';
import { constant } from './check-calls.ts';
import { lookup, menuLabel, type ContentTypes, type PageTypes } from './check-site.ts';
import { MARKER, tsType, typeIdent } from './emit.ts';
import { atom, ExprEmitter, property, quote, templateText, wrap, type Code, type Scope } from './emit-expr.ts';
import { bare, type Type } from './types.ts';
import { namesRead, viewExprs } from './walk.ts';

export interface Note {
  file: string;
  line: number;
  message: string;
}

const FORMATTERS = ['money', 'moneyWhole', 'percent', 'decimal', 'decimal2', 'decimal3', 'date', 'time', 'dateTime', 'ago'];

/** Names the generated module already uses, so a Lakon name never shadows them. */
const TAKEN = new Set(
  [
    'arguments as async await break case catch class const continue debugger default delete do else enum eval export extends false finally for function',
    'if implements import in instanceof interface let new null of package private protected public return static super switch this throw true try typeof',
    'undefined var void while with yield NaN Infinity String Number Boolean Object Array Math Date JSON Promise Intl Set Map process',
    'ctx data v t to site page content join existsSync makeTheme types readingTime website pages contents',
    'urlPart has eq oneOf contains beginsWith finishesWith flatOf pluralOf compareText compareNumbers now today day instant dayOrNone instantOrNone rank sortBy matching atMost sum words choices show number yesNo blankable path',
    'toNumber toDate dayOf chosen minDay maxDay money percent time dateTime ago isoDate weekdayName monthName longDate groupedNumber',
    'shiftDays shiftTime roundOrNone roundTo rangeOf datesOf maybe floorOf ceilOf sqrtOf lift lift2 uniqueOf dayOfWeek yearOf monthOf hourOf minuteOf lowerCase upperCase replaceText alphanumeric validEmail onlyLetters onlyDigits readInteger splitText joinText textLength shiftMonths decimal decimal2 decimal3',
    'avg lowest highest first divide decimalAdd decimalSubtract cents whole days hours pick only momentOf sure',
  ]
    .join(' ')
    .split(' '),
);
const safe = (name: string) => (TAKEN.has(name) ? `${name}$` : name);
/**
 * What the module declares for each page, `view` and content. A Lakon name holds no `$`, so these are never the
 * name of a state, a value or an item, nor of each other: a page `Home` and a view `HomePage` are both possible.
 */
const pageName = (name: string) => `${name}$page`;
const viewName = (name: string) => `${name}$view`;
const contentName = (name: string) => `${name}$content`;
const pad = (text: string) => text.replace(/^(?=.)/gm, '  ');

/** `[a, b]` on one line while it is short, else one to a line. */
function list(items: string[], open = '[', close = ']'): string {
  if (!items.length) return `${open}${close}`;
  const gap = open === '{' ? ' ' : '';
  const line = `${open}${gap}${items.join(', ')}${gap}${close}`;
  return line.length <= 100 && !line.includes('\n') ? line : `${open}\n${items.map((item) => `${pad(item)},`).join('\n')}\n${close}`;
}
const object = (entries: (string | false | undefined)[]) => list(entries.filter((entry): entry is string => !!entry), '{', '}');
const entry = (key: string, value: string) => (key === value ? key : `${property(key)}: ${value}`);
const mentions = (code: string, name: string) => new RegExp(`(?<![\\w$.'/])${name.replace(/\$/g, '\\$')}(?![\\w$'])`).test(code);

type Listed = { code: string; record: string; filtered?: boolean };

class SiteEmitter extends ExprEmitter {
  readonly checked: Checked;
  readonly notes: Note[] = [];
  readonly pure = new Set<string>();
  readonly format = new Set<string>();
  readonly engine = new Set<string>(['site']);
  /** Lists reached through what may not be there: each is an empty list then. */
  private readonly emptied = new Set<Expr>();

  constructor(checked: Checked) {
    super();
    this.checked = checked;
  }

  protected helper(name: string): string {
    (FORMATTERS.includes(name) ? this.format : this.pure).add(name);
    return name;
  }

  protected clock(name: 'now' | 'today'): Code {
    return atom(`ctx.${name}`);
  }

  protected safe(name: string): string {
    return safe(name);
  }

  protected fieldsOf(record: string): Map<string, Type> {
    return this.checked.hidden.get(record)!;
  }

  protected named(record: string): string {
    return this.type({ kind: 'record', name: record });
  }

  private type = (type: Type): string =>
    tsType(type, (record) => (record.startsWith('{') ? this.written({ kind: 'record', name: record }) : `types.${typeIdent(record)}`));

  protected js(expr: Expr, scope: Scope): Code {
    const code = super.js(expr, scope);
    return this.emptied.has(expr) ? atom(`(${code.text} ?? [])`) : code;
  }

  protected raw(expr: Expr, scope: Scope): Code {
    if (expr.kind === 'func' && expr.fn === 'readingTime') {
      this.engine.add('readingTime');
      return atom(`readingTime(${this.text(expr.args[0]!, scope)} ?? '')`);
    }
    return super.raw(expr, scope);
  }

  /** The list a `list` or `bars` goes over, which may have nothing to go over. */
  private listed(query: Query, scope: Scope): string {
    let root: Expr = query.source;
    while (root.kind === 'query' && !root.membership) root = root.source;
    if (query.unloaded || query.blank || query.absent?.length || root.blank || (root.type?.kind === 'optional' && !root.narrowed)) this.emptied.add(root);
    return this.query(query, scope).text;
  }

  // Words

  /** Text to be read, as one string. */
  private plain(expr: Expr, scope: Scope): string {
    return this.display(expr, scope);
  }

  private moment(expr: Expr): 'date' | 'time' | 'datetime' | 'ago' | undefined {
    if (expr.kind === 'as') {
      const kind = bare(expr.operand.type!).kind;
      const format = expr.format.name;
      return (kind === 'Date' || kind === 'DateTime') && (format === 'date' || format === 'time' || format === 'datetime' || format === 'ago') ? format : undefined;
    }
    const kind = expr.type && bare(expr.type).kind;
    return kind === 'Date' ? 'date' : kind === 'DateTime' ? 'datetime' : undefined;
  }

  /** Text in a view. A date in it is sent with its exact time, for the reader's clock. */
  private words(expr: Expr, scope: Scope): string {
    const as = this.moment(expr);
    if (as) return `v.time(${this.text(expr.kind === 'as' ? expr.operand : expr, scope)}, ${quote(as)})`;
    if (expr.kind !== 'string' || !expr.parts.some((part) => typeof part !== 'string' && this.moment(part))) return this.plain(expr, scope);
    return list(expr.parts.filter((part) => part !== '').map((part) => (typeof part === 'string' ? quote(part) : this.words(part, scope))));
  }

  private labelled(view: View, words: string): string {
    return view.icon ? `[v.icon(${quote(view.icon.name)}), ' ', ${words}]` : words;
  }

  // Addresses and actions

  private go(step: Step & { kind: 'go' }, scope: Scope): string {
    const page = this.checked.pages.get(step.screen.name)!;
    const params = page.decl.params.map((param) => param.name.name);
    const args = step.args.map((arg, i) => {
      const code = this.text(arg, scope);
      const type = page.params.get(params[i]!)!;
      return arg.type?.kind === 'optional' ? `${code} ?? ''` : bare(type).kind === 'Number' ? `${code}` : code;
    });
    return args.length ? `to.${step.screen.name}(${args.join(', ')})` : `to.${step.screen.name}`;
  }

  private link(steps: Step[], scope: Scope): { go?: string; open?: string } {
    const [step] = steps;
    if (step?.kind === 'go') return { go: this.go(step, scope) };
    if (step?.kind === 'open') return { open: this.plain(step.url, scope) };
    return {};
  }

  /** What pressing a button or sending a form does. `fields` are the form's: those are sent by the browser. */
  private action(steps: Step[], scope: Scope, fields: ReadonlySet<string> = new Set()): string {
    const request = steps.find((step) => step.kind === 'request');
    if (!request) {
      const { go, open } = this.link(steps.filter((step) => step.kind === 'go' || step.kind === 'open'), scope);
      return object([go !== undefined && entry('go', go), open !== undefined && entry('open', open)]);
    }
    const parts: (string | false)[] = [entry('send', this.url(request.path, scope))];
    if (request.method !== 'POST') parts.push(`method: ${quote(request.method)}`);
    const body = (request.body ?? []).filter(({ value }) => !(value.kind === 'name' && fields.has(value.name)));
    if (body.length) parts.push(`body: ${object(body.map(({ name, value }) => entry(name.name, this.keeping(this.json(value, scope), value.only))))}`);
    const reply = request.as?.name;
    for (const step of steps) {
      if (step.kind === 'confirm') parts.push(`confirm: ${this.plain(step.message, scope)}`);
      if (step.kind === 'toast') {
        const { message } = step;
        const fromReply = (part: string | Expr) => typeof part !== 'string' && part.kind === 'member' && part.object.kind === 'name' && part.object.name === reply;
        parts.push(
          message.kind === 'string' && message.parts.some(fromReply)
            ? `toast: ${list(message.parts.filter((part) => part !== '').map((part) => (typeof part === 'string' ? quote(part) : fromReply(part) ? `{ from: ${quote((part as Expr & { kind: 'member' }).member.name)} }` : this.plain(part, scope))))}`
            : `toast: ${this.plain(message, scope)}`,
        );
      }
      if (step.kind === 'go') parts.push(`go: ${this.go(step, scope)}`);
      if (step.kind === 'open') parts.push(`go: ${this.plain(step.url, scope)}`);
    }
    return object(parts);
  }

  private json(expr: Expr, scope: Scope): string {
    const code = this.text(expr, scope);
    return expr.type?.kind === 'optional' ? this.orElse(code, 'null') : code;
  }

  private url(parts: (string | Expr)[], scope: Scope): string {
    if (parts.every((part) => typeof part === 'string')) return quote(parts.join(''));
    return `${this.helper('path')}\`${parts.map((part) => (typeof part === 'string' ? templateText(part) : `\${${this.text(part, scope)}}`)).join('')}\``;
  }

  // Views

  private views(views: View[], scope: Scope): string {
    return list(views.map((view) => this.view(view, scope)));
  }

  /** The value of a style option that may depend on something. */
  private styled(styles: Style[], words: Record<string, string>, scope: Scope): string | undefined {
    for (const style of styles) {
      const value = (item: Style): string | undefined => {
        const own = words[item.word.name];
        if (item.kind === 'word') return own;
        const other = value(item.otherwise);
        if (own === undefined && other === undefined) return undefined;
        return `${wrap(this.js(item.condition, scope), 3)} ? ${own ?? 'undefined'} : ${other ?? 'undefined'}`;
      };
      const found = value(style);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  private options(entries: [string, string | undefined][]): string | undefined {
    const given = entries.filter(([, value]) => value !== undefined);
    return given.length ? object(given.map(([key, value]) => entry(key, value!))) : undefined;
  }

  private call_(name: string, ...args: (string | undefined)[]): string {
    while (args.length && args.at(-1) === undefined) args.pop();
    const given = args.map((arg) => arg ?? 'undefined');
    const line = `v.${name}(${given.join(', ')})`;
    if (line.length <= 110 && !line.includes('\n')) return line;
    // A last argument that is a list or an object opens on the line of the call.
    const last = given.at(-1)!;
    const head = `v.${name}(${given.slice(0, -1).map((arg) => `${arg}, `).join('')}`;
    if ((last.startsWith('[') || last.startsWith('{')) && !head.includes('\n') && head.length <= 110) return `${head}${last})`;
    return `v.${name}(\n${given.map((arg) => `${pad(arg)},`).join('\n')}\n)`;
  }

  view(view: View, scope: Scope): string {
    const made = this.bare(view, scope);
    const tests = view.when ? [wrap(this.js(view.when, scope), 4)] : [];
    // What would post to another api than the one written is not drawn.
    for (const step of view.action ?? []) {
      const taken = step.kind === 'request' ? this.taken(step.path, scope, step.method) : undefined;
      if (taken) tests.push(`!(${taken})`);
    }
    return [...tests, made].join(' && ');
  }

  private bare(view: View, scope: Scope): string {
    const styles = view.styles;
    const tone = () => this.styled(styles, { muted: "'muted'", success: "'success'", warning: "'warning'", danger: "'danger'" }, scope);
    switch (view.kind) {
      case 'text': {
        const size = this.styled(styles, { title: "'title'", heading: "'heading'", small: "'small'", bold: "'bold'" }, scope);
        const options = this.options([
          ['style', size],
          ['tone', tone()],
          ['spread', this.styled(styles, { spread: 'true' }, scope)],
          ['clamp', view.clamp && String(view.clamp.lines)],
        ]);
        return this.call_('text', this.words(view.value, scope), options);
      }
      case 'badge':
        return this.call_('badge', this.labelled(view, this.words(view.value, scope)), this.options([['tone', tone()]]));
      case 'stat':
        return this.call_('stat', this.labelled(view, this.words(view.label, scope)), this.words(view.value, scope), this.options([['tone', tone()]]));
      case 'image': {
        const word = (name: string) => [name, this.styled(styles, { [name]: 'true' }, scope)] as [string, string | undefined];
        // A stored picture that an item lacks leaves a grey box of the same size.
        const blank: [string, string | undefined] = ['blank', bare(view.value.type!).kind === 'Photo' ? 'true' : undefined];
        return this.call_('image', this.text(view.value, scope), this.plain(view.label, scope), this.options([word('round'), word('wide'), word('small'), word('square'), blank]));
      }
      case 'progress': {
        const count = (expr: Expr) => (expr.type?.kind === 'optional' ? this.orElse(this.text(expr, scope), '0') : this.text(expr, scope));
        return this.call_('progress', count(view.value), count(view.goal), this.options([['tone', tone()]]));
      }
      case 'bars': {
        const item = safe(view.source.item.name);
        const inner = new Map(scope).set(view.source.item.name, item);
        // Named bars are written out, so each is its own label and value.
        const source = this.listed(view.source, scope);
        const rows = `${wrap(atom(source), 10)}.map((${view.source.item.name === 'bar$' ? 'bar$' : item}) => ({ label: ${this.words(view.label, inner)}, value: ${view.value.type?.kind === 'optional' ? this.orElse(this.text(view.value, inner), '0') : this.text(view.value, inner)} }))`;
        const bars = this.call_('bars', rows);
        if (!view.empty) return bars;
        const guard = view.emptyWhen ? `${wrap(this.js(view.emptyWhen, scope), 4)} && ` : '';
        return `${wrap(atom(source), 10)}.length ? ${bars} : ${guard}v.text(${this.plain(view.empty, scope)}, { tone: 'muted' })`;
      }
      case 'button': {
        const action = view.never || !view.action ? 'null' : this.action(view.action, scope);
        const options = this.options([
          ['danger', this.styled(styles, { danger: 'true' }, scope)],
          ['disabled', view.never ? 'true' : view.disabled && this.text(view.disabled, scope)],
        ]);
        return this.call_('button', this.labelled(view, this.words(view.label, scope)), action, options);
      }
      case 'search':
        return this.call_('search', quote(view.state.name), this.plain(view.label, scope));
      case 'toggle':
        return this.call_('toggle', quote(view.state.name), this.plain(view.label, scope));
      case 'select': {
        const from = view.from && (view.from.kind === 'query' ? this.query(view.from, scope).text : this.text(view.from, scope));
        return this.call_('select', quote(view.state.name), this.plain(view.label, scope), from);
      }
      case 'row':
        return this.call_('row', this.views(view.children, scope), this.options([['spread', this.styled(styles, { spread: 'true' }, scope)]]));
      case 'column':
      case 'card':
        return this.call_(view.kind, this.views(view.children, scope));
      case 'grid':
        return this.call_('grid', String(view.columns), this.views(view.children, scope));
      case 'section': {
        const { go, open } = view.action ? this.link(view.action, scope) : {};
        const options = this.options([
          ['line', view.line && this.words(view.line, scope)],
          ['go', go ?? open],
        ]);
        return this.call_('section', this.labelled(view, this.words(view.title, scope)), this.views(view.children, scope), options);
      }
      case 'aside':
        return this.call_('aside', this.plain(view.title, scope), this.views(view.children, scope));
      case 'hero':
        return this.call_('hero', this.words(view.title, scope), view.line && this.words(view.line, scope), view.children.length ? this.views(view.children, scope) : undefined);
      case 'markdown':
        return this.call_('markdown', this.text(view.value, scope));
      case 'contents':
        return this.call_('contents', this.text(view.value, scope));
      case 'code':
        return this.call_('code', this.words(view.value, scope));
      case 'quote':
        return this.call_('quote', this.words(view.value, scope), view.who && this.words(view.who, scope));
      case 'link': {
        const { go, open } = this.link(view.action!, scope);
        return this.call_('link', this.words(view.label, scope), go !== undefined ? object([entry('go', go)]) : object([entry('open', open!)]));
      }
      case 'icon':
        return this.call_('icon', quote(view.name.name));
      case 'list': {
        const item = safe(view.source.item.name);
        const inner = new Map(scope).set(view.source.item.name, item);
        const items = this.listed(view.source, scope);
        const { go, open } = view.action ? this.link(view.action, inner) : {};
        const to = go ?? open;
        // A row with nowhere to go is not drawn as a link.
        const href = to !== undefined && view.tap ? `${wrap(this.js(view.tap, inner), 4)} ? ${to} : ''` : to;
        const options = this.options([
          ['numbered', styles.length ? 'true' : undefined],
          ['go', href === undefined ? undefined : `(${item}) => ${href}`],
          ['empty', view.empty && (view.emptyWhen
            ? `${wrap(this.js(view.emptyWhen, scope), 4)} ? ${this.plain(view.empty, scope)} : undefined`
            : this.plain(view.empty, scope))],
        ]);
        const inside = this.views(view.children, inner);
        const each = view.children.some((child) => [...everyExpr(child)].some((expr) => namesRead(expr).has(view.source.item.name))) ? `(${item}) => ${inside}` : `() => ${inside}`;
        return `v.list(\n${[items, options ?? '{}', each].map((arg) => `${pad(arg)},`).join('\n')}\n)`;
      }
      case 'form': {
        const names = new Set(view.fields.map((field) => field.name.name));
        const send = this.action(view.action!, scope, names);
        const body = view.action!.find((step) => step.kind === 'request')?.body ?? [];
        const fields = view.fields.map((field) => this.field(field, scope, body.find(({ value }) => value.kind === 'name' && value.name === field.name.name)?.name.name ?? field.name.name));
        return `v.form(\n${[this.plain(view.label, scope), send, list(fields)].map((arg) => `${pad(arg)},`).join('\n')}\n)`;
      }
      case 'use': {
        const decl = this.checked.viewDecls.get(view.component.name)!;
        const props = view.props.map(({ name, value }) => entry(name.name, value.kind === 'query' ? this.query(value, scope).text : this.text(value, scope)));
        return `${viewName(decl.name.name)}(ctx, ${object(props)})`;
      }
      case 'field':
      case 'date':
      case 'pick':
      case 'tick':
      case 'broken':
        throw new Error(`A page has no ${view.kind}`);
    }
  }

  private field(field: Field, scope: Scope, sent: string): string {
    const declared = this.types.fields.get(field)!;
    const type = bare(declared);
    const kinds: Partial<Record<Type['kind'], string>> = { Text: 'text', Email: 'email', Url: 'url', Number: 'number', Money: 'money', Bool: 'bool', Date: 'date', DateTime: 'dateTime', choice: 'choice', Id: 'text' };
    const kind = field.from ? 'item' : kinds[type.kind]!;
    const parts: (string | false)[] = [`name: ${quote(sent)}`, `type: ${quote(kind)}`, `label: ${this.plain(field.label, scope)}`];
    if (field.fallback) parts.push(`value: ${this.json(field.fallback, scope)}`);
    if (field.required) parts.push('required: true');
    for (const side of ['min', 'max'] as const) if (field[side]) parts.push(`${side}: ${this.text(field[side].value, scope)}`);
    if (field.whole) parts.push('whole: true');
    if (field.lines) parts.push(`lines: ${field.lines.value}`);
    if (type.kind === 'choice') parts.push(`choices: [${type.options.map(quote).join(', ')}]`);
    if (field.from) {
      const item = safe(field.from.item.name);
      const inner = new Map(scope).set(field.from.item.name, item);
      parts.push(`options: ${wrap(this.query({ ...field.from, map: undefined }, scope), 10)}.map((${item}) => ({ value: ${item}.id, label: ${this.plain(field.from.map!, inner)} }))`);
    }
    return object(parts);
  }

  /** The types of the page being written. */
  private types!: ScreenTypes;

  // `view`

  viewFunction(decl: ViewDecl): string {
    this.types = this.checked.views.get(decl.name.name)!;
    this.emptied.clear();
    const scope = this.contentScope();
    for (const item of [...decl.params, ...decl.lets]) scope.set(item.name.name, safe(item.name.name));
    const lets = decl.lets.map((declaration) => `const ${safe(declaration.name.name)} = ${this.value(declaration, scope)};`);
    const made = this.views(decl.views, scope);
    this.engine.add('type Views').add('type PageContext');
    const all = `${lets.join('\n')}\n${made}`;
    const used = decl.params.filter((param) => mentions(all, safe(param.name.name)));
    const props = decl.params.map(({ name }) => {
      const type = this.types.params.get(name.name)!;
      return type.kind === 'optional' ? `${name.name}?: ${this.type(type.of)} | null` : `${name.name}: ${this.type(type)}`;
    });
    const taken = used.length ? `{ ${used.map(({ name }) => entry(name.name, safe(name.name))).join(', ')} }` : '_props';
    return `function ${viewName(decl.name.name)}(ctx: PageContext, ${taken}: { ${props.join('; ')} }): Views {\n${pad([...lets, `return ${made};`].join('\n'))}\n}`;
  }

  private value(declaration: Declaration & { value?: Expr }, scope: Scope): string {
    const expr = declaration.value!;
    const code = expr.kind === 'query' ? this.listed(expr, scope) : this.text(expr, scope);
    if (!this.checked.found.has(declaration)) return code;
    return `ctx.found(${code})`;
  }

  private contentScope(): Scope {
    return new Map([...this.checked.contents.keys()].map((name) => [name, `${contentName(name)}.all()`]));
  }

  // Pages

  page(screen: Screen): string {
    const types = this.checked.pages.get(screen.name.name)!;
    this.types = types;
    this.emptied.clear();
    const scope = this.contentScope();
    for (const item of [...screen.params, ...screen.states, ...screen.data, ...screen.lets]) scope.set(item.name.name, safe(item.name.name));
    const lines: [string, string][] = [];
    const add = (name: string, code: string) => lines.push([safe(name), code]);

    for (const { name } of screen.params) {
      const type = types.params.get(name.name)!;
      const given = `ctx.params.${name.name}!`;
      if (type.kind === 'choice') add(name.name, `ctx.found(([${type.options.map(quote).join(', ')}] as const).find((word) => word === ${given}))`);
      else if (type.kind === 'Number') add(name.name, `ctx.found(/^-?\\d+(\\.\\d+)?$/.test(${given}) ? Number(${given}) : null)`);
      else add(name.name, given);
    }
    const searched = new Set(flat(screen.views).flatMap((view) => (view.kind === 'search' ? [view.state.name] : [])));
    for (const { name } of screen.states) {
      const type = types.states.get(name.name)!;
      const read = `ctx.state.${name.name} as ${this.type(type.kind === 'optional' ? type.of : type)}${type.kind === 'optional' ? ' | null' : ''}`;
      add(name.name, searched.has(name.name) ? (type.kind === 'optional' ? `(${read})?.trim() ?? null` : `(${read}).trim()`) : read);
    }
    // A `let` that a path or its `when` reads is made before the request.
    const written = new Set<string>();
    const first = (name: string): void => {
      const declaration = screen.lets.find((entry) => entry.name.name === name);
      if (!declaration?.value || written.has(name)) return;
      written.add(name);
      for (const read of namesRead(declaration.value)) first(read);
      add(name, this.value(declaration, scope));
    };
    for (const data of screen.data) {
      for (const part of [...data.path!, data.when]) if (part && typeof part !== 'string') for (const name of namesRead(part)) first(name);
      const type = types.data.get(data.name.name)!;
      const call = `ctx.api<${this.type(bare(type))}${type.kind === 'optional' && (!data.when || data.nullable) ? ' | null' : ''}>(${this.url(data.path!, scope)})`;
      const taken = this.taken(data.path!, scope);
      const named = taken ? `${taken} ? ${type.kind === 'optional' ? 'null' : 'ctx.notFound()'} : ${call}` : call;
      add(data.name.name, data.when ? `${wrap(this.js(data.when, scope), 3)} ? ${taken ? `(${named})` : call} : undefined` : named);
    }
    for (const declaration of screen.lets) if (!written.has(declaration.name.name)) add(declaration.name.name, this.value(declaration, scope));

    const words = (expr: Expr) => this.plain(expr, scope);
    const views = this.views(screen.views, scope);
    const title = screen.title ? words(screen.title) : quote(menuLabel(screen)!);
    const about = screen.page!.about && words(screen.page!.about);
    const names = lines.map(([name]) => name);
    /** A function of what was loaded, or the value itself when it needs none of it. */
    const of = (code: string) => {
      const used = names.filter((name) => mentions(code, name));
      const context = mentions(code, 'ctx');
      if (!used.length && !context) return code;
      const data = used.length ? `{ ${used.join(', ')} }` : '_';
      return `(${data}${context ? ', ctx' : ''}) => ${code.startsWith('{') ? `(${code})` : code}`;
    };
    // What nothing shows is still looked up: it decides between this page and "not found".
    const needed = [views, title, about ?? ''].join('\n');
    const used = (name: string) => mentions(needed, name) || lines.some(([other, code]) => other !== name && mentions(code, name));
    const load = lines.length
      ? `load: (ctx) => {\n${pad(lines.map(([name, code]) => (used(name) ? `const ${name} = ${code};` : `${code};`)).join('\n'))}\n  return { ${names.filter(used).join(', ')} };\n}`
      : undefined;
    const path = `/${types.address.map((part) => (typeof part === 'string' ? part : part.rest ? `{*${part.param}}` : `{${part.param}}`)).join('/')}`;
    const spec = screen.states.map(({ name }) => {
      const type = types.states.get(name.name)!;
      const start = screen.states.find((state) => state.name.name === name.name)!.value!;
      const of_ = bare(type);
      return entry(name.name, object([`default: ${this.literal(start)}`, of_.kind === 'choice' && `choices: [${of_.options.map(quote).join(', ')}]`]));
    });
    const rendered = views.length && (names.some((name) => mentions(views, name)) || mentions(views, 'ctx')) ? of(views) : `() => ${views}`;
    this.engine.add('page').add('view as v');
    this.noteUnbounded(screen);
    return `export const ${pageName(screen.name.name)} = page(${object([
      `path: ${quote(path)}`,
      spec.length ? `state: ${object(spec)}` : undefined,
      load,
      `title: ${of(title)}`,
      about ? `about: ${of(about)}` : undefined,
      `render: ${rendered}`,
      this.sitemapPaths(screen, types),
    ])});`;
  }

  /**
   * When the values of a path would make it the address of another api, such as `stats` for the `{slug}` of
   * `/reviews/{slug}` beside `/reviews/stats`: a page calls the api it names, and has nothing for such a value.
   */
  private taken(path: (string | Expr)[], scope: Scope, method = 'GET'): string | undefined {
    if (path.every((part) => typeof part === 'string')) return undefined;
    const values: Expr[] = [];
    const written = path.map((part) => (typeof part === 'string' ? part : `\0${values.push(part) - 1}`)).join('').split('?')[0]!.split('/');
    const value = (segment: string) => (segment.startsWith('\0') ? values[Number(segment.slice(1))] : undefined);
    const apis = this.checked.server.apis.filter(({ decl }) => decl.method === method).map(({ decl }) => decl.path.split('/'));
    const tests = apis.flatMap((other) => {
      if (other.length !== written.length) return [];
      const same: string[] = [];
      for (const [index, segment] of written.entries()) {
        const theirs = other[index]!;
        if (theirs.startsWith('{')) continue;
        const given = value(segment);
        if (!given && segment !== theirs) return [];
        if (given) same.push(`String(${this.text(given, scope)}) === ${quote(theirs)}`);
      }
      return same.length ? [same.join(' && ')] : [];
    });
    return tests.length ? tests.map((test) => (tests.length > 1 && test.includes('&&') ? `(${test})` : test)).join(' || ') : undefined;
  }

  private literal(expr: Expr): string {
    if (expr.kind === 'string') return quote(expr.parts.join(''));
    if (expr.kind === 'negate') return `-${this.literal(expr.operand)}`;
    if (expr.kind === 'number') return expr.value;
    if (expr.kind === 'name') return expr.name === 'none' ? 'null' : expr.name === 'true' || expr.name === 'false' ? expr.name : quote(expr.name);
    return 'null';
  }

  // The addresses of a page with a parameter, for the sitemap and feed

  /** A list that can be read with no page open: content, `data` with a fixed path, or a list of one of those. */
  private enumerate(source: Expr, screen: Screen, seen = new Set<string>()): Listed | 'hidden' | undefined {
    const types = this.checked.pages.get(screen.name.name)!;
    if (source.kind === 'query') {
      const inner = this.enumerate(source.source, screen, seen);
      if (inner === 'hidden') return 'hidden';
      const test = source.membership ? 'hidden' : source.where ? this.kept([source.where], source.item.name) : undefined;
      if (test === 'hidden' || (test && (source.map || !inner))) return 'hidden';
      // What is mapped is another thing than what is listed.
      if (!inner || source.map) return undefined;
      return test === undefined ? inner : { code: `${inner.code}.filter((${safe(source.item.name)}) => ${test})`, record: inner.record, filtered: true };
    }
    const of = source.type && bare(source.type);
    if (source.kind !== 'name' || seen.has(source.name)) return undefined;
    seen.add(source.name);
    const value = screen.lets.find((item) => item.name.name === source.name)?.value;
    if (value) return this.enumerate(value, screen, seen);
    if (of?.kind !== 'list' || of.of.kind !== 'record') return undefined;
    const record = of.of.name;
    const data = screen.data.find((item) => item.name.name === source.name);
    if (data) {
      if (data.when || !data.path?.every((part) => typeof part === 'string') || types.data.get(source.name)!.kind === 'optional') return undefined;
      return { code: `ctx.api<${this.type(of)}>(${quote(data.path.join(''))})`, record };
    }
    return this.checked.contents.has(source.name) ? { code: `${contentName(source.name)}.all()`, record } : undefined;
  }

  private listing(screen: Screen, param: string, from: Listed, item: string, field: string, test?: string): string | undefined {
    const fields = this.checked.records.get(from.record) ?? this.checked.hidden.get(from.record)!;
    const type = fields.get(field);
    if (!type || !['Text', 'Id', 'Number', 'Email', 'Url', 'choice'].includes(type.kind)) return undefined;
    const text = (...names: string[]) => names.find((name) => fields.get(name)?.kind === 'Text');
    const title = text('title', 'name');
    const summary = text('summary', 'about');
    const date = ['date', 'createdAt', 'added', 'publishedAt'].find((name) => ['Date', 'DateTime'].includes(fields.get(name)?.kind ?? ''));
    const value = type.kind === 'Number' ? `String(${item}.${field})` : `${item}.${field}`;
    const listed = object([`params: { ${property(param)}: ${value} }`, title && `title: ${item}.${title}`, date && `date: ${item}.${date}`, summary && `summary: ${item}.${summary}`]);
    const code = `${from.code}${test ? `.filter((${item}) => ${test})` : ''}.map((${item}) => (${listed}))`;
    return `paths: ${code.includes('ctx.') ? '(ctx)' : '()'} => ${code}`;
  }

  /** A list on a page that draws every row a table has: the page grows with what visitors send. */
  private noteUnbounded(screen: Screen): void {
    for (const view of flat(screen.views)) {
      if (view.kind !== 'list') continue;
      let source: Expr = view.source;
      for (let seen = 0; seen < 9; seen++) {
        if (source.kind === 'query' && !source.limit) source = source.source;
        else if (source.kind === 'name') {
          const name: string = source.name;
          const value = screen.lets.find((item) => item.name.name === name)?.value;
          if (!value) break;
          source = value;
        } else break;
      }
      if (source.kind !== 'name') continue;
      const name: string = source.name;
      const data = screen.data.find((item) => item.name.name === name);
      if (!data || !this.everyRow(data.path!)) continue;
      this.notes.push({ file: screen.file, line: view.span.line, message: `page \`${screen.name.name}\` draws every stored row that \`${name}\` holds, however many there come to be: end the list, or the api's \`return\`, with \`limit 50\`` });
    }
  }

  /** Whether the api at `path` returns a whole table, filtered or sorted but with no `limit`. */
  private everyRow(path: (string | Expr)[]): boolean {
    const written = path.map((part) => (typeof part === 'string' ? part : '{}')).join('').split('?')[0]!;
    const api = this.checked.server.apis.find(({ decl }) => decl.method === 'GET' && decl.path.replace(/\{[^}]*\}/g, '{}') === written);
    const body = api?.decl.body ?? [];
    let value: Expr | undefined = body.flatMap((step) => (step.kind === 'return' && step.value ? [step.value] : []))[0];
    for (let seen = 0; value && seen < 9; seen++) {
      if (value.kind === 'query') {
        if (value.limit) return false;
        value = value.source;
      } else if (value.kind === 'name') {
        const name: string = value.name;
        if (this.checked.server.tables.has(name)) return true;
        value = body.flatMap((step) => (step.kind === 'let' && step.name.name === name ? [step.value] : []))[0];
      } else return false;
    }
    return false;
  }

  private sitemapPaths(screen: Screen, types: PageTypes): string | undefined {
    const paths = this.paths(screen, types);
    if ((paths && paths !== 'hidden') || !screen.params.length) return paths || undefined;
    const why = paths === 'hidden'
      ? 'a condition on what it shows reads more than the item, `now` and `today`, so what is hidden could not be told apart'
      : screen.params.length > 1
      ? 'its address has two parameters or more'
      : 'the build finds no list of its addresses. Look its item up in content with `first(... where x.slug == slug)`, or link to it from a `list` on a page without parameters';
    this.notes.push({ file: screen.file, line: screen.name.span.line, message: `the sitemap and feed leave out page \`${screen.name.name}\`: ${why}` });
    return undefined;
  }

  /**
   * From the same lookup that finds the page's item; where the page asks its api for one item, from a list on a
   * page without parameters that links here.
   */
  private paths(screen: Screen, types: PageTypes): string | 'hidden' | undefined {
    const [param, more] = screen.params.map((item) => item.name.name);
    if (!param || more || types.address.length === 0) return undefined;
    const terms = (expr: Expr | undefined): Expr[] => (!expr ? [] : expr.kind === 'binary' && expr.op === 'and' ? [...terms(expr.left), ...terms(expr.right)] : [expr]);
    for (const declaration of screen.lets) {
      const found = lookup(declaration.value, new Set([param]));
      if (!found) continue;
      // The other conditions of the lookup decide what the page shows, so they hold for what is listed too.
      const query = (declaration.value as Expr & { kind: 'first' }).source as Query;
      const others = terms(query.where).filter((term) => term !== found.test);
      const from = this.enumerate(found.source, screen);
      if (from === 'hidden' || (others.length && !from)) return 'hidden';
      if (!from) continue;
      const item = safe(found.item);
      const test = this.kept(others, found.item);
      if (test === 'hidden') return 'hidden';
      const made = this.listing(screen, param, from, item, found.field, test);
      if (made) return made;
      if (others.length) return 'hidden';
    }
    // Else from a list, on a page without parameters, that links here. One that leaves items out is believed first.
    let plain: string | undefined;
    let hidden = false;
    for (const other of this.checked.pages.values()) {
      if (other.decl.params.length) continue;
      for (const view of flat(other.decl.views)) {
        const [step] = view.action ?? [];
        if (view.kind !== 'list' || step?.kind !== 'go' || step.screen.name !== screen.name.name) continue;
        const [arg] = step.args;
        if (arg?.kind !== 'member' || arg.object.kind !== 'name' || arg.object.name !== view.source.item.name) continue;
        const from = this.enumerate(view.source.source, other.decl);
        const test = this.kept(terms(view.source.where), view.source.item.name);
        if (from === 'hidden' || test === 'hidden') {
          hidden = true;
          continue;
        }
        const made = from && this.listing(screen, param, from, safe(view.source.item.name), arg.member.name, test);
        if (!made) continue;
        if (test !== undefined || from.filtered) return made;
        plain ??= made;
      }
    }
    return hidden ? 'hidden' : plain;
  }

  /** The conditions on `item` as one test, when each reads only the item, `now` or `today`. */
  private kept(terms: Expr[], item: string): string | 'hidden' | undefined {
    if (terms.some((term) => [...namesRead(term)].some((name) => name !== item))) return 'hidden';
    const scope = new Map([[item, safe(item)]]);
    return terms.map((term) => wrap(this.js(term, scope), 4)).join(' && ') || undefined;
  }

  // Content

  private schema(type: Type): string {
    switch (type.kind) {
      case 'optional':
        return `${this.schema(type.of)}.optional()`;
      case 'choice':
        return `t.choice(${type.options.map(quote).join(', ')})`;
      case 'list':
        return `t.list(${this.schema(type.of)})`;
      case 'record':
        return `t.object(${this.shape(type.name, [])})`;
      case 'DateTime':
        return 't.dateTime()';
      case 'error':
      case 'none':
        return 't.text().optional()';
      default:
        return `t.${type.kind.toLowerCase()}()`;
    }
  }

  private shape(record: string, without: string[]): string {
    const rules = this.checked.rules.get(record);
    const fields = [...this.checked.records.get(record)!].filter(([name]) => !without.includes(name));
    return object(
      fields.map(([name, type]) => {
        const rule = rules?.get(name);
        const limits = (['min', 'max'] as const).map((side) => {
          const found = rule?.[side] && constant(rule[side].value);
          return found?.kind === 'number' ? `.${side}(${found.value})` : '';
        });
        return `${property(name)}: ${this.schema(type)}${limits.join('')}${rule?.whole ? '.whole()' : ''}`;
      }),
    );
  }

  content(name: string, info: ContentTypes): string {
    this.engine.add('content').add('type Content');
    const options = info.deep ? ', { deep: true }' : '';
    return `export const ${contentName(name)}: Content<types.${typeIdent(info.record)}> = content(join(import.meta.dirname, 'content/${name}'), ${this.shape(info.record, ['slug', 'body'])}${options});`;
  }

  // The site

  website(): string {
    const info = this.checked.site!;
    const theme = () => {
      if (!info.theme) return undefined;
      const { color, character, scheme } = info.theme;
      const made = `makeTheme(${object([`color: ${quote(color)}`, character && `character: ${quote(character)}`])})`;
      return `theme: ${scheme ? `{ ...${made}, scheme: ${quote(scheme)} }` : made}`;
    };
    const menu = info.menu.map(({ page, label }) => `{ label: ${quote(label)}, href: to.${page} }`);
    return `export const website = site(${object([
      `name: ${quote(info.name)}`,
      theme(),
      menu.length ? `menu: ${list(menu)}` : undefined,
      info.footer !== undefined && `footer: ${quote(info.footer)}`,
      info.url !== undefined && `url: ${quote(info.url)}`,
      info.still && 'still: true',
      `pages: ${list([...this.checked.pages.keys()].map(pageName))}`,
      this.checked.contents.size > 0 && `content: ${list([...this.checked.contents.keys()].map(contentName))}`,
      "...(existsSync(join(import.meta.dirname, 'files')) ? { public: join(import.meta.dirname, 'files') } : {})",
    ])});`;
  }

  /** The addresses of the pages. */
  addresses(): string {
    const entries = [...this.checked.pages.values()].map(({ decl, address, params }) => {
      const name = decl.name.name;
      if (!decl.params.length) return `${name}: '/${address.join('/')}'`;
      const given = decl.params.map((param) => `${safe(param.name.name)}: ${bare(params.get(param.name.name)!).kind === 'Number' ? 'number' : 'string'}`);
      const path = address
        .map((part) => {
          if (typeof part === 'string') return part;
          const value = safe(part.param);
          this.pure.add('urlPart');
          return part.rest ? `\${${value}.split('/').map(urlPart).join('/')}` : `\${urlPart(${value})}`;
        })
        .join('/');
      return `${name}: (${given.join(', ')}) => \`/${path}\``;
    });
    return `/** Where each page is. */\nconst to = ${object(entries)};`;
  }
}

const flat = (views: View[]): View[] => views.flatMap((view) => [view, ...flat(view.children)]);
function* everyExpr(view: View): Generator<Expr> {
  yield* viewExprs(view);
  for (const child of view.children) yield* everyExpr(child);
}

/** `notes` takes what is left out without being an error. */
export function emitSite(checked: Checked, views: ViewDecl[], screens: Screen[], notes: Note[] = []): string {
  const emitter = new SiteEmitter(checked);
  const contents = [...checked.contents].map(([name, info]) => emitter.content(name, info));
  const own = views.filter((view) => checked.surfaces.get(view.name.name)?.page).map((view) => emitter.viewFunction(view));
  const pages = screens.map((screen) => emitter.page(screen));
  notes.push(...emitter.notes);
  const drawn = [...own, ...pages, emitter.website()];
  // A site that links nowhere has no use for the addresses.
  const addresses = /(?<![\w$.])to\./.test(drawn.join('\n')) ? [emitter.addresses()] : [];
  const body = [...contents, ...addresses, ...drawn].join('\n\n');

  const imports: string[] = [];
  const node = [...(/\bexistsSync\(/.test(body) ? ["import { existsSync } from 'node:fs';"] : []), "import { join } from 'node:path';"];
  const sorted = (set: Set<string>) => [...set].sort((a, b) => a.replace('type ', '').localeCompare(b.replace('type ', ''))).join(', ');
  if (/\bmakeTheme\(/.test(body)) imports.push("import { makeTheme } from './palette.ts';");
  imports.push(`import { ${sorted(emitter.engine)} } from './runtime/site/index.ts';`);
  if (/\bt\./.test(body)) imports.push("import { t } from './runtime/index.ts';");
  if (/\btypes\./.test(body)) imports.push("import type * as types from './types.ts';");
  if (emitter.pure.size) imports.push(`import { ${sorted(emitter.pure)} } from './pure.ts';`);
  if (checked.labels) imports.push("import './choice-labels.ts';");
  if (emitter.format.size) imports.push(`import { ${sorted(emitter.format)} } from './format.ts';`);
  return `${MARKER} for the server. Do not edit.\n${node.join('\n')}\n${imports.join('\n')}\n\n${body}\n`;
}
