// The web's addresses: each screen has one, which survives a reload and works with Back and Forward.
// Phones have none here.
import { getPathFromState, getStateFromPath, type LinkingOptions } from '@react-navigation/native';
import { Platform } from 'react-native';

export interface Addressed {
  name: string;
  standalone?: boolean;
  /** The names of the screen's parameters; those in `optional` may be left out of its address. */
  params?: readonly string[];
  optional?: readonly string[];
}

interface Addresses {
  screens: readonly Addressed[];
  tabs?: readonly string[];
  home?: string;
  open?: readonly string[];
  guest?: readonly string[];
  visitorHome?: string;
  guestRedirects?: readonly (readonly [string, string])[];
  visitorStart?: string;
  signInPage?: string;
  homeAfterLogin?: boolean;
  privateNotice?: string;
}

/** Beside a website the app is under `/app` (`experiments.baseUrl` in app.json); else at `/`. */
const BASE = (process.env.EXPO_BASE_URL ?? '').replace(/^\/|\/$/g, '');
const HOME = BASE ? `/${BASE}/` : '/';
const SIGN_IN_PATH = '~signin';
const isHome = (path: string) => path === HOME || (BASE !== '' && path === `/${BASE}`);

/** A visitor landing must not intercept a link, even one asking for a private screen. */
export function visitorStart(app: Addresses, path: string): string | undefined {
  const name = app.visitorStart;
  if (!name || !isHome(path) || name === app.signInPage || !app.open?.includes(name)) return;
  const screen = app.screens.find(entry => entry.name === name);
  if (screen && !screen.params?.some(key => !screen.optional?.includes(key))) return name;
}

/** `TicketDetail` is `ticket-detail`. */
const slug = (name: string) => name.replace(/([a-z0-9])(?=[A-Z])|([A-Z])(?=[A-Z][a-z])/g, '$1$2-').toLowerCase();

/** Text is written as it is; `~` marks what is not text, so that it comes back as what it was. */
const written = (value: unknown) => (typeof value === 'string' && !value.startsWith('~') ? value : `~${JSON.stringify(value)}`);
const read = (text: string): unknown => {
  if (!text.startsWith('~')) return text;
  try {
    return JSON.parse(text.slice(1));
  } catch {
    return text;
  }
};

/** Required parameters are in the path; optional ones follow `?` by name, so that none is taken for another. */
function entry(screen: Addressed) {
  const params = screen.params ?? [];
  const required = params.filter((name) => !screen.optional?.includes(name));
  return {
    path: [slug(screen.name), ...required.map((name) => `:${name}`)].join('/'),
    stringify: Object.fromEntries(params.map((name) => [name, written])),
    parse: Object.fromEntries(params.map((name) => [name, read])),
  };
}

type State = NonNullable<ReturnType<typeof getStateFromPath>>;

/** Whether every screen the address opens has what it cannot do without. */
function complete(state: State | undefined, screens: readonly Addressed[]): boolean {
  return (state?.routes ?? []).every((route) => {
    const screen = screens.find((one) => one.name === route.name);
    const given = (route.params ?? {}) as Record<string, unknown>;
    const lacks = screen?.params?.some((name) => !screen.optional?.includes(name) && given[name] === undefined);
    return !lacks && complete(route.state as State | undefined, screens);
  });
}

type Routes = { routes: readonly { params?: object; state?: unknown }[] };

/** A parameter with no value is left out of the address. */
function given(state: Routes): Routes {
  return {
    ...state,
    routes: state.routes.map((route) => ({
      ...route,
      ...(route.params && { params: Object.fromEntries(Object.entries(route.params).filter(([name, value]) => name !== '$redirect' && value !== null && value !== undefined)) }),
      ...(route.state !== undefined && { state: given(route.state as Routes) }),
    })),
  };
}

function options(config: object, screens: readonly Addressed[], missed?: (path: string) => State | undefined): LinkingOptions<object> {
  return {
    prefixes: [],
    config: (BASE ? { ...config, path: BASE } : config) as LinkingOptions<object>['config'],
    getStateFromPath: (path, settings) => {
      const state = getStateFromPath(path, settings);
      // A missing required parameter follows the same rule as an unknown address.
      const found = complete(state, screens) ? state : undefined;
      return found ?? missed?.(path);
    },
    getPathFromState: (state, settings) => getPathFromState(given(state) as Parameters<typeof getPathFromState>[0], settings),
  };
}

/** An address asked for by someone not signed in yet, to go to once they are. */
let wanted: string | undefined;

function sharedFallback(app: Addresses) {
  return app.screens.find(screen => screen.name === app.visitorHome && app.open?.includes(screen.name)
    && !app.tabs?.includes(screen.name) && !app.guest?.includes(screen.name) && screen.name !== app.signInPage
    && !screen.params?.some(name => !screen.optional?.includes(name)));
}

/** The addresses of the signed-in app, or of the whole app where nobody signs in. */
export function addresses(app: Addresses, tabs: readonly string[] | undefined, asks: boolean): LinkingOptions<object> {
  const pushed = app.screens.filter((screen) => !tabs?.includes(screen.name));
  const screens: Record<string, unknown> = Object.fromEntries(pushed.map((screen) => [screen.name, entry(screen)]));
  if (app.tabs) screens['_tabs'] = { path: '', screens: Object.fromEntries(app.screens.filter((screen) => tabs?.includes(screen.name)).map((screen) => [screen.name, entry(screen)])) };
  if (asks) screens['_questions'] = '~questions';
  // Under a screen opened by its address is the one the app starts on, so that there is a way back.
  // A public fallback shared by both sessions can handle unknown addresses too.
  // Never carry over the unmatched path, its parameters or an underlying private screen.
  const fallback = sharedFallback(app);
  const links = options({ initialRouteName: app.tabs ? '_tabs' : app.home, screens }, app.screens, path => {
    if (!fallback || isHome(path.split(/[?#]/)[0]!)) return;
    return { routes: [{ name: fallback.name }] };
  });
  // A standalone refusal shared by visitors and signed-in users replaces
  // the entire stack for hidden private tabs with standard navigation.
  // Standalone tabs supply their own role-specific refusal and return path.
  if (!fallback?.standalone || !app.guestRedirects?.some(([, target]) => target === fallback.name)) return links;
  return {
    ...links,
    getStateFromPath(path, settings) {
      const state = links.getStateFromPath!(path, settings);
      const name = state?.routes.at(-1)?.name;
      if (!name || !app.tabs?.includes(name) || tabs?.includes(name) || app.open?.includes(name) ||
          app.screens.some(screen => screen.name === name && screen.standalone)) return state;
      return { routes: [{ name: fallback.name }] };
    },
  };
}

/** The addresses of what anyone may see. Any other is kept for after signing in. */
export function publicAddresses(app: Addresses): LinkingOptions<object> {
  const shown = app.screens.filter((screen) => app.open?.includes(screen.name));
  // A saved sign-in link must not become a member's home after login.
  const separate = app.visitorStart && app.visitorStart !== app.visitorHome && sharedFallback(app)?.standalone;
  const screens = { _signin: separate ? SIGN_IN_PATH : '', ...Object.fromEntries(shown.map((screen) => [screen.name, entry(screen)])) };
  const links = options({ initialRouteName: '_signin', screens }, app.screens, (path) => {
    if (isHome(path)) return;
    const visitor = shown.find(screen => screen.name === app.visitorHome);
    if (visitor && visitor.name !== app.signInPage && !visitor.params?.some(name => !visitor.optional?.includes(name))) {
      // No private path or arguments on the visitor's screen or in its back stack.
      wanted = undefined;
      const mark = app.privateNotice || (visitor.standalone && app.visitorStart && visitor.name !== app.visitorStart);
      return { routes: [{ name: '_signin' }, { name: visitor.name, ...(mark ? { params: { $redirect: true } } : {}) }] };
    }
    if (app.homeAfterLogin || (visitor && visitor.name === app.signInPage)) {
      wanted = undefined;
      return { routes: [{ name: '_signin', ...(app.privateNotice ? { params: { restricted: true } } : {}) }] };
    }
    wanted = path;
    return app.privateNotice ? { routes: [{ name: '_signin', params: { restricted: true } }] } : undefined;
  });
  if (!app.signInPage && !separate) return links;
  return {
    ...links,
    getStateFromPath(path, settings) {
      const state = links.getStateFromPath!(path, settings);
      const name = state?.routes.at(-1)?.name;
      if (!name || (name !== app.signInPage && !(separate && name === '_signin'))) return state;
      wanted = undefined;
      return { routes: [{ name: '_signin' }] };
    },
  };
}

/** For the signed-in app: goes back to the address first asked for. */
export function linking(app: Addresses, tabs: readonly string[] | undefined, asks: boolean): LinkingOptions<object> | undefined {
  if (Platform.OS !== 'web') return undefined;
  if (wanted !== undefined) {
    // Only from the sign-in screen: a public screen they are on now is where they mean to be.
    if (isHome(window.location.pathname)) window.history.replaceState(null, '', wanted);
    wanted = undefined;
  }
  return addresses(app, tabs, asks);
}

export function publicLinking(app: Addresses): LinkingOptions<object> | undefined {
  return Platform.OS === 'web' ? publicAddresses(app) : undefined;
}

// Only a successful local login leaves the reserved sign-in address.
// Loading the same address with an existing session must still show the refusal.
export function finishSignInAddress(): void {
  if (Platform.OS === 'web' && window.location.pathname === HOME + SIGN_IN_PATH) forgetAddress();
}

/** On signing out, so that whoever signs in next starts from the first screen. */
export function forgetAddress(): void {
  if (Platform.OS !== 'web') return;
  wanted = undefined;
  if (!isHome(window.location.pathname)) window.history.replaceState(null, '', HOME);
}
