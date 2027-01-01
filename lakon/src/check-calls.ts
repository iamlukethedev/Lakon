// Screens against APIs: every request has to be one the server answers, with what it takes and gives.
import type { Field, ApiDecl, Expr, Only, Screen, Statement, Step, View } from './ast.ts';
import type { UsersTypes } from './check-app.ts';
import type { Checker } from './checker.ts';
import type { ApiTypes, InputTypes, ServerTypes } from './check-server.ts';
import { closest, type Span } from './diagnostics.ts';
import { mentioned, namesRead } from './walk.ts';
import { guaranteedCreation, spreadIn } from './check-server.ts';
import { bare, category, typeName, type Type } from './types.ts';

/** A value a screen sends. */
export interface Sent {
  name: string;
  type: Type;
  span: Span;
  /** As written, where it is not a form's field sent by itself. */
  value?: Expr | undefined;
  /** May arrive as `none`. */
  none: boolean;
  /** May be left out, because it is hidden. */
  absent: boolean;
  field?: boolean;
  /** Text written in the source, which the server checks as it is. */
  literal?: boolean;
  /** A non-editable, nonblank string constant in a form. */
  fixedText?: string | undefined;
  /** The `rows` of a form, sent as they are: they hold no field the input's type lacks. */
  rows?: boolean;
  /** Written out from a `...`: left out where the api does not take it. */
  spread?: boolean;
  /** The form field of those rows. */
  /** The form field this stands for, written `field ?? ""`. */
  emptied?: string;
  form?: Field | undefined;
  /** The item name of `rows ... from`. */
  each?: string;
  eachIds?: string[];
  /** A written text of nothing but spaces. */
  blank?: boolean;
  /** The rules of the form field it comes from. */
  rules?: { unseen?: boolean; required: boolean; min?: Expr | undefined; max?: Expr | undefined; whole?: boolean } | undefined;
}

export interface Call {
  method: string;
  /** Of a form: its step, told which fields go in the address and so not in the body. */
  step?: (Step & { kind: 'request' }) | undefined;
  path: (string | Expr)[];
  span: Span;
  body?: Sent[] | undefined;
  /** The type the reply must fill, with the name of what it is loaded into. */
  want?: Type;
  what?: string;
  /** Set for a `data` load: the screen that cannot open without it. */
  screen?: string;
  /** The screen it is made from. */
  from: string;
  /** Made from a page, which nobody is signed in to. */
  page?: boolean;
  /** A page's load of what its address names: without it the page is "not found", so the reply is there. */
  found?: boolean | undefined;
}

const HOLE = '\u0000';

interface Target {
  segments: string[];
  query: string[];
  holes: Expr[];
  shown: string;
}

function target(path: (string | Expr)[]): Target {
  const holes: Expr[] = [];
  const text = path.map((part) => (typeof part === 'string' ? part : `${HOLE}${holes.push(part) - 1}${HOLE}`)).join('');
  const mark = text.indexOf('?');
  const before = mark < 0 ? text : text.slice(0, mark);
  const shown = path.map((part) => (typeof part === 'string' ? part : `{${source(part)}}`)).join('');
  return { segments: before.split('/').slice(1), query: mark < 0 ? [] : text.slice(mark + 1).split('&').filter(Boolean), holes, shown };
}

const source = (expr: Expr): string => (expr.kind === 'name' ? expr.name : expr.kind === 'member' ? `${source(expr.object)}.${expr.member.name}` : '...');

const isParam = (segment: string) => segment.startsWith('{');
const segmentsOf = (api: ApiDecl) => api.path.split('/').slice(1);
const shape = (path: string) => path.replace(/\{[^}]*\}/g, '{}');

const matches = (api: ApiDecl, segments: string[]): boolean => {
  const own = segmentsOf(api);
  return own.length === segments.length && own.every((part, i) => (isParam(part) ? segments[i] !== '' : part === segments[i]));
};

/** As the runtime chooses: a literal segment beats a value, leftmost first. */
const bySpecificity = (a: ApiTypes, b: ApiTypes): number => {
  const [x, y] = [segmentsOf(a.decl), segmentsOf(b.decl)];
  for (let i = 0; i < x.length; i++) {
    const difference = Number(isParam(x[i]!)) - Number(isParam(y[i]!));
    if (difference) return difference;
  }
  return 0;
};

const where = (api: ApiDecl) => `\`api ${api.method} ${api.path}\` (${api.file}:${api.span.line})`;

export function checkCalls(checker: Checker, server: ServerTypes): void {
  if (!checker.program.apis.length && !checker.program.brokenApi) {
    const tabs = checker.program.apps[0]?.tabs;
    if (tabs && (tabs.conditions || tabs.screens.length > 5) && typeof checker.signIn === 'object') checkRoles(checker, server, checker.signIn.roles);
    return;
  }
  for (const call of checker.calls) checkCall(checker, server, call);
  // What follows is about who is signed in, which no page is.
  checker.calls = checker.calls.filter((call) => !call.page);
  if (typeof checker.signIn === 'object') {
    checkOpens(checker, server, checker.signIn.roles);
    checkRoles(checker, server, checker.signIn.roles);
    checkPublic(checker, server);
  }
}

/** A public screen is used by someone who has not signed in. */
function checkPublic(checker: Checker, server: ServerTypes): void {
  for (const call of checker.calls) {
    if (!checker.publicScreens.has(call.from)) continue;
    const api = apiFor(server, call);
    if (!api || !api.allow.length || api.allow.includes('anyone')) continue;
    checker.report('no-role', call.span, `\`${call.from}\` is public, so it may only call APIs that \`allow anyone\`; ${where(api.decl)} does not.`);
  }
}

/** Whether `condition` can hold for a caller of `role`; `undefined` when that depends on something else. */
/** `opened`: the parameters that hold nothing, as when a screen is a tab and was opened from the bar. */
function holds(condition: Expr, role: string, screen: Pick<Screen, 'lets'> & { opened?: ReadonlySet<string> }, seen: ReadonlySet<string> = new Set()): boolean | undefined {
  const of = (part: Expr) => holds(part, role, screen, seen);
  const isRole = (expr: Expr) => expr.kind === 'member' && expr.member.name === 'role' && expr.object.kind === 'name' && expr.object.name === 'user';
  if (condition.kind === 'not') {
    const value = of(condition.operand);
    return value === undefined ? undefined : !value;
  }
  if (condition.kind === 'name') {
    const value = screen.lets.find((entry) => entry.name.name === condition.name)?.value;
    return value && !seen.has(condition.name) ? holds(value, role, screen, new Set([...seen, condition.name])) : undefined;
  }
  if (condition.kind !== 'binary') return undefined;
  const { op, left, right } = condition;
  if (op === 'and' || op === 'or') {
    const [a, b, decides] = [of(left), of(right), op === 'or'];
    if (a === decides || b === decides) return decides;
    return a === undefined || b === undefined ? undefined : !decides;
  }
  if ((op === '==' || op === '!=') && screen.opened) {
    const isNone = (expr: Expr) => expr.kind === 'name' && expr.name === 'none' && expr.ref !== 'var';
    const other = isNone(right) ? left : isNone(left) ? right : undefined;
    if (other?.kind === 'name' && screen.opened.has(other.name)) return op === '==';
  }
  if ((op === '==' || op === '!=') && (isRole(left) || isRole(right))) {
    const other = isRole(left) ? right : left;
    return other.kind === 'name' && other.ref === 'choice' ? (other.name === role) === (op === '==') : undefined;
  }
  if (op === 'in' && isRole(left) && right.kind === 'list' && right.items.every((item) => item.kind === 'name')) {
    return right.items.some((item) => item.kind === 'name' && item.name === role);
  }
  return undefined;
}

/** Every `when` that must hold for `data` to load: its own, and those of the `data` it is made from. */
function conditionsOf(screen: Screen, data: Screen['data'][number]): Expr[] {
  const read = mentioned([data.path, data.when]);
  const above = screen.data.slice(0, screen.data.indexOf(data)).filter((entry) => read.has(entry.name.name));
  return [...(data.when ? [data.when] : []), ...above.flatMap((entry) => conditionsOf(screen, entry))];
}

/** A `data` of a screen with the API that answers it. */
interface Load {
  call: Call;
  data: Screen['data'][number];
  api: ApiTypes;
}

/**
 * A screen loads all its `data` to open. Which tabs each role sees, and whether someone who can get to a
 * screen may read everything it loads for them.
 */
function checkRoles(checker: Checker, server: ServerTypes, roles: string[]): void {
  const app = checker.app;
  if (!app) return;
  const screens = new Map(checker.program.screens.map((screen) => [screen.name.name, screen]));
  const loads = new Map<string, Load[]>();
  for (const call of checker.calls) {
    const api = call.screen === undefined ? undefined : apiFor(server, call);
    const data = screens.get(call.screen!)?.data.find((entry) => entry.name.name === call.what);
    // An `allow` that is missing or misspelt has been reported where it is.
    if (!api || !data || !api.allow.length || api.allow.some((role) => !open(role) && !roles.includes(role))) continue;
    loads.set(call.screen!, [...(loads.get(call.screen!) ?? []), { call, data, api }]);
  }
  const may = (api: ApiTypes, role: string) => api.allow.some(open) || api.allow.includes(role);
  const loadsFor = (screen: string, data: Screen['data'][number], role: string) =>
    conditionsOf(screens.get(screen)!, data).every((condition) => holds(condition, role, screens.get(screen)!) !== false);
  const asks = (screen: string, role: string) => (loads.get(screen) ?? []).filter(({ data }) => loadsFor(screen, data, role));

  const there = new Map<string, Set<string>>();
  const arrive = (screen: string, who: string[]) => {
    const found = there.get(screen) ?? new Set<string>();
    there.set(screen, found);
    const fresh = who.filter((role) => !found.has(role));
    for (const role of fresh) found.add(role);
    if (fresh.length) leave(screen, fresh);
  };
  /** Where `go` takes those of `who` who are shown the view it is on. */
  const leave = (name: string, who: string[]) => {
    const screen = screens.get(name);
    if (!screen) return;
    const walk = (views: View[], shown: string[], owner: Pick<Screen, 'lets'> = screen, inside = new Set<string>()) => {
      for (const view of views) {
        const conditions = view.when ? [view.when] : [];
        // Nor does anyone tap an item of a list that they may not load.
        const used = view.kind === 'use' ? checker.viewDecls.get(view.component.name) : undefined;
        const read = view.kind === 'list' ? mentioned(view.source) : used && view.kind === 'use' ? mentioned(view.props) : new Set<string>();
        const here = shown.filter(
          (role) => conditions.every((condition) => holds(condition, role, owner) !== false) && (loads.get(name) ?? []).every(({ data, api }) => !read.has(data.name.name) || may(api, role)),
        );
        if (!here.length) continue;
        let acting = view.tap ? here.filter((role) => holds(view.tap!, role, owner) !== false) : here;
        for (const step of view.action ?? []) {
          if (step.kind === 'go' && acting.length) {
            // A public tab can be visited by any role. Registration starts a new session.
            const prior = step.afterRegistration && view.action?.findLast(action => action.kind === 'request');
            const api = prior && prior.kind === 'request' ? apiFor(server, prior) : undefined;
            const role = api?.register && registeredRole(api.decl, checker.signIn as UsersTypes);
            arrive(step.screen.name, role ? [role] : acting);
          }
          // After a request that changes the caller's own role, they go on as what it made them.
          const api = step.kind === 'request' && acting.length ? apiFor(server, step) : undefined;
          const becomes = api && ownRole(api.decl, checker.signIn as UsersTypes);
          if (becomes) {
            acting = becomes;
            if (view.action!.some((later) => later.kind === 'go')) app.rolesMove = true;
          }
        }
        walk(view.children, here, owner, inside);
        if (used && !inside.has(used.name.name)) walk(used.views, here, used, new Set([...inside, used.name.name]));
      }
    };
    walk(screen.views, who);
  };

  if (app.home && !app.tabs) {
    for (const role of roles) arrive(app.roleHomes?.get(role) ?? app.home, [role]);
    if (app.roleHomes && server.apis.some((api) => setsRole(api.decl.body, checker.signIn as UsersTypes))) app.rolesMove = true;
  }
  // Said after what is wrong with the screens themselves, which is usually why.
  let unseen: string[] = [];
  if (app.tabs) {
    // A tab is hidden from a role that may not read all of what it would load.
    const atStart = (tab: string, role: string) => {
      const screen = screens.get(tab);
      if (!screen) return [];
      const opened = { lets: screen.lets, opened: new Set(screen.params.map((param) => param.name.name)) };
      return asks(tab, role).filter(({ data }) => conditionsOf(screen, data).every((condition) => holds(condition, role, opened) !== false));
    };
    // And from one that may read nothing of what it could ever load.
    const conditions = checker.program.apps[0]!.tabs!.conditions ?? [];
    const seen = app.tabs.map((tab) => {
      const gate = conditions.find(c => c.screen.name === tab);
      const allowed = roles.filter(role => !gate || gate.roles.some(r => role === r.name) !== gate.exclude);
      const visible = allowed.filter(role => atStart(tab, role).every(({ api }) => may(api, role)) && (!asks(tab, role).length || asks(tab, role).some(({ api }) => may(api, role))));
      if (gate && !visible.length && gate.roles.every(r => roles.includes(r.name))) {
        checker.report('no-role', gate.screen.span, `No role can see the \`${tab}\` tab. Check its data permissions and remove the condition by writing \`${tab}\` in the tabs list.`);
      }
      return visible;
    });
    if (app.tabs.length > 5) {
      const crowded = roles.find(role => seen.filter(allowed => allowed.includes(role)).length > 5);
      if (crowded) {
        const visible = app.tabs.filter((_, i) => seen[i]!.includes(crowded));
        checker.report('bad-app', checker.program.apps[0]!.tabs!.span,
          `The \`${crowded}\` role sees ${visible.length} tabs. Keep at most five. Move the link to \`${visible[5]}\` inside a screen with \`button "${visible[5]}" when user.role == ${crowded} -> go ${visible[5]}\`.`);
      }
    }
    app.tabRoles = Object.fromEntries(app.tabs.flatMap((tab, index) => (seen[index]!.length < roles.length ? [[tab, seen[index]!]] : [])));
    for (const [from, target] of app.guestRedirects ?? []) {
      if (Object.hasOwn(app.tabRoles, target)) {
        const at = checker.program.apps[0]!.public!.screens.find(page => page.name === from)!;
        checker.report('no-role', at.span, `The \`${target}\` tab is hidden from some roles. Write \`${from} guest\` to use each role's home, or choose a tab everyone can open.`);
      }
    }
    const home = checker.program.apps[0]!.home;
    if (home && app.home) {
      const allowed = seen[app.tabs.indexOf(app.home)];
      const hidden = roles.filter(role => !app.roleHomes?.has(role) && allowed && !allowed.includes(role));
      if (hidden.length) checker.report('no-role', home.screen.span, `The \`${app.home}\` tab is hidden from ${hidden.join(' and ')}. Write \`home ${app.tabs[0]}\` to start on the first visible tab.`);
    }
    for (const { role, screen } of home?.overrides ?? []) {
      const allowed = app.tabRoles[screen.name];
      if (app.roleHomes?.get(role.name) === screen.name && allowed && !allowed.includes(role.name)) {
        checker.report('no-role', screen.span, `The \`${screen.name}\` tab is hidden from \`${role.name}\`. Remove \`${role.name}: ${screen.name}\` from the home line.`);
      }
    }
    unseen = roles.filter((role) => seen.every((allowed) => !allowed.includes(role)));
    // A tab that nobody would see is a mistake: those who may read some of it are told what to write.
    app.tabs.forEach((tab, index) => arrive(tab, seen[index]!.length ? seen[index]! : roles.filter((role) => asks(tab, role).some(({ api }) => may(api, role)))));
    const span = checker.program.apps[0]!.tabs!.span;
    for (const [tab, allowed] of Object.entries(app.tabRoles)) {
      if (!allowed.length) continue;
      const rest = roles.filter((role) => !allowed.includes(role));
      checker.notes.push({ file: span.file, line: span.line, message: `the \`${tab}\` tab is shown to ${allowed.join(', ')}, and hidden from ${rest.join(', ')}${conditions.some(c => c.screen.name === tab) ? '' : ', who may not read all its `data`'}` });
    }
    // Who has been told of them changes what is shown, so the app asks again who they are after it writes.
    const moves = server.apis.some((api) => setsRole(api.decl.body, checker.signIn as UsersTypes));
    if (moves && (app.roleHomes || Object.keys(app.tabRoles).length)) app.rolesMove = true;
  }

  for (const [name, found] of there) {
    const wrong = (loads.get(name) ?? []).flatMap(({ call, data, api }) => {
      const without = roles.filter((role) => found.has(role) && !may(api, role) && loadsFor(name, data, role));
      // A request that is wrong in itself is said once; so is a screen that nobody can open.
      const said = checker.diagnostics.list.some((entry) => (entry.line === call.span.line && entry.file === call.span.file) || entry.message.startsWith(`No role can open \`${name}\``));
      return !without.length || said ? [] : [{ call, data, api, without, allowed: roles.filter((role) => api.allow.includes(role)) }];
    });
    if (!wrong.length) continue;
    // Everything to write for this screen, at once: each line as it should read.
    const lines = wrong.map(({ call, data, allowed }) => {
      const condition = allowed.map((role) => `user.role == ${role}`).join(' or ');
      const whole = checker.lines.get(call.span.file)![call.span.line - 1]!.replace(/\s+#(?=(?:[^"]*"[^"]*")*[^"]*$).*$/, '').trimEnd();
      const had = data.when ? whole.indexOf(' when ') + ' when '.length : 0;
      const old = whole.slice(had);
      const [from, text] = had
        ? [had, `${/\bor\b/.test(old) ? `(${old})` : old} and ${allowed.length > 1 ? `(${condition})` : condition}`]
        : [whole.length, ` when ${condition}`];
      return { fix: { line: call.span.line, column: from + 1, length: whole.length - from, replacement: text }, now: `${whole.slice(0, from)}${text}`.trim() };
    });
    const who = roles.filter((role) => wrong.some((entry) => entry.without.includes(role)));
    const not = wrong.map(({ api, allowed }) => `\`${api.decl.method} ${api.decl.path}\` (${allowed.join(', ')} only)`);
    const read = wrong.map(({ call }) => `\`${call.what}\``);
    checker.report(
      'no-role',
      wrong[0]!.call.span,
      `Someone who is ${who.join(' or ')} can open \`${name}\`, but may not read ${listed(not)}. Write ${listed(lines.map((line) => `\`${line.now}\``))}, and show what reads ${listed(read)} under the same \`when\`.`,
      { fix: lines.map((line) => line.fix), safe: false },
    );
  }
  // No api is to be opened to more roles for this: a tab of its own is what such a role needs.
  if (unseen.length && !checker.diagnostics.list.some((entry) => entry.code === 'no-role')) {
    const tabs = checker.program.apps[0]!.tabs!;
    if (tabs.conditions) {
      checker.report('no-role', tabs.span, `A ${unseen.join(' or ')} would see no tab. Include a screen that role can open, as in \`tabs Welcome, Desk when user.role == ${roles[0]}\`.`);
      return;
    }
    checker.report('no-role', tabs.span, `A ${unseen.join(' or ')} would see no tab: every tab loads \`data\` that role may not read. Add a tab for that role, or load such \`data\` only \`when\` the role may.`);
  }
}

const listed = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts.join(''));

/* Only a guaranteed account creation with an unchanged literal role is conclusive. */
function registeredRole(api: ApiDecl, users: UsersTypes): string | undefined {
  let role: string | undefined;
  for (const step of api.body) {
    // Updating counters in a loop leaves the newly created account's role intact.
    if (step.kind === 'for' && step.body.every(item => item.kind === 'set' && item.field.name !== 'role')) continue;
    if (step.kind === 'run' || step.kind === 'for' || (step.kind === 'set' && step.field.name === 'role')) return;
    if (step.kind === 'return' && !role) return;
    if (step.kind !== 'add' || !personIn(step, users)) continue;
    if (!guaranteedCreation(api, step) || role) return;
    const value = step.fields.find(field => field.name.name === 'role')?.value;
    if (value?.kind !== 'name' || value.ref !== 'choice') return;
    role = value.name;
  }
  return role;
}

/** Whether these steps set the `role` of an item of the table of users. */
function setsRole(body: Statement[], users: UsersTypes, theirs = new Set<string>()): boolean {
  return body.some((statement) => {
    const person = personIn(statement, users);
    if (person) theirs.add(person);
    if (statement.kind === 'for') return setsRole(statement.body, users, theirs);
    return statement.kind === 'set' && statement.field.name === 'role' && theirs.has(statement.target.name);
  });
}

/** The name this step gives an item of the table of users, if it does. */
function personIn(statement: Statement, users: UsersTypes): string | undefined {
  if (statement.kind === 'load' || statement.kind === 'add') return statement.type?.kind === 'named' && statement.type.name === users.record ? statement.name.name : undefined;
  if (statement.kind === 'let') return mentioned(statement.value).has(users.table) ? statement.name.name : undefined;
  if (statement.kind === 'for') return mentioned(statement.query).has(users.table) ? statement.query.item.name : undefined;
  return undefined;
}

/**
 * The roles this api can make the caller, when it sets the `role` of the item of the table of users that is
 * them: none where it is not a word written there. `undefined` when it leaves their role alone.
 */
function ownRole(api: ApiDecl, users: UsersTypes): string[] | undefined {
  const mine = new Set<string>();
  let found: string[] | undefined;
  const walk = (body: Statement[]) => {
    for (const statement of body) {
      const source = statement.kind === 'load' ? statement.id : statement.kind === 'let' ? statement.value : statement.kind === 'for' ? statement.query : undefined;
      const person = personIn(statement, users);
      if (person && source && mentioned(source).has('user')) mine.add(person);
      if (statement.kind === 'for') walk(statement.body);
      if (statement.kind === 'set' && statement.field.name === 'role' && mine.has(statement.target.name)) {
        const word = statement.value.kind === 'name' && statement.value.ref === 'choice' ? statement.value.name : undefined;
        found = word ? [...new Set([...(found ?? []), word])] : (found ?? []);
      }
    }
  };
  walk(api.body);
  return found;
}

export const apiFor = (server: ServerTypes, call: Pick<Call, 'method' | 'path'>): ApiTypes | undefined => {
  const { segments } = target(call.path);
  return server.apis.filter((api) => api.decl.method === call.method && matches(api.decl, segments)).sort(bySpecificity)[0];
};

const open = (role: string) => role === 'anyone' || role === 'signedIn';

/** A screen loads all its `data` to open, so one role has to be allowed every one of those calls. */
function checkOpens(checker: Checker, server: ServerTypes, roles: string[]): void {
  const screens = new Map<string, { roles: string[]; asked: ApiTypes[] }>();
  for (const call of checker.calls) {
    const screen = checker.program.screens.find((entry) => entry.name.name === call.screen);
    const conditional = screen?.data.some((data) => data.name.name === call.what && conditionsOf(screen, data).length);
    const api = call.screen === undefined || conditional ? undefined : apiFor(server, call);
    // An `allow` that is missing or misspelt has been reported where it is.
    if (!api || !api.allow.length || api.allow.some((role) => !open(role) && !roles.includes(role))) continue;
    const found = screens.get(call.screen!) ?? { roles, asked: [] };
    screens.set(call.screen!, found);
    if (!found.roles.length) continue;
    found.roles = found.roles.filter((role) => api.allow.some(open) || api.allow.includes(role));
    found.asked.push(api);
    if (found.roles.length) continue;
    const who = found.asked.map((entry) => `\`${entry.decl.method} ${entry.decl.path}\` allows only ${entry.allow.join(', ')}`);
    checker.report('no-role', call.span, `No role can open \`${call.screen}\`, which loads all its \`data\`: ${who.join(' and ')}.`);
  }
}

function checkCall(checker: Checker, server: ServerTypes, call: Call): void {
  const wanted = target(call.path);
  const found = server.apis.filter((api) => matches(api.decl, wanted.segments)).sort(bySpecificity);
  const api = found.find((entry) => entry.decl.method === call.method);
  if (!api) {
    if (checker.program.brokenApi) return;
    if (found.length) {
      const methods = [...new Set(found.map((entry) => entry.decl.method))];
      checker.report('wrong-method', call.span, `There is no \`api ${call.method} ${found[0]!.decl.path}\`, only ${found.map((entry) => where(entry.decl)).join(', ')}.`, {
        expected: methods,
      });
    } else noApi(checker, server, call, wanted);
    return;
  }
  const info = `${where(api.decl)}`;
  wanted.segments.forEach((segment, index) => {
    if (!isParam(segmentsOf(api.decl)[index]!)) return;
    for (const [, hole] of segment.matchAll(/\u0000(\d+)\u0000/g)) {
      const expr = wanted.holes[Number(hole)]!;
      const type = expr.type;
      if (type && type.kind !== 'error' && !['text', 'number', 'choice'].includes(category(type))) {
        checker.report('api-mismatch', expr.span, `The path value of ${info} is an Id, not a ${typeName(type)}.`);
      }
    }
  });
  if (call.page && api.allow.length && !api.allow.includes('anyone')) {
    checker.report('no-role', call.span, `A page is for everyone, so it may only call APIs that \`allow anyone\`; ${info} does not.`);
  }
  if (call.page && call.method === 'GET' && api.visitor) {
    checker.report('api-mismatch', call.span, `A page is drawn once for everyone, so what it loads cannot depend on \`visitor\`, which ${info} reads.`);
  }
  if (!api.decl.broken) checkInputs(checker, api, call, wanted, info);
  if (call.want && call.want.kind !== 'error') checkReply(checker, api, call, info);
}

function noApi(checker: Checker, server: ServerTypes, call: Call, wanted: Target): void {
  const mine = wanted.segments.map((segment) => (segment.includes(HOLE) ? '{}' : segment)).join('/');
  const options = server.apis.map((entry) => ({ entry, text: shape(entry.decl.path).slice(1) }));
  const same = options.filter(({ entry }) => entry.decl.method === call.method);
  const near = closest(mine, (same.length ? same : options).map(({ text }) => text)).suggestion;
  const best =
    (same.length ? same : options).find(({ text }) => text === near || text === mine) ??
    same.find(({ text }) => text.split('/')[0] === mine.split('/')[0]);
  const suggestion = best && `${best.entry.decl.method} ${best.entry.decl.path}`;
  checker.report(
    'no-api',
    call.span,
    `No api matches \`${call.method} ${wanted.shown}\`.${best ? ` The closest is ${where(best.entry.decl)}.` : ''}`,
    { expected: server.apis.map((entry) => `${entry.decl.method} ${entry.decl.path}`), suggestion },
  );
}

function checkInputs(checker: Checker, api: ApiTypes, call: Call, wanted: Target, info: string): void {
  const fromQuery = call.method === 'GET' || call.method === 'DELETE';
  const names = [...api.inputs.keys()];
  const described = (name: string) => {
    const input = api.inputs.get(name)!;
    return `\`input ${name}: ${typeName(input.type)}\``;
  };
  // An input already named by a "did you mean" is not reported as missing as well.
  const meant = new Set<string>();
  const unknown = (name: string, span: Span) => {
    const { suggestion } = closest(name, names);
    if (suggestion) meant.add(suggestion);
    checker.report(
      'unknown-input',
      span,
      `${info} takes no \`${name}\`.${suggestion ? ` Did you mean \`${suggestion}\`?` : names.length ? ` It takes ${names.map(described).join(', ')}.` : ''}`,
      { expected: names, suggestion },
    );
  };

  // What the api can do without: a button of a form asks for none of it.
  const spare = (value: Expr, name: string) => {
    if (call.step && api.inputs.get(name) && !api.inputs.get(name)!.required) (call.step.optional ??= new Set()).add(value);
  };
  for (const part of call.step?.body ?? []) spare(part.value, part.name.name);
  for (const pair of wanted.query) {
    const [, name, hole] = /^([^=]*)=\u0000(\d+)\u0000$/.exec(pair) ?? [];
    if (hole) spare(wanted.holes[Number(hole)]!, name!);
  }

  if (fromQuery) {
    if (call.body?.length) {
      checker.report('api-mismatch', call.span, `\`${call.method}\` sends no body. ${info} reads its inputs from the query string: \`?name={value}\`.`);
      return;
    }
    const given = new Set<string>();
    for (const pair of wanted.query) {
      const equals = pair.indexOf('=');
      const name = equals < 0 ? pair : pair.slice(0, equals);
      const value = equals < 0 ? '' : pair.slice(equals + 1);
      if (name.includes(HOLE)) continue;
      const input = api.inputs.get(name);
      if (!input) {
        unknown(name, call.span);
        continue;
      }
      given.add(name);
      const type = input.type.kind === 'list' ? input.type.of : bare(input.type);
      const hole = /^\u0000(\d+)\u0000$/.exec(value);
      if (hole) {
        const expr = wanted.holes[Number(hole[1])]!;
        // `as iso` emits the wire spelling of a Date, even when starting from a DateTime.
        let sent = expr.type;
        if (!sent) continue;
        // The path helper sends one query pair per list item.
        if (sent.kind === 'list' && input.type.kind === 'list') sent = sent.of;
        if (type.kind === 'Date' && expr.kind === 'as' && expr.format.name === 'iso' && expr.operand.type &&
            ['Date', 'DateTime'].includes(bare(expr.operand.type).kind)) {
          sent = sent.kind === 'optional' ? { kind: 'optional', of: type } : type;
        }
        // A `none` value is left out of the query string, which only an optional input allows.
        const omitted = value === hole[0] && !input.required;
        if (sent.kind === 'none' && omitted) continue;
        // A constant in a screen's data URL has the same wire value as a literal
        // query parameter. A state or a computed string can change and still needs a choice type.
        if (type.kind === 'choice' && sent.kind === 'Text') {
          const fixed = expr.kind === 'name' && call.screen
            ? checker.program.screens.find(screen => screen.name.name === call.screen)?.lets.find(item => item.name.name === expr.name)?.value
            : expr;
          if (fixed?.kind === 'string' && fixed.parts.every(part => typeof part === 'string')
            && type.options.includes(fixed.parts.join(''))) continue;
        }
        const problem = mismatch(checker, omitted ? bare(sent) : sent, type);
        if (problem) {
          const absent = !mismatch(checker, bare(sent), type);
          checker.report('api-mismatch', expr.span, absent ? `This can be \`none\`, which leaves it out, but ${info} requires ${described(name)}. Write \`input ${name}: ${typeName(type)}?\` there.` : `${info} takes ${described(name)}, not ${typeName(sent)}.${allHint(sent, type)}`);
        } else if (notEmail(type, bare(sent), expr.kind === 'string')) checker.report('api-mismatch', expr.span, EMAIL(info, described(name), type));
        else if (input.required && checker.blank.has(expr)) {
          checker.report('api-mismatch', expr.span, `This starts out empty, and ${info} takes ${described(name)}, which must be given. Write \`input ${name}: ${typeName(type)}?\`.`);
        }
      } else if (!value.includes(HOLE)) {
        const literal = value.replaceAll('+', ' ');
        const fits =
          type.kind === 'choice'
            ? type.options.includes(literal)
            : type.kind === 'Bool'
              ? literal === 'true' || literal === 'false'
              : type.kind === 'Number' || type.kind === 'Money'
                ? literal.trim() !== '' && Number.isFinite(Number(literal))
                : type.kind === 'Date'
                  ? /^\d{4}-\d{2}-\d{2}$/.test(literal)
                  : true;
        if (!fits) checker.report('api-mismatch', call.span, `\`${literal}\` does not fit ${described(name)} of ${info}.`);
        else if (TEXTUAL.has(type.kind) && (input.required || input.type.kind === 'list') && /^(\s|%20|%09|%0a|%0d)*$/i.test(literal)) {
          checker.report('api-mismatch', call.span, BLANK(info, described(name), name, type, input.type.kind === 'list'));
        }
      }
    }
    const missing = names.filter((name) => api.inputs.get(name)!.required && !given.has(name) && !meant.has(name));
    if (missing.length) {
      checker.report('missing-input', call.span, `${info} needs ${missing.map(described).join(', ')} in the query string, as in \`?${missing[0]}=...\`.`);
    }
    return;
  }

  if (wanted.query.length) {
    checker.report('api-mismatch', call.span, `\`${call.method}\` inputs go in the body, not the query string: \`${call.method} /path {name: value}\`. See ${info}.`);
    return;
  }
  const sent = call.body ?? [];
  for (const entry of sent) {
    const input = api.inputs.get(entry.name);
    if (!input && entry.spread) {
      const at = call.step?.body?.findIndex((part) => part.spreadOf && part.name.name === entry.name) ?? -1;
      if (at >= 0) call.step!.body!.splice(at, 1);
      continue;
    }
    if (!input) {
      const inPath = call.path.some((part) => typeof part !== 'string' && namesRead(part).has(entry.name));
      // Only a form's own body leaves out what the address holds.
      if (entry.field && inPath && call.step && !call.step.body) (call.step.inAddress ??= new Set()).add(entry.name);
      else if (entry.field && inPath) checker.report('unknown-input', entry.span, `${info} takes no \`${entry.name}\`. It takes ${names.map(described).join(', ') || 'no input'}. The address holds it already: take \`${entry.name}\` out of the body.`);
      else if (entry.field && addresses(api, call, entry)) {
        const params = api.decl.params.map((param) => param.name);
        const meantFor = params.includes(entry.name) ? entry.name : params[0]!;
        const path = api.decl.path.replace(/\{(\w+)\}/g, (whole, param: string) => (param === meantFor ? `{${entry.name}}` : whole));
        checker.report('unknown-input', entry.span, `${info} takes no \`${entry.name}\` in the body. It takes ${names.map(described).join(', ') || 'no input'}. To send \`${entry.name}\` in the address, write \`${call.method} ${path}\`.`);
      } else unknown(entry.name, entry.span);
      continue;
    }
    // A fixed value or a row per source item has no editable box. The API still checks its limits.
    // A menu sends its key, never its label. In the reverse direction only a
    // fixed field can prove the exact key, not an editable field's default.
    const target = bare(input.type);
    const formKey = entry.field && (entry.type.kind === 'choice' && target.kind === 'Text'
      || target.kind === 'choice' && entry.fixedText !== undefined && target.options.includes(entry.fixedText));
    const looser = entry.field && !entry.rules?.unseen && entry.each === undefined ? looserRule(input, entry) : undefined;
    if (input.required && entry.blank && TEXTUAL.has(bare(input.type).kind)) {
      checker.report('api-mismatch', entry.span, BLANK(info, described(entry.name), entry.name, bare(input.type)));
    } else if (notEmail(bare(input.type), entry.type, !!entry.literal)) {
      checker.report('api-mismatch', entry.span, EMAIL(info, described(entry.name), bare(input.type)));
    } else if (looser) {
      const allows = looser.more === 'fractions' ? `allows fractions, which ${info} does not take` : `allows ${looser.more} than ${info} takes`;
      // A field that has the rule already takes the new one in its place.
      const own = entry.rules?.[looser.rule.split(' ')[0] as 'min' | 'max'];
      const fix = own ? `Write \`${looser.rule}\` in place of \`${looser.rule.split(' ')[0]} ${checker.written(own.span)}\` on the field.` : `Add \`${looser.rule}\` to the field.`;
      checker.report('api-mismatch', entry.span, `The field \`${entry.name}\` ${allows}. ${fix}`);
    } else if (onlyField(checker, entry, bare(input.type))) {
      const name = onlyField(checker, entry, bare(input.type))!;
      // Each row holds the one value the api takes: that is what is sent.
      if (entry.value) entry.value.only = { maybe: false, pluck: name };
      else entry.form!.pluck = name;
    } else if (!formKey && entry.type.kind !== 'none' && (mismatch(checker, entry.type, bare(input.type), !!entry.rows) || unnamed(checker, entry.type, bare(input.type), entry.value))) {
      const hint = (entry.rows ? missingId(checker, entry, bare(input.type)) : '') || valuesOf(checker, entry, bare(input.type));
      const apart = entry.rows ? undefined : differs(checker, entry, bare(input.type), described(entry.name));
      checker.report('api-mismatch', entry.span, apart ? `${info} takes ${described(entry.name)}. ${apart}` : `${info} takes ${described(entry.name)}, but \`${entry.name}\` here is ${typeName(entry.type)}.${hint}`);
    } else if (input.required && entry.emptied && bare(input.type).kind === 'Id') {
      checker.report('api-mismatch', entry.span, `\`""\` is no id, and ${info} requires ${described(entry.name)}. Write \`{${entry.name}: ${entry.emptied}}\` and add \`required\` to \`field ${entry.emptied}\`.`);
    } else if (input.required && entry.none) {
      const fix = entry.field && ['Text', 'Email', 'Url'].includes(entry.type.kind) ? `Add \`required\` to the field, or write \`input ${entry.name}: ${typeName(entry.type)}?\`.` : `Write \`input ${entry.name}: ${typeName(bare(input.type))}?\`, or check it first.`;
      checker.report('api-mismatch', entry.span, `\`${entry.name}\` can be empty here, but ${info} requires ${described(entry.name)}. ${fix}`);
    } else if (input.required && entry.absent) {
      checker.report('api-mismatch', entry.span, `\`${entry.name}\` is only sent when it is shown, but ${info} requires ${described(entry.name)}. Write \`input ${entry.name}: ${typeName(bare(input.type))}?\`.`);
    } else if (entry.value && !entry.rows) {
      // The server refuses a field its input does not name.
      entry.value.only = only(checker, entry.type, bare(input.type));
    }
  }
  const missing = names.filter((name) => api.inputs.get(name)!.required && !meant.has(name) && !sent.some((entry) => entry.name === name));
  if (missing.length) {
    // A button sends only what is written after its address.
    const fix = call.step && !call.step.body && !sent.length ? ` Write what to send after the address: \`${call.method} ${api.decl.path} {${missing.map((name) => `${name}: ${name}`).join(', ')}}\`.` : '';
    checker.report('missing-input', call.span, `${info} needs ${missing.map(described).join(', ')}, which this does not send.${fix}`, { expected: missing });
  }
}

/**
 * Whether a field the api does not take is what its address asks for: it has the parameter's name, or is the
 * `Id` for the only one, and the form has written nothing there.
 */
function addresses(api: ApiTypes, call: Call, entry: Sent): boolean {
  const { params } = api.decl;
  if (call.path.filter((part) => typeof part !== 'string').length >= params.length) return false;
  return params.some((param) => param.name === entry.name) || (params.length === 1 && entry.type.kind === 'Id');
}

/** The record a value is, or holds a list of. */
function itemOf(type: Type): (Type & { kind: 'record' }) | undefined {
  const value = bare(type);
  const item = value.kind === 'list' ? bare(value.of) : value;
  return item.kind === 'record' ? item : undefined;
}

/** Whether an object written out names a field the input has not: most likely a slip, so it is not dropped. */
function unnamed(checker: Checker, have: Type, want: Type, value?: Expr): string | undefined {
  const [item, wanted] = [itemOf(have), itemOf(want)];
  if (!item?.name.startsWith('{') || !wanted) return undefined;
  const spread = value ? spreadIn(value) : new Set<string>();
  return [...checker.fieldsOf(item.name).keys()].find((name) => !checker.fieldsOf(wanted.name).has(name) && !spread.has(name));
}

/** Which field of a sent object, or of the items of a sent list, is not as the input wants it, and what to write. */
function differs(checker: Checker, entry: Sent, want: Type, described: string): string | undefined {
  const [item, wanted] = [itemOf(entry.type), itemOf(want)];
  const list = bare(entry.type).kind === 'list';
  if (!entry.value || !item || !wanted || list !== (want.kind === 'list')) return undefined;
  const source = checker.written(entry.value.span);
  const from = /^[\w.]+$/.test(source) || /^[([{]/.test(source) ? source : `(${source})`;
  const has = checker.fieldsOf(item.name);
  const needs = [...checker.fieldsOf(wanted.name)];
  const held = (name: string): Type | undefined => (item.sure?.includes(name) ? bare(has.get(name)!) : has.get(name));
  const example = (type: Type): string => {
    const value = bare(type);
    if (value.kind === 'choice') return value.options[0]!;
    const known: Partial<Record<Type['kind'], string>> = { Number: '1', Money: '1', Text: '"..."', Bool: 'true', Date: 'today', DateTime: 'now', Email: '"name@example.com"', Url: '"https://example.com"', Id: 'x.id' };
    return known[value.kind] ?? '...';
  };
  const rebuilt = () => {
    const fields = needs.flatMap(([name, type]) => {
      const own = held(name);
      if (own && !mismatch(checker, own, type)) return [`${name}: ${list ? 'x' : from}.${name}`];
      return type.kind === 'optional' ? [] : [`${name}: ${example(type)}`];
    });
    return list ? `\`${entry.name}: (x in ${from}: {${fields.join(', ')}})\`` : `\`${entry.name}: {${fields.join(', ')}}\``;
  };
  for (const [name, type] of needs) {
    const own = held(name);
    if (!own) {
      if (type.kind === 'optional') continue;
      return `What is sent has no \`${name}\`. Write ${rebuilt()}.`;
    }
    if (!mismatch(checker, own, type)) continue;
    if (own.kind === 'optional' && type.kind !== 'optional' && !mismatch(checker, bare(own), type)) {
      return list
        ? `\`${name}\` may be empty here. Send the items that have one: \`${entry.name}: (x in ${from} where x.${name} != none)\`.`
        // `when` is about the field, not the item: it is written out again, to be read as there.
        : `\`${name}\` may be empty here. Write \`${entry.name}: {...${from}, ${name}: ${from}.${name}}\` and add \`when ${from}.${name} != none\` to this line.`;
    }
    return `\`${name}\` is ${typeName(own)} here, and it takes ${typeName(type)}. Write ${rebuilt()}.`;
  }
  const extra = unnamed(checker, entry.type, want, entry.value);
  return extra ? `\`${extra}\` is not one of its fields. Write ${rebuilt()}.` : undefined;
}

/** What of \`have\` to send where it holds fields that \`want\` does not name. */
function only(checker: Checker, have: Type, want: Type): Only | undefined {
  if (want.kind === 'optional') return only(checker, have, want.of);
  if (have.kind === 'optional') {
    const inner = only(checker, have.of, want);
    return inner && { ...inner, maybe: true };
  }
  if (have.kind === 'list' && want.kind === 'list') {
    const each = only(checker, have.of, want.of);
    return each && { maybe: false, each };
  }
  if (have.kind !== 'record' || want.kind !== 'record' || have.name === want.name) return undefined;
  const has = checker.fieldsOf(have.name);
  const wanted = checker.fieldsOf(want.name);
  const fields: [string, Only | undefined][] = [...wanted].flatMap(([name, type]) => (has.has(name) ? [[name, only(checker, has.get(name)!, type)]] : []));
  const less = [...has.keys()].some((name) => !wanted.has(name)) || fields.some(([, inner]) => inner);
  return less ? { maybe: false, fields } : undefined;
}

/** The field of the items of a sent list, where it is all they hold and the input takes a list of it. */
function onlyField(checker: Checker, entry: Sent, want: Type): string | undefined {
  const have = bare(entry.type);
  if (!entry.form || have.kind !== 'list' || have.of.kind !== 'record' || want.kind !== 'list' || bare(want.of).kind === 'record') return undefined;
  const fields = [...checker.fieldsOf(have.of.name)];
  const [name, type] = fields[0] ?? [];
  return fields.length === 1 && !mismatch(checker, type!, want.of) ? name : undefined;
}

/** A list of items sent where a list of values is taken: how to send the values. */
function valuesOf(checker: Checker, entry: Sent, want: Type): string {
  const have = bare(entry.type);
  if (have.kind !== 'list' || have.of.kind !== 'record' || want.kind !== 'list' || bare(want.of).kind === 'record') return '';
  const fields = [...checker.fieldsOf(have.of.name)];
  const fits = fields.find(([, type]) => !mismatch(checker, type, want.of));
  if (!fits) {
    const [name] = fields.find(([, type]) => !mismatch(checker, bare(type), want.of)) ?? [];
    return name && entry.form ? ` Add \`required\` to \`field ${name}\`, or check that it is there.` : '';
  }
  const source = entry.value ? checker.written(entry.value.span) : entry.name;
  return ` Write \`${entry.name}: (x in ${source}: x.${fits[0]})\` in the body.`;
}

/** Rows without the id of what each is about: how to send it. */
function missingId(checker: Checker, entry: Sent, wanted: Type): string {
  const [have, want] = [bare(entry.type), wanted].map((type) => (type.kind === 'list' && type.of.kind === 'record' ? checker.fieldsOf(type.of.name) : undefined));
  if (!have || !want) return '';
  const id = [...want].find(([name, type]) => name.endsWith('Id') && bare(type).kind === 'Id' && !have.has(name))?.[0];
  if (!id) return '';
  const taken = entry.eachIds?.includes(id) ? id : entry.eachIds?.includes('id') ? 'id' : undefined;
  if (entry.each && !taken) return '';
  return entry.each
    ? ` Send the item's id with each row, in a field with no label: \`field ${id}: Id = ${entry.each}.${taken}\`.`
    : ` For one row per item, write \`rows ${entry.name} from o in list: "{o.name}"\` with \`field ${id}: Id = o.id\` under it.`;
}

const TEXTUAL = new Set(['Text', 'Email', 'Url', 'Id']);
const BLANK = (info: string, described: string, name: string, type: Type, list = false) =>
  `This is blank, and ${info} takes ${described}, ${list ? `whose items must be given. Leave \`${name}\` out.` : `which must be given. Send a value, or write \`input ${name}: ${typeName(type)}?\` there.`}`;

const notEmail = (want: Type, have: Type, literal: boolean): boolean => (want.kind === 'Email' || want.kind === 'Url') && !literal && (have.kind === 'Text' || have.kind === 'Id');
const EMAIL = (info: string, input: string, want: Type) => `${info} takes ${input}, and this is Text. Make the field or state ${want.kind === 'Url' ? 'a `Url`' : 'an `Email`'}.`;

/** A bound known before the app runs: a number, or days from today. */
export function constant(expr: Expr): { kind: 'number' | 'day'; value: number } | undefined {
  if (expr.kind === 'number') return { kind: 'number', value: Number(expr.value) };
  if (expr.kind === 'negate') {
    const operand = constant(expr.operand);
    return operand && { kind: operand.kind, value: -operand.value };
  }
  if (expr.kind === 'name' && (expr.name === 'today' || expr.name === 'now') && expr.ref !== 'var') return { kind: 'day', value: 0 };
  if (expr.kind === 'binary' && (expr.op === '+' || expr.op === '-') && expr.right.kind === 'duration' && !expr.right.times && (expr.right.unit === 'd' || expr.right.unit === 'w')) {
    const left = constant(expr.left);
    return left?.kind === 'day' ? { kind: 'day', value: left.value + (expr.op === '+' ? 1 : -1) * expr.right.amount * (expr.right.unit === 'w' ? 7 : 1) } : undefined;
  }
  return undefined;
}

const written = (expr: Expr): string => {
  const known = constant(expr)!;
  if (known.kind === 'number') return String(known.value);
  return known.value ? `today ${known.value > 0 ? '+' : '-'} ${Math.abs(known.value)}d` : 'today';
};

/** A rule of the input that the form field sending it does not keep to. */
function looserRule(input: InputTypes, entry: Sent): { more: string; rule: string } | undefined {
  const textual = entry.type.kind === 'Text' || entry.type.kind === 'Email' || entry.type.kind === 'Url';
  if (input.whole && entry.field && !entry.rules?.whole) return { more: 'fractions', rule: 'whole' };
  for (const side of ['min', 'max'] as const) {
    const wanted = input[side] && constant(input[side]);
    if (!wanted) continue;
    const own = entry.rules?.[side];
    const given = own && constant(own);
    // A bound that depends on something else cannot be compared before the app runs.
    if (own && !given) continue;
    // `required` text already has at least one character.
    const least = side === 'min' && textual && entry.rules?.required ? 1 : undefined;
    const value = given?.value ?? least;
    if (value !== undefined && (side === 'min' ? value >= wanted.value : value <= wanted.value)) continue;
    // An empty box is not sent as a short value: it is left out.
    if (side === 'min' && textual && wanted.value <= 1) continue;
    const what = textual ? (side === 'min' ? 'shorter text' : 'longer text') : wanted.kind === 'day' ? (side === 'min' ? 'earlier dates' : 'later dates') : side === 'min' ? 'smaller numbers' : 'larger numbers';
    return { more: what, rule: `${side} ${written(input[side]!)}` };
  }
  return undefined;
}

function checkReply(checker: Checker, api: ApiTypes, call: Call, info: string): void {
  const want = call.want!;
  if (!api.reply) {
    if (!api.decl.broken) checker.report('api-mismatch', call.span, `${info} returns nothing, but \`${call.what}\` expects ${typeName(want)}. Add \`return\` to it.`);
    return;
  }
  const reply = call.found && want.kind !== 'optional' ? bare(api.reply) : api.reply;
  const problem = mismatch(checker, reply, want, true, call.what);
  if (problem) checker.report('api-mismatch', call.span, `The reply of ${info} does not fit \`${call.what}: ${typeName(want)}\`: ${problem}.`);
}

const shown = (type: Type): string => (type.kind === 'record' && type.name.startsWith('(') ? 'an object' : type.kind === 'none' ? 'none' : typeName(type));

/** An "all" choice of the screen's own is not a value the API knows: an empty state is. */
function allHint(sent: Type, wanted: Type): string {
  const have = bare(sent);
  const want = bare(wanted);
  if (have.kind !== 'choice' || want.kind !== 'choice' || !have.options.includes('all') || want.options.includes('all')) return '';
  return ` For "all", send nothing: \`state name: ${want.options.join(' | ')}? = none\`, and \`select\` offers "All".`;
}

/**
 * Why a value of `have` cannot be read as `want`, or nothing when it can. With `exact`, items hold the
 * same fields on both sides: a screen is sent nothing it does not name.
 */
export function mismatch(checker: Checker, have: Type, want: Type, exact = false, at = 'value', seen = new Set<string>()): string | undefined {
  if (have.kind === 'error' || want.kind === 'error') return undefined;
  const no = () => `\`${at}\` is ${shown(have)} where ${shown(want)} is expected`;
  if (want.kind === 'optional') return have.kind === 'none' ? undefined : mismatch(checker, bare(have), want.of, exact, at, seen);
  if (have.kind === 'optional' || have.kind === 'none') return `\`${at}\` can be \`none\`, but is expected as ${shown(want)}`;
  if (want.kind === 'list') return have.kind === 'list' ? mismatch(checker, have.of, want.of, exact, at, seen) : no();
  if (want.kind === 'record') {
    if (have.kind !== 'record') return no();
    const key = `${have.name}>${want.name}`;
    if (have.name === want.name || seen.has(key)) return undefined;
    seen.add(key);
    const fields = checker.fieldsOf(have.name);
    const wanted = checker.fieldsOf(want.name);
    for (const [name, type] of wanted) {
      const own = have.sure?.includes(name) ? bare(fields.get(name)!) : fields.get(name);
      if (!own) {
        if (type.kind === 'optional' && !exact) continue;
        return `\`${at}\` has no \`${name}\``;
      }
      const problem = mismatch(checker, own, type, exact, `${at}.${name}`, seen);
      if (problem) return problem;
    }
    const extra = exact ? [...fields.keys()].filter((name) => !wanted.has(name)) : [];
    if (extra.length) {
      return `\`${at}\` is sent with ${extra.map((name) => `\`${name}\``).join(', ')}, which \`${want.name}\` does not have. Write \`return ... as ${want.name}\` in the api, or add the field${extra.length === 1 ? '' : 's'} to \`${want.name}\``;
    }
    return undefined;
  }
  if (want.kind === 'choice') return have.kind === 'choice' && have.options.every((option) => want.options.includes(option)) ? undefined : no();
  if (want.kind === 'Photo') return have.kind === 'Photo' ? undefined : no();
  // Neither a box of plain text into a password, nor a password into anything else.
  if (want.kind === 'Password' || have.kind === 'Password') return have.kind === want.kind ? undefined : no();
  return category(have) === category(want) && category(want) !== 'other' && have.kind !== 'choice' ? undefined : no();
}

/** Before deferring password errors, prove that each earlier call only checks ordinary form fields. */
function registrationCheck(server: ServerTypes, step: Step, fields: Field[]): boolean {
  if (step.kind !== 'request' || step.method !== 'POST' || step.as || !step.body?.length ||
      step.path.some(part => typeof part !== 'string')) return false;
  const api = apiFor(server, step);
  if (!api?.allow.includes('anyone') || api.password || !api.decl.body.some(s => s.kind === 'require')) return false;
  if (!api.decl.body.every(s => !s.onFail && ['allow', 'input', 'load', 'let', 'require', 'return'].includes(s.kind))) return false;
  return step.body.every(({ value }) => value.kind === 'name' && fields.some(field =>
    field.name.name === value.name && field.type?.kind === 'named' && field.type.name !== 'Password'));
}

/** A registration can follow other actions, but only one preceded solely by checks can lead straight to a private screen. */
export function registrationFor(server: ServerTypes, view: View & { kind: 'form' }): { email: string; password: string; manual?: boolean; checkedRequest: Step | undefined } | undefined {
  const actions = view.action ?? [];
  for (const [index, step] of actions.entries()) {
    if (step.kind !== 'request' || step.method === 'GET') continue;
    const api = apiFor(server, step);
    const wanted = api?.register;
    if (!wanted || !api.allow.includes('anyone')) continue;
    const field = (input: string): string | undefined => {
      if (!step.body) return view.fields.some((one) => one.name.name === input) ? input : undefined;
      const value = step.body.find((entry) => entry.name.name === input)?.value;
      return value?.kind === 'name' && view.fields.some((one) => one.name.name === value.name) ? value.name : undefined;
    };
    const [email, password] = [field(wanted.email), field(wanted.password)];
    if (email && password) {
      const checked = index === 0 || (step.body && actions.slice(0, index).every(before => registrationCheck(server, before, view.fields)));
      // An omitted login can become a different name on the server. The form
      // only knows the value it sent, so it cannot sign in as that default.
      const login = view.fields.find(field => field.name.name === email)!;
      const defaulted = (!login.required || !!login.when || login.within.length > 0) &&
        api.decl.body.some(s => s.kind === 'input' && s.name.name === wanted.email && s.fallback &&
          !(s.fallback.kind === 'name' && s.fallback.name === 'none'));
      return { email, password, manual: wanted.manual || defaulted, checkedRequest: checked ? step : undefined };
    }
  }
  return undefined;
}
