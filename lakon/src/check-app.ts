// `app`: where a project starts, and who can sign in.
import type { AppDecl, Expr, Name, View } from './ast.ts';
import { registrationFor } from './check-calls.ts';
import type { Checker } from './checker.ts';
import { bare, typeName, category } from './types.ts';

export interface UsersTypes {
  table: string;
  record: string;
  roles: string[];
  /** The type has a `name` of text, which a screen may show the person. */
  named: boolean;
  /** Its `Password` field, which turns sign-in by password on. It is no part of the stored row. */
  password?: string;
  username?: boolean;
  emailUsername?: boolean;
  exactUsername?: boolean | 'spaces' | 'distinct';
  labels?: [string, string];
  blank?: string;
  /** Only username accounts with no declared role receive this constant at creation. */
  defaultMember?: boolean;
  failure?: string;
  lock?: { minutes: number; message: string };
}

export interface AppTypes {
  name: string;
  tabs?: string[];
  freshTabs?: string[];
  visitorTabs?: string[];
  /** The icon of each tab that has one. */
  tabIcons?: Record<string, string>;
  /** What a tab is called where that is not its screen's title. */
  tabLabels?: Record<string, string>;
  home?: string;
  roleHomes?: Map<string, string>;
  users?: UsersTypes;
  public?: string[];
  signOutTo?: string;
  visitorHome?: string;
  visitorStart?: string;
  guest?: string[];
  guestRedirects?: [string, string][];
  inlineJoin?: string;
  sharedUsername?: string;
  switchLabels?: [string, string];
  inlineLinks?: string[];
  signInPage?: string;
  homeAfterLogin?: boolean;
  privateNotice?: string;
  errorsAbove?: boolean;
  offline?: string;
  currency?: string;
  theme?: { color: string; character?: 'soft' | 'sharp' };
  /** The tabs only some roles see. */
  tabRoles?: Record<string, string[]>;
  /** A request can change a role while the app is open, and what is shown goes by it. */
  rolesMove?: boolean;
}

/** `broken` when sign-in was asked for and could not be understood: what depends on it is not reported again. */
export type SignIn = UsersTypes | 'broken' | undefined;

/** The first `app`; any other is one mistake. Needs the types, and runs before anything reads `user`. */
export function checkSignIn(checker: Checker): SignIn {
  const [app, ...others] = checker.program.apps;
  for (const other of others) {
    checker.report('duplicate-name', other.span, `A project has one \`app\`, and there is already one at ${app!.span.file}:${app!.span.line}. A folder with its own \`app\` is built by itself.`);
  }
  if (!app) return undefined;
  if (!app.users) return app.broken ? 'broken' : undefined;
  return users(checker, app) ?? 'broken';
}

function users(checker: Checker, app: AppDecl): UsersTypes | undefined {
  const { table, type: ref } = app.users!;
  const type = checker.resolve(ref);
  if (type.kind === 'error') return undefined;
  const at = ref!.span;
  const named = (entry: (typeof checker.program.tables)[number]) => entry.type?.kind === 'named' && entry.type.name === (type as { name: string }).name && !entry.type.optional;
  // `users people: Person` says what the table is, so without a `table` line it is declared by that alone.
  if (type.kind === 'record' && !checker.program.tables.some((entry) => entry.name.name.toLowerCase() === table.name.toLowerCase() || named(entry))) {
    checker.program.tables.push({ name: table, type: ref! });
  }
  if (type.kind !== 'record') {
    checker.report('bad-users', at, `\`users\` needs a type of yours with \`email: Email\` and \`role: a | b\`, not ${typeName(type)}.`);
    return undefined;
  }
  const fields = checker.records.get(type.name)!;
  const email = fields.get('email');
  const wrong: string[] = [];
  const account = checker.program.types.find((decl) => decl.name.name === type.name);
  const username = !email && fields.has('username');
  const password = account?.fields.some((field) => field.type?.kind === 'named' && field.type.name === 'Password');
  const defaultMember = username && !account?.fields.some((field) => field.name.name === 'role');
  if (defaultMember) fields.set('role', { kind: 'choice', options: ['member'] });
  const role = fields.get('role');
  if (username) {
    if (fields.get('username')?.kind !== 'Text' && fields.get('username')?.kind !== 'Email') wrong.push('`username: Text` or `username: Email`');
    if (!password) wrong.push('`password: Password`');
  } else if (email?.kind !== 'Email' && email?.kind !== 'error') wrong.push('`email: Email`');
  if (app.users!.exactUsername && (!username || fields.get('username')?.kind !== 'Text')) {
    checker.report('bad-users', at, `Use \`username: Text\`. For email accounts remove \`${app.users!.exactUsername === true ? 'exact' : app.users!.exactUsername}\` from the \`users\` line.`);
  }
  if (app.users!.labels && !username) {
    checker.report('bad-users', at, 'For email sign-in remove `labels "Handle" "Enter"` from the `users` line.');
  }
  if (app.users!.blank && !username) {
    checker.report('bad-users', at, 'For email sign-in remove `blank "Missing"` from the `users` line.');
  }
  if (app.users!.lock && !username) {
    checker.report('bad-users', at, 'Account locks require username sign-in. Keep email verification by removing `lock` from the `users` line.');
  }
  if (app.users!.failure && !password) wrong.push('`password: Password` to use `else`');
  if (role?.kind !== 'choice' && role?.kind !== 'error') wrong.push('`role` with choices, such as `role: admin | member`');
  if (wrong.length) {
    checker.report('bad-users', at, `\`${type.name}\` is who signs in, so it needs ${wrong.join(' and ')}.`);
    return undefined;
  }
  // Without a `table` line of any kind there is one by now, so what is found is what was written.
  const declared = checker.program.tables.find((entry) => entry.name.name.toLowerCase() === table.name.toLowerCase());
  if (!declared || declared.name.name !== table.name || !named(declared)) {
    const own = checker.program.tables.find(named);
    // Said here only: not again at every line that wants the table.
    checker.refusedTables.set('(users)', type.name);
    checker.report(
      'bad-users',
      table.span,
      own
        ? `\`${type.name}\` is stored in the table \`${own.name.name}\`: write \`users ${own.name.name}: ${type.name}\`.`
        : `\`${declared?.name.name ?? table.name}\` is a table of something else than ${type.name}: name the one for who signs in another way, as in \`users accounts: ${type.name}\`.`,
      own ? { fix: [{ line: table.span.line, column: table.span.column, length: table.name.length, replacement: own.name.name }], safe: checker.program.tables.filter(named).length === 1 } : {},
    );
    return undefined;
  }
  if (role?.kind !== 'choice') return undefined;
  // Sign-in already assigns an id to each account, including users added from the command line.
  if (!account?.fields.some((field) => field.name.name === 'id')) fields.set('id', { kind: 'Id' });
  const name = fields.get('name');
  return {
    table: table.name, record: type.name, roles: role.options,
    ...(app.users!.exactUsername ? { exactUsername: app.users!.exactUsername } : {}),
    ...(app.users!.lock ? { lock: app.users!.lock } : {}),
    ...(username ? { username, defaultMember, emailUsername: fields.get('username')?.kind === 'Email' } : {}),
    ...(app.users!.labels ? { labels: app.users!.labels } : {}),
    ...(app.users!.blank ? { blank: app.users!.blank } : {}),
    ...(app.users!.failure ? { failure: app.users!.failure } : {}),
    named: !!name && category(name) === 'text',
  };
}

/** The tabs or the home screen. Needs the screens. */
export function checkApp(checker: Checker): AppTypes | undefined {
  const [app] = checker.program.apps;
  // A local guest rule may restrict a public screen, never make it public.
  const guests = [...(app?.public?.guest ?? [])];
  for (const { guest } of checker.program.screens) {
    if (!guest) continue;
    if (!app?.public?.screens.some(page => page.name === guest.name)) {
      checker.report('bad-app', guest.span, 'Remove `guest` from this private screen. Only screens already listed in `public` can be guest screens.');
    } else if (guests.some(page => page.name === guest.name)) {
      checker.report('bad-app', guest.span, 'Keep the guest rule in one place. Remove `guest` from the screen heading.');
    } else guests.push(guest);
  }
  if (!app) return undefined;
  const result: AppTypes = { name: app.name };
  if (typeof checker.signIn === 'object') result.users = checker.signIn;
  const { home } = app;
  const declared = app.tabs;
  const visitors = new Set(declared?.visitorOnly?.map(tab => tab.name));
  // A guest default with separate homes for every role can only be a visitor tab.
  // Never override an explicit signed-in or role condition.
  if (home && declared && guests.some(page => page.name === home.screen.name)
    && declared.screens.some(tab => tab.name === home.screen.name)
    && !declared.conditions?.some(gate => gate.screen.name === home.screen.name)
    && result.users?.roles.every(role => home.overrides?.some(entry => entry.role.name === role && entry.screen.name !== home.screen.name))) {
    visitors.add(home.screen.name);
  }
  const tabs = declared && visitors.size
    ? { ...declared, screens: declared.screens.filter(tab => !visitors.has(tab.name)) }
    : declared;
  if (declared && visitors.size) {
    const isPublic = (tab: Name) => app.public?.screens.some(page => page.name === tab.name);
    for (const tab of declared.visitorOnly ?? []) {
      if (!isPublic(tab)) checker.report('syntax', tab.span, 'Only a public screen can use `when user.id == none`. Remove that tab from the list.');
    }
    // Share only unguarded public tabs. A role check or explicit signed-in guard never admits a visitor.
    result.visitorTabs = declared.screens.filter(tab => isPublic(tab) &&
      !declared.conditions?.some(gate => gate.screen.name === tab.name)).map(tab => tab.name);
    if (result.visitorTabs.length > 5) checker.report('bad-app', declared.span, 'Visitors can see at most five tabs. Move a link inside a public screen, as in `button "Help" -> go Help`.');
  }
  // Only the explicit role homes can be reached when every account has one.
  const outsideTabs = tabs && home && !tabs.screens.some(tab => tab.name === home.screen.name);
  const unusedPublicHome = outsideTabs && app.public?.screens.some(screen => screen.name === home.screen.name)
    && result.users?.roles.every(role => home.overrides?.some(entry => entry.role.name === role));
  if (outsideTabs && !unusedPublicHome) {
    checker.report('bad-app', home.screen.span, `Choose a tab for the starting screen. Write \`home ${tabs.screens[0]?.name ?? 'A'}\` in place of \`home ${home.screen.name}\`.`);
  } else if (!tabs && !home && !app.broken && checker.screens.size) checker.report('bad-app', app.span, 'Say where the app starts: `tabs A, B` or `home A` under `app`.');
  // With users, check the upper bound after resolving each role's menu.
  if (tabs && (tabs.screens.length < 2 || (tabs.screens.length > 5 && !result.users))) {
    const at = tabs.span;
    const one = !visitors.size && tabs.screens.length === 1 && checker.lines.get(at.file)![at.line - 1]!.slice(at.column - 1, at.column + 3) === 'tabs';
    checker.report('bad-app', at, `\`tabs\` takes two to five screens, not ${tabs.screens.length}.${tabs.screens.length < 2 ? ' For one, write `home`.' : ''}`, one ? { fix: [{ line: at.line, column: at.column, length: 4, replacement: 'home' }], safe: true } : {});
  }
  for (const { screen, roles } of tabs?.conditions ?? []) {
    if (!result.users) checker.report('bad-app', screen.span, 'A tab condition needs `users`. Without sign-in write `tabs ' + tabs!.screens.map(s => s.name).join(', ') + '`.');
    else for (const role of roles) {
      if (!result.users.roles.includes(role.name)) checker.report('bad-app', role.span, `Unknown role \`${role.name}\`. Use a declared role as in \`${screen.name} when user.role == ${result.users.roles[0]}\`.`);
    }
  }
  const overrides = home?.overrides ?? [];
  if (home && overrides.length) {
    if (!result.users) checker.report('bad-app', home.span, 'Role homes need `users`. Without sign-in write `home ' + home.screen.name + '` alone.');
    else {
      result.roleHomes = new Map();
      for (const { role, screen } of overrides) {
        if (!result.users.roles.includes(role.name)) checker.report('bad-app', role.span, `Unknown role \`${role.name}\`. Write a declared role, as in \`${result.users.roles[0]}: ${screen.name}\`.`);
        else if (result.roleHomes.has(role.name)) checker.report('bad-app', role.span, `Keep only one home for \`${role.name}\`, for example \`${role.name}: ${screen.name}\`.`);
        else if (tabs && !tabs.screens.some(tab => tab.name === screen.name)) checker.report('bad-app', screen.span, `Choose one of the tabs for \`${role.name}\`, or remove \`${role.name}: ${screen.name}\` from the home line.`);
        else result.roleHomes.set(role.name, screen.name);
      }
      if (home.byRoleOnly) {
        const missing = result.users.roles.filter(role => !overrides.some(entry => entry.role.name === role));
        if (missing.length) {
          const entries = [...overrides.map(entry => entry.role.name + ': ' + entry.screen.name), ...missing.map(role => role + ': Screen')];
          checker.report('bad-app', home.span, `Missing home for ${missing.join(', ')}. Write \`home ${entries.join(', ')}\` with a permitted screen for each role.`);
        }
      }
    }
  }
  const names = [...checker.screens.keys()];
  const seen = new Set<string>();
  for (const { name, span } of declared?.screens ?? (home ? [home.screen, ...overrides.map((item) => item.screen)] : [])) {
    const screen = checker.screens.get(name);
    if (!screen) {
      checker.diagnostics.unknown('unknown-screen', span, `There is no screen \`${name}\`.`, name, names);
      continue;
    }
    if (tabs && seen.has(name)) checker.report('duplicate-name', span, `\`${name}\` is already a tab.`);
    seen.add(name);
    const required = [...screen.params].filter(([, type]) => type.kind !== 'optional' && type.kind !== 'error');
    if (required.length) {
      const fix = required.map(([param, type]) => `\`${param}: ${typeName(bare(type))}?\``).join(', ');
      checker.report('bad-app', span, `\`${name}\` is where the app starts, so it is opened with nothing. Write ${fix} in \`screen ${name}\`, or choose another screen.`);
    }
  }
  if (app.public) checkPublicScreens(checker, tabs ? { ...app, tabs } : app, result, names, guests);
  if (app.signOut) {
    const { name, span } = app.signOut;
    const target = checker.screens.get(name);
    const landing = result.public?.find(page => {
      const screen = checker.screens.get(page);
      return screen && [...screen.params.values()].every(type => type.kind === 'optional');
    });
    const advice = landing
      ? `Write \`signOut ${landing}\` to return to a public screen.`
      : `Remove the \`signOut ${name}\` line or name a public screen without required arguments.`;
    if (!app.users) checker.report('no-users', span, '`signOut` needs accounts. Add `users people: Person` under `app` or remove the sign-out line.');
    else if (!target) checker.report('unknown-screen', span, `There is no screen \`${name}\`. ${advice}`);
    else if (!result.public?.includes(name)) checker.report('no-role', span, `\`${name}\` is private. ${advice}`);
    else if ([...target.params.values()].some(type => type.kind !== 'optional')) checker.report('wrong-arg-count', span, `\`${name}\` needs arguments. ${advice}`);
    else result.signOutTo = name;
  }
  if (app.errors === 'above') result.errorsAbove = true;
  if (app.offline) result.offline = app.offline;
  if (app.currency) {
    const { code } = app.currency;
    if (Intl.supportedValuesOf('currency').includes(code.name)) result.currency = code.name;
    else {
      const upper = code.name.toUpperCase();
      checker.report('bad-app', code.span, `\`${code.name}\` is not a currency code. Write its three capital letters, such as \`EUR\`, \`USD\` or \`GBP\`.`, { replace: Intl.supportedValuesOf('currency').includes(upper) ? upper : undefined, safe: true });
    }
  }
  if (app.theme) {
    const { color, character } = app.theme;
    const known = character?.name === 'soft' || character?.name === 'sharp' ? character.name : undefined;
    if (character && !known) checker.report('bad-app', character.span, `\`${character.name}\` is not a character of a theme. Write \`soft\` or \`sharp\`, or leave it out.`);
    if (/^#([0-9a-f]{3}){1,2}$/i.test(color.value)) result.theme = { color: color.value.toLowerCase(), ...(known ? { character: known } : {}) };
    else checker.report('bad-app', color.span, `\`"${color.value}"\` is not a colour. Write \`#\` and six hex digits, such as \`theme "#0f766e"\`.`);
  }
  if (tabs) result.tabs = tabs.screens.map((entry) => entry.name);
  if (declared?.fresh) {
    for (const tab of declared.fresh) {
      if (visitors.has(tab.name)) checker.report('bad-app', tab.span, 'Remove `fresh` from this visitor link. Use it on an app tab, as in `tabs Books, Edit fresh`.');
    }
    result.freshTabs = declared.fresh.map(tab => tab.name);
  }
  const icons = (declared?.icons ?? []).flatMap((icon, index): [string, string][] => {
    if (!icon) return [];
    checker.icon(icon);
    return [[declared!.screens[index]!.name, icon.name]];
  });
  if (icons.length) result.tabIcons = Object.fromEntries(icons);
  const labels = (declared?.labels ?? []).flatMap((label, index): [string, string][] => (label ? [[declared!.screens[index]!.name, label]] : []));
  if (labels.length) result.tabLabels = Object.fromEntries(labels);
  // Repeating the first tab keeps the original first-visible-tab behaviour.
  if (home && !unusedPublicHome && home.screen.name !== result.tabs?.[0]) result.home = home.screen.name;
  return result;
}

function checkPublicScreens(checker: Checker, app: AppDecl, result: AppTypes, names: string[], guests: (Name & { redirect?: Name })[]): void {
  const { span, screens } = app.public!;
  if (!app.users) {
    checker.report('bad-app', span, 'Without `users` every screen is public already: take this line out.');
    return;
  }
  for (const { name, span: at } of screens) {
    const screen = checker.screens.get(name);
    if (!screen) {
      checker.diagnostics.unknown('unknown-screen', at, `There is no screen \`${name}\`.`, name, names);
      continue;
    }
    if (checker.publicScreens.has(name)) checker.report('duplicate-name', at, `\`${name}\` is already public.`);
    checker.publicScreens.add(name);
    const fallbackUsed = !result.users || result.users.roles.some(role => !result.roleHomes?.has(role));
    // An explicit public default can welcome visitors when every signed-in
    // role already has a destination of its own.
    if (!fallbackUsed && !app.home?.byRoleOnly && app.home?.screen.name === name && app.public!.signInPage?.name !== name &&
        [...screen.params.values()].every(type => type.kind === 'optional')) result.visitorStart = name;
    // Shared tabs retain every public restriction. The role's tab visibility
    // is checked after its data permissions have been resolved.
    const start = !app.tabs && ((app.home?.screen.name === name && fallbackUsed)
      || app.home?.overrides?.some(entry => entry.screen.name === name));
    if (start) checker.report('bad-app', at, `\`${name}\` is in \`home\`, where signed-in people start: keep it private, and make \`public\` a screen of its own.`);
  }
  result.public = [...checker.publicScreens];
  if (guests.length) {
    for (const { name, span, redirect } of guests) {
      if (redirect) {
        const target = checker.screens.get(redirect.name);
        // Tab visibility is resolved after checking what each screen loads.
        const tab = app.tabs?.screens.some(page => page.name === redirect.name);
        if (!target || target.params.size || (!result.public.includes(redirect.name) && !tab) ||
            guests.some(page => page.name === redirect.name)) {
          checker.report('bad-app', redirect.span, 'Use a public screen or a tab visible to every role, without parameters or `guest`, as in `public Join guest(Denied), Denied`.');
        } else (result.guestRedirects ??= []).push([name, redirect.name]);
      }
      if (app.tabs?.screens.some(tab => tab.name === name)) checker.report('bad-app', span, '`guest` screens cannot be signed-in tabs. Remove `guest` or take the screen out of `tabs`.');
    }
    result.guest = guests.map(screen => screen.name);
  }
  const { inlineJoin, privateNotice, signInPage } = app.public!;
  if (signInPage) {
    const page = checker.screens.get(signInPage.name);
    if (page?.params.size) checker.report('bad-app', signInPage.span, 'Sign-in cannot supply parameters. Remove `signIn` or choose a public screen without parameters.');
    else if (page) result.signInPage = signInPage.name;
  }
  if (app.public!.homeAfterLogin) result.homeAfterLogin = true;
  if (privateNotice) result.privateNotice = privateNotice;
  if (inlineJoin) {
    const form = checker.program.screens.find(s => s.name.name === inlineJoin.name);
    const fixed = (value: Expr) => value.kind === 'string' && value.parts.every(part => typeof part === 'string');
    // Only static layout may surround the form. Inspect every enclosed exit and count forms across sections.
    const visited = new Set<string>();
    const contents = (views: View[]): View[] => views.flatMap(view => {
      if (view.action || view.when) return [view];
      if (['row', 'column', 'card', 'grid'].includes(view.kind) ||
          ((view.kind === 'section' || view.kind === 'hero') && fixed(view.title) && (!view.line || fixed(view.line)))) {
        return contents(view.children);
      }
      if (view.kind === 'use' && !view.props.length) {
        const name = view.component.name;
        const menu = checker.viewDecls.get(name);
        if (!menu || menu.params.length || menu.lets.length) return [view];
        // A shared menu may appear repeatedly. Inspect its exits once, but never
        // let a repeated menu stand in for the one registration form.
        if (visited.has(name)) return [];
        visited.add(name);
        const links = contents(menu.views);
        return links.some(link => link.kind === 'form') ? [view] : links;
      }
      return [view];
    });
    const views = contents(form?.views ?? []);
    // A shared menu may include the current page. Once that entry is hidden,
    // there must still be a usable link to a different public page.
    const exits = views.flatMap(view => {
      const step = view.action?.[0];
      return view.kind === 'button' && !view.when && !view.disabled && step?.kind === 'go' &&
        !step.args.length && step.screen.name !== inlineJoin.name && step.screen.name !== signInPage?.name &&
        result.public?.includes(step.screen.name)
        ? [step.screen.name] : [];
    });
    if (!form || form.params.length || form.data.length || views.filter(view => view.kind === 'form').length !== 1 ||
        views.some(view => {
          if (view.kind === 'form') return false;
          if (view.kind === 'text' && !view.action && !view.when && fixed(view.value)) return false;
          if (view.kind !== 'button' || view.action?.length !== 1) return true;
          const action = view.action[0]!;
          // SignedOutOnly hides a direct return link inside sign-in itself.
          if (action.kind === 'signIn') return false;
          return action.kind !== 'go' || !result.public?.includes(action.screen.name) ||
            (action.screen.name === inlineJoin.name && !exits.length);
        }) ||
        (form.title && !fixed(form.title))) {
      checker.report('bad-app', inlineJoin.span, 'Remove `inline`, or use a public screen with one form, optional fixed text and public links, no parameters or data and a fixed title.');
    } else {
      result.inlineJoin = inlineJoin.name;
      if (app.public!.sharedLogin) {
        const switching = app.public!.sharedLogin !== true ? app.public!.sharedLogin : undefined;
        const join = views.find(view => view.kind === 'form')!;
        const login = registrationFor(checker.server, join);
        const username = join.fields.find(field => field.name.name === login?.email);
        if (username?.type?.kind !== 'named' || !['Text', 'Email'].includes(username.type.name) || username.from ||
            join.children.some(child => child.kind !== 'field' || child.action) ||
            !result.users?.username || !login || !login.checkedRequest || login.checkedRequest !== join.action?.[0] ||
            join.when || join.action.slice(1).some(step => step.kind === 'request') ||
            join.fields.some(field => field.unseen || field.when || field.within.length || field.fallback)) {
          const option = switching ? 'switch' : 'shared';
          checker.report('bad-app', inlineJoin.span, 'Remove `' + option + '`, as in `public Join inline`, or use one username registration request with only visible fields, a Text or Email username and no defaults.');
        } else {
          if (switching && join.fields.some(field => (field.name.name === login.email || field.name.name === login.password) && !fixed(field.label))) {
            checker.report('bad-app', inlineJoin.span, 'Use fixed labels on both login fields, as in `field username: Text "Username"` and `field password: Password "Password"`.');
          }
          result.sharedUsername = login.email;
          if (switching) result.switchLabels = switching;
        }
      }
      if (exits.length) result.inlineLinks = exits;
    }
  }
  const visitor = app.public!.visitorHome;
  if (visitor) {
    const screen = checker.screens.get(visitor.name);
    if (!screen || !result.public.includes(visitor.name) || [...screen.params.values()].some(type => type.kind !== 'optional')) {
      checker.report('bad-app', visitor.span, 'Visitors need a public screen without required parameters. Remove `else` and its screen, or write a line like `public Shelf, Join else Shelf`.');
    } else result.visitorHome = visitor.name;
  }
}
