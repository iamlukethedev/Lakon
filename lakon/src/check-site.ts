// `site`, `content` and `page`: what a public website is made of, checked as strictly as screens are.
import type { ContentDecl, Expr, Name, Screen, SiteDecl, Statement, Step, View } from './ast.ts';
import type { Checker, ScreenTypes } from './checker.ts';
import type { ServerTypes } from './check-server.ts';
import { PAGE_VIEWS } from './parser.ts';
import { bare, typeName, type Type } from './types.ts';
import { children } from './walk.ts';

export interface ContentTypes {
  decl: ContentDecl;
  record: string;
  /** The folder of the files, from the file that declares the content, and whether folders in it are read. */
  folder: string;
  deep: boolean;
}

/** A segment of an address: a word, or the value of a parameter; `rest` takes all that follows, for folders. */
export type Segment = string | { param: string; rest: boolean };

export interface PageTypes extends ScreenTypes {
  decl: Screen;
  address: Segment[];
}

export interface SiteTypes {
  decl: SiteDecl;
  name: string;
  theme?: { color: string; character?: 'soft' | 'sharp'; scheme?: 'light' | 'dark' };
  menu: { page: string; label: string }[];
  footer?: string;
  url?: string;
  still: boolean;
}

const RESERVED_ADDRESS = /^\/(_|(files|app)(\/|$)|(robots\.txt|llms\.txt|sitemap\.xml|feed\.xml)$)/;
const SCALARS = ['Text', 'Email', 'Url', 'Number', 'Money', 'Bool', 'Date', 'DateTime', 'choice'];

/** The title of a page as the menu says it: what is written, or else the page's name in words. */
export function menuLabel(screen: Screen): string | undefined {
  if (!screen.title) {
    const spaced = screen.name.name.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
    return spaced.charAt(0) + spaced.slice(1).toLowerCase();
  }
  if (screen.title.kind !== 'string' || screen.title.parts.some((part) => typeof part !== 'string')) return undefined;
  return screen.title.parts.join('');
}

/** Content, and the fields its type has from the files themselves. Before anything reads a type. */
export function declareContents(checker: Checker): Map<string, ContentTypes> {
  const result = new Map<string, ContentTypes>();
  const { contents, tables } = checker.program;
  for (const decl of contents) {
    const { name } = decl.name;
    if (result.has(name) || tables.some((table) => table.name.name === name)) {
      checker.duplicate(decl.name, result.has(name) ? 'a `content`' : 'a table');
      continue;
    }
    const type = checker.resolve(decl.type);
    if (type.kind === 'error' || !decl.from) continue;
    if (type.kind !== 'record') {
      checker.report('bad-content', decl.type!.span, `\`content\` is a list of files of one type of yours: \`content ${name}: Guide from "${name}/*.md"\`.`);
      continue;
    }
    const { value, span } = decl.from;
    const found = /^([A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)\/(\*\*\/)?\*\.md$/.exec(value.replace(/^\.\//, ''));
    if (!found) {
      checker.report('bad-content', span, `\`from\` names Markdown files of one folder beside this file: \`"${name}/*.md"\`, or \`"${name}/**/*.md"\` for folders within it too.`);
      continue;
    }
    const fields = checker.records.get(type.name)!;
    // Every file has a name and a text, so the type has both whether it says so or not.
    if (!fields.has('slug')) fields.set('slug', { kind: 'Text' });
    if (!fields.has('body')) fields.set('body', { kind: 'Text', markdown: true });
    const at = (field: string) => checker.program.types.find((entry) => entry.name.name === type.name)?.fields.find((entry) => entry.name.name === field)?.name.span ?? decl.type!.span;
    for (const [field, of] of fields) {
      if (field === 'slug' || field === 'body') {
        if (of.kind !== 'error' && of.kind !== 'Text') checker.report('bad-content', at(field), `\`${field}\` of content is the file's ${field === 'slug' ? 'name' : 'text'}: write \`${field}: ${field === 'slug' ? 'Text' : 'Markdown'}\`.`);
        continue;
      }
      if (!storable(checker, of, 0)) {
        checker.report('bad-content', at(field), `A field at the top of a file is Text, Number, Bool, Date, a choice, a list of these, or a list of objects of these, not ${typeName(of)}.`);
      }
    }
    result.set(name, { decl, record: type.name, folder: found[1]!, deep: found[2] !== undefined });
  }
  return result;
}

function storable(checker: Checker, type: Type, depth: number): boolean {
  const of = bare(type);
  if (of.kind === 'error' || SCALARS.includes(of.kind)) return true;
  if (of.kind !== 'list' || depth) return false;
  const item = bare(of.of);
  if (item.kind === 'record') return [...checker.fieldsOf(item.name).values()].every((field) => storable(checker, field, 1));
  return item.kind === 'error' || SCALARS.includes(item.kind);
}

/** The names of the pages, with the types of their parameters. */
export function declarePages(checker: Checker): Screen[] {
  const names = new Set<string>();
  return checker.program.pages.filter((screen) => {
    const { name } = screen.name;
    if (names.has(name.toLowerCase())) {
      checker.duplicate(screen.name, 'a page');
      return false;
    }
    names.add(name.toLowerCase());
    const types: PageTypes = { decl: screen, address: [], params: new Map(), data: new Map(), states: new Map(), fields: new Map() };
    for (const param of screen.params) {
      const type = checker.resolve(param.type);
      if (type.kind !== 'error' && !['Text', 'Id', 'Number', 'choice', 'Email', 'Url'].includes(type.kind)) {
        checker.report('type-mismatch', param.type!.span, 'A page parameter is part of its address: a `Text`, `Id`, `Number` or choice, never optional.');
        types.params.set(param.name.name, { kind: 'error' });
      } else types.params.set(param.name.name, type);
    }
    checker.pages.set(name, types);
    return true;
  });
}

/** `first(x in list where x.field == param)`: what is looked up by a part of the address. */
export function lookup(value: Expr | undefined, params: ReadonlySet<string>): { source: Expr; item: string; field: string; param: string; test: Expr } | undefined {
  if (value?.kind !== 'first' || value.source.kind !== 'query') return undefined;
  const { item, source, where } = value.source;
  const terms = (expr: Expr): Expr[] => (expr.kind === 'binary' && expr.op === 'and' ? [...terms(expr.left), ...terms(expr.right)] : [expr]);
  for (const test of where ? terms(where) : []) {
    if (test.kind !== 'binary' || test.op !== '==') continue;
    for (const [one, other] of [[test.left, test.right], [test.right, test.left]] as const) {
      if (one.kind === 'member' && one.object.kind === 'name' && one.object.name === item.name && other.kind === 'name' && params.has(other.name)) {
        return { source, item: item.name, field: one.member.name, param: other.name, test };
      }
    }
  }
  return undefined;
}

/** The `{param}` that the page looks content of folders within folders up by, so it may hold `/`. */
function takesRest(checker: Checker, screen: Screen, param: string): boolean {
  const deep = (source: Expr, seen: Set<string>): boolean => {
    if (source.kind === 'query') return deep(source.source, seen);
    if (source.kind !== 'name' || seen.has(source.name)) return false;
    seen.add(source.name);
    const value = screen.lets.find((entry) => entry.name.name === source.name)?.value;
    return value ? deep(value, seen) : (checker.contents.get(source.name)?.deep ?? false);
  };
  return screen.lets.some((entry) => {
    const found = lookup(entry.value, new Set([param]));
    return found !== undefined && found.field === 'slug' && deep(found.source, new Set());
  });
}

function address(checker: Checker, screen: Screen, shapes: Map<string, string>): Segment[] | undefined {
  const { span, address: parts } = screen.page!;
  if (!parts.length) return undefined;
  const names: Name[] = [];
  const written = parts.map((part) => (typeof part === 'string' ? part : `{${names.push(part) - 1}}`)).join('');
  const bad = (message: string) => {
    checker.report('bad-address', span, message);
    return undefined;
  };
  if (!written.startsWith('/') || (written !== '/' && written.endsWith('/'))) return bad('An address starts with `/` and does not end with one: `"/guides/{slug}"`.');
  const used = new Set<string>();
  const segments: Segment[] = [];
  for (const segment of written === '/' ? [] : written.slice(1).split('/')) {
    const hole = /^\{(\d+)\}$/.exec(segment);
    if (!hole) {
      if (!/^[A-Za-z0-9_.~-]+$/.test(segment)) return bad('A part of an address is letters, digits, `-`, `_` and `.`, or one `{param}` and nothing else.');
      segments.push(segment);
      continue;
    }
    const { name, span: at } = names[Number(hole[1])]!;
    if (!screen.params.some((param) => param.name.name === name)) {
      checker.report('bad-address', at, `\`{${name}}\` is not a parameter of \`page ${screen.name.name}\`: write \`page ${screen.name.name}(${name}: Text) at "..."\`.`);
      return undefined;
    }
    if (used.has(name)) return bad(`\`{${name}}\` is in this address twice.`);
    used.add(name);
    segments.push({ param: name, rest: false });
  }
  const odd = screen.params.find((param) => param.name.name.startsWith('_'));
  if (odd) return bad(`The parameter of a page is part of its address and must start with a letter: rename \`${odd.name.name}\`.`);
  const missing = screen.params.find((param) => !used.has(param.name.name));
  if (missing) return bad(`Every parameter is in the address: add \`/{${missing.name.name}}\` to it.`);
  for (const [index, segment] of segments.entries()) {
    if (typeof segment === 'string' || !takesRest(checker, screen, segment.param)) continue;
    if (index !== segments.length - 1) return bad(`\`{${segment.param}}\` looks up content of folders within folders, so it may hold \`/\`: put it last in the address.`);
    segment.rest = true;
  }
  const full = `/${segments.map((s) => (typeof s === 'string' ? s : `{${s.param}}`)).join('/')}`;
  if (RESERVED_ADDRESS.test(full)) return bad('Addresses under `/_`, `/files` and `/app`, and `robots.txt`, `llms.txt`, `sitemap.xml` and `feed.xml`, are taken. Choose another.');
  const shape = `/${segments.map((s) => (typeof s === 'string' ? s : s.rest ? '{*}' : '{}')).join('/')}`;
  const other = shapes.get(shape);
  if (other) return bad(`\`page ${other}\` has this address already.`);
  shapes.set(shape, screen.name.name);
  return segments;
}

const stepsOf = (views: View[]): Step[] => views.flatMap((view) => [...(view.action ?? []), ...stepsOf(view.children)]);

/** What may stand in an `aside`; `row`, `column` and `use` only arrange these. */
const AT_THE_SIDE = new Set<View['kind']>(['list', 'link', 'text', 'badge', 'icon', 'section', 'row', 'column', 'use', 'broken']);

/** At most one `aside` on a page, at its top, holding what belongs at a side. */
function checkAsides(checker: Checker, pages: Screen[]): void {
  const bad = (view: View, message: string) => void checker.report('bad-view', view.span, message);
  const holds = (views: View[], seen: Set<string>): void => {
    for (const view of views) {
      if (!AT_THE_SIDE.has(view.kind)) bad(view, `An \`aside\` holds \`list\`, \`link\`, \`text\`, \`badge\`, \`icon\`, \`section\`, \`row\` and \`column\`, not \`${view.kind}\`. Put it on the page.`);
      const used = view.kind === 'use' && !seen.has(view.component.name) ? checker.viewDecls.get(view.component.name) : undefined;
      if (used) holds(used.views, new Set(seen).add(used.name.name));
      holds(view.children, seen);
    }
  };
  const nested = (views: View[]): void => {
    for (const view of views) {
      if (view.kind === 'aside') bad(view, 'An `aside` stands at the top of a page, not inside another view or in a `view`.');
      nested(view.children);
    }
  };
  for (const view of checker.viewDecls.values()) nested(view.views);
  for (const page of pages) {
    let first: View | undefined;
    for (const view of page.views) {
      nested(view.children);
      if (view.kind !== 'aside') continue;
      if (first) bad(view, `A page has one \`aside\`, and there is one at line ${first.span.line}: put both in it, each in a \`section\`.`);
      first ??= view;
      holds(view.children, new Set());
    }
  }
}

/**
 * A stored `visitor` says which rows are one person's, so no api that anyone may call, and so no page, sends it
 * out. What it was filled with is followed by field: any `add` or `set` whose value carries `visitor`.
 */
function checkVisitors(checker: Checker, server: ServerTypes): void {
  const { tables, apis, tableOf, casts } = server;
  const all = (steps: Statement[]): Statement[] => steps.flatMap((step) => [step, ...(step.kind === 'for' ? all(step.body) : []), ...(step.onFail ? all(step.onFail.steps) : [])]);
  const bodies = [...checker.program.apis, ...checker.program.flows].map((item) => all(item.body));

  /** `Record.field` for each field filled from `visitor`. */
  const filled = new Set<string>();
  const carries = (expr: Expr, from: Set<string>): boolean => {
    if (expr.kind === 'name') return expr.name === 'visitor' || from.has(expr.name);
    // A count, a sum or a comparison says nothing of who.
    if (expr.kind === 'count' || expr.kind === 'sum' || (expr.kind === 'binary' && expr.type?.kind === 'Bool')) return false;
    return children(expr).some((child) => carries(child, from));
  };
  for (const steps of bodies) {
    const from = new Set<string>();
    for (const step of steps) {
      if (step.kind === 'let' && carries(step.value, from)) from.add(step.name.name);
      if (step.kind !== 'add' && step.kind !== 'set') continue;
      const record = tables.get(tableOf.get(step) ?? '');
      for (const entry of step.kind === 'add' ? step.fields : [{ name: step.field, value: step.value }]) if (carries(entry.value, from)) filled.add(`${record}.${entry.name.name}`);
    }
  }
  if (!filled.size) return;

  const fieldsOf = (record: string) => checker.records.get(record) ?? checker.hidden.get(record);
  /** Whether a value of this type has such a field somewhere in it. */
  const holds = (type: Type | undefined, seen = new Set<string>()): string | undefined => {
    if (!type) return undefined;
    if (type.kind === 'optional' || type.kind === 'list') return holds(type.of, seen);
    if (type.kind !== 'record' || seen.has(type.name)) return undefined;
    seen.add(type.name);
    for (const [name, field] of fieldsOf(type.name) ?? []) {
      const found = filled.has(`${type.name}.${name}`) ? `${type.name}.${name}` : holds(field, seen);
      if (found) return found;
    }
    return undefined;
  };
  const first = (found: (string | undefined)[]) => found.find((item) => item !== undefined);
  /** The stored field that sending this value would give away. */
  const leaks = (expr: Expr, tainted: Map<string, string>): string | undefined => {
    const kept = casts.get(expr);
    if (kept) {
      const type = bare(expr.kind === 'as' ? expr.operand.type! : expr.type!);
      const of = type.kind === 'list' ? type.of : type;
      return of.kind === 'record' ? first(kept.map((name) => (filled.has(`${of.name}.${name}`) ? `${of.name}.${name}` : holds(fieldsOf(of.name)?.get(name))))) : undefined;
    }
    switch (expr.kind) {
      case 'count':
      case 'sum':
        return undefined;
      case 'binary':
        return expr.type?.kind === 'Bool' ? undefined : first(children(expr).map((child) => leaks(child, tainted)));
      case 'query':
        return leaks(expr.map ?? expr.source, tainted);
      case 'first':
        return leaks(expr.source, tainted);
      case 'member': {
        const object = expr.object.type && bare(expr.object.type);
        if (object?.kind === 'record' && filled.has(`${object.name}.${expr.member.name}`)) return `${object.name}.${expr.member.name}`;
        return holds(expr.type);
      }
      case 'name':
        return tainted.get(expr.name) ?? holds(expr.type);
      case 'cond':
        return leaks(expr.then, tainted) ?? leaks(expr.otherwise, tainted);
      default:
        return first(children(expr).map((child) => leaks(child, tainted))) ?? holds(expr.type);
    }
  };
  for (const { decl, allow } of apis) {
    if (!allow.includes('anyone')) continue;
    const tainted = new Map<string, string>();
    for (const step of all(decl.body)) {
      if (step.kind === 'let') {
        const found = leaks(step.value, tainted);
        if (found) tainted.set(step.name.name, found);
      }
      if (step.kind !== 'return') continue;
      for (const value of [step.value, ...(step.fields ?? []).map((entry) => entry.value)]) {
        const found = value && leaks(value, tainted);
        if (found) checker.report('bad-api', value.span, `This sends \`${found}\`, which holds \`visitor\`, to anyone who calls: it would show which rows are one person's. Return the other fields only, as in \`return rows as PublicRow\`.`);
      }
    }
  }
}

/** The addresses, the `site` line by line, and what a page may not do. After the pages have been read. */
export function checkSite(checker: Checker, pages: Screen[], server: ServerTypes): SiteTypes | undefined {
  const { sites, contents, apis, brokenApi } = checker.program;
  const [decl, ...others] = sites;
  for (const other of others) checker.report('duplicate-name', other.span, `A project has one \`site\`, and there is already one at ${decl!.span.file}:${decl!.span.line}.`);
  if (!decl) {
    const stray = pages[0]?.name.span ?? contents[0]?.name.span;
    if (stray) checker.report('bad-site', stray, 'Pages and content belong to a site: add `site "Name"`, on a line of its own.');
    return undefined;
  }

  const shapes = new Map<string, string>();
  for (const screen of pages) {
    const segments = address(checker, screen, shapes);
    if (segments) checker.pages.get(screen.name.name)!.address = segments;
    const asks = screen.data.length > 0 || stepsOf(screen.views).some((step) => step.kind === 'request');
    if (asks && !apis.length && !brokenApi) checker.report('no-api', screen.name.span, `\`page ${screen.name.name}\` loads or sends, which an \`api\` of this project answers: write one with \`allow anyone\`.`);
  }
  // A line that could not be read may be the page itself.
  const unread = checker.diagnostics.list.some((found) => found.code === 'unknown-keyword');
  if (!decl.broken && !unread && !pages.some((screen) => screen.page!.address.join('') === '/')) {
    checker.report('bad-site', decl.span, 'A site starts at `/`: add `page Home at "/"`.');
  }

  checkAsides(checker, pages);
  checkVisitors(checker, server);

  const result: SiteTypes = { decl, name: decl.name, menu: [], still: decl.still !== undefined };
  if (decl.url) {
    const { span, text } = decl.url;
    // The same rule as the server's when it starts (server/site/serve.ts).
    if (/^https?:\/\/[^\s\p{Cc}/?#@\\"'<>%]+\/?$/u.test(text) && URL.canParse(text)) result.url = text;
    else checker.report('bad-site', span, `\`url\` is the site's origin, such as \`url "https://example.com"\`: the address people use, with no path.`);
  }
  if (decl.footer) result.footer = decl.footer.text;
  if (decl.theme) {
    const { color, character, scheme } = decl.theme;
    if (!/^#([0-9a-f]{3}){1,2}$/i.test(color.value)) checker.report('bad-site', color.span, `\`"${color.value}"\` is not a colour. Write \`#\` and six hex digits, such as \`theme "#0f766e"\`.`);
    else {
      result.theme = { color: color.value.toLowerCase() };
      if (character) result.theme.character = character.name as 'soft' | 'sharp';
      if (scheme) result.theme.scheme = scheme.name as 'light' | 'dark';
    }
  }
  const seen = new Set<string>();
  for (const { name, span } of decl.menu?.pages ?? []) {
    const page = pages.find((screen) => screen.name.name === name);
    if (!page) {
      checker.diagnostics.unknown('unknown-screen', span, `There is no page \`${name}\`.`, name, pages.map((screen) => screen.name.name));
      continue;
    }
    if (seen.has(name)) checker.report('duplicate-name', span, `\`${name}\` is in the menu already.`);
    seen.add(name);
    if (page.params.length) {
      checker.report('bad-site', span, `\`${name}\` takes parameters, so the menu cannot link to it. Name a page without any, such as the list of them.`);
      continue;
    }
    const label = menuLabel(page);
    if (label === undefined) checker.report('bad-site', span, `The menu shows the page's title, and the title of \`${name}\` depends on data. Write \`title "..."\` as plain text there.`);
    else result.menu.push({ page: name, label });
  }
  return result;
}

/** What to write on a page instead of what only a screen has. */
export const NOT_ON_PAGE: Partial<Record<View['kind'], string>> = {
  date: 'A page has no `date`: its `state` is kept in the address and holds Text, Number, Bool or a choice. To ask for a date, use a `field` of type `Date` in a `form`.',
  pick: 'A page has no `pick`. For a filter write `select name "Label" from unique(...)` with a `Text?` state; in a `form`, `field x: Id "Label" from c in list: c.name`.',
  tick: 'A page has no `tick`. Ask with `field` lines in a `form`.',
};

/** What to write on a screen instead of what only a page has. */
export const NOT_ON_SCREEN: Partial<Record<(typeof PAGE_VIEWS)[number], string>> = {
  aside: 'Write the views in the screen; its tabs are its way round.',
  markdown: 'Show the text with `text`.',
  contents: 'Leave it out.',
  link: 'Write `button "Label" -> go Screen`.',
  quote: 'Write `text`.',
  code: 'Write `text`.',
};

/** What a button, form, link or row of a page may do when pressed. */
export function pageAction(checker: Checker, view: View, replies: (expr: Expr) => boolean): void {
  const steps = view.action!;
  const goes = steps.filter((step) => step.kind === 'go' || step.kind === 'open');
  const bad = (step: Step, message: string) => void checker.report('bad-action', step.span, message);
  if (view.kind === 'list' || view.kind === 'link' || view.kind === 'section') {
    if (steps.length !== 1 || goes.length !== 1) {
      const what = view.kind === 'list' ? 'An item of a list' : view.kind === 'link' ? 'A `link`' : 'A `section`';
      bad(steps[0]!, `${what} on a page only links: \`-> go Page(...)\` or \`-> open "https://..."\`.${view.kind === 'list' ? ' For anything else put a `button` in the item.' : ''}`);
    }
    return;
  }
  let sent = false;
  let gone = false;
  for (const step of steps) {
    if (gone) bad(step, 'Nothing comes after `go` or `open`.');
    switch (step.kind) {
      case 'request':
        if (sent) bad(step, 'A button or form of a page sends one request.');
        if (step.method === 'GET') bad(step, 'A page loads with `data`; a button sends `POST`, `PUT`, `PATCH` or `DELETE`.');
        sent = true;
        break;
      case 'confirm':
        if (sent) bad(step, '`confirm` comes before the request it asks about.');
        if (step.yes) bad(step, `The browser asks a page's question with its own buttons: take \`${checker.written(step.yes.span)} ${checker.written(step.no!.span)}\` out, and say what will happen in the question.`);
        break;
      case 'toast':
        if (!sent) bad(step, '`toast` on a page follows a request: it stays beside what was sent.');
        break;
      case 'go':
      case 'open':
        gone = true;
        if (sent && step.kind === 'go' && step.args.some(replies)) bad(step, 'A page cannot go to an address made from the reply. Go to a page without parameters, or show the reply in the `toast`.');
        break;
      case 'refresh':
        break;
      default:
        bad(step, `A page has no \`${step.kind}\`: it does \`go\`, \`open\`, \`confirm\`, a request and \`toast\`.${step.kind === 'set' ? ' Its `state` is changed by `search`, `select` and `toggle`.' : ''}`);
    }
  }
  if (view.kind === 'form' && !sent) bad(steps[0]!, 'A form of a page sends its fields: `form "Label" -> POST /path`.');
}
