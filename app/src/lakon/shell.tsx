// The frame of a Lakon app: tabs or one stack, the other screens pushed on top, and sign-in around it all.
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import {
  CommonActions,
  DarkTheme,
  DefaultTheme,
  getFocusedRouteNameFromRoute,
  NavigationContainer,
  StackActions,
  useIsFocused,
  useNavigation,
  useNavigationContainerRef,
  useNavigationState,
  useRoute,
  type NavigationAction,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { StatusBar } from 'expo-status-bar';
import { Component, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { Platform, Pressable, Text as RNText, StyleSheet, View } from 'react-native';
import { SafeAreaInsetsContext, SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { api } from '../shared/api';
import { Button, Card, Icon, List, QueryScreen, Screen, setCurrency, Text, useMutation, useQuery, type IconName } from '../ui';
import { ChoiceContext, TabVisitContext, type SharedChoices } from '../ui/context';
import { ErrorsAbove, PageContext, type Page, type PressState } from '../ui/display';
import { DEFAULT_COLOR, makeTheme, MIN_TOUCH, SIDEBAR, spacing, ThemeContext, type, useMedium, useTheme, useWide, type ThemeSpec } from '../ui/theme';
import { linking, publicLinking, visitorStart } from './linking';
import { Session, SignIn, signOut, useSignedOut, useRoleChanges, type Destination, type User } from './session';

export interface AppScreen {
  name: string;
  component: ComponentType<object>;
  title: string;
  params?: readonly string[];
  optional?: readonly string[];
  standalone?: boolean;
  /** An explicit empty title keeps the name for tabs and links. */
  hideTitle?: boolean;
}

export interface AppProps {
  name: string;
  screens: readonly AppScreen[];
  /** The screens along the bottom; without them, `home` is where the app starts. */
  tabs?: readonly string[];
  freshTabs?: readonly string[];
  home?: string;
  roleHomes?: readonly (readonly [string, string])[];
  /** With roles, people sign in first. */
  roles?: readonly string[];
  /** The roles that flows put questions to. */
  asked?: readonly string[];
  /** The tabs only some roles see, with those roles. */
  tabRoles?: Record<string, readonly string[]>;
  /** A request can change a role while the app is open. */
  rolesMove?: boolean;
  /** What a tab is called where that is not its screen's title. */
  labels?: Record<string, string>;
  /** The icon of each tab that has one. */
  icons?: Record<string, IconName>;
  /** People may sign in with a password as well as by emailed code. */
  passwords?: boolean;
  usernames?: boolean | 'email' | 'exact';
  emailLabel?: boolean;
  signInLabels?: readonly [string, string];
  signInBlank?: string;
  signInError?: string;
  errorsAbove?: boolean;
  /** The screens anyone may see, linked from the sign-in screen. */
  open?: readonly string[];
  visitorTabs?: readonly string[];
  signOutTo?: string;
  signOutTabs?: readonly (readonly [string, string])[];
  customSignOut?: readonly string[];
  visitorHome?: string;
  visitorStart?: string;
  homeAfterLogin?: boolean;
  privateNotice?: string;
  guest?: readonly string[];
  guestRedirects?: readonly (readonly [string, string])[];
  inlineJoin?: string;
  sharedLogin?: boolean;
  inlineLinks?: readonly string[];
  signInPage?: string;
  /** What money is shown in; GBP without it. */
  currency?: string;
  /** The colour everything is drawn from, and its character. */
  theme?: ThemeSpec;
}

/** A screen that cannot be drawn, as when a `range` is over its cap, says why and leaves the rest of the app usable. */
class Guard extends Component<{ children: ReactNode }, { error?: Error }> {
  override state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <Screen padded>
        <View accessible accessibilityRole="alert">
          <Text>{error.message}</Text>
        </View>
        <Button title="Retry" onPress={() => this.setState({ error: undefined })} />
      </Screen>
    );
  }
}

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();
/** The tab bar where a tab has an icon over its name. */
const TAB_WITH_ICON = 58;
const TABS = '_tabs';
const QUESTIONS = '_questions';
const SIGN_IN = '_signin';

interface LayoutProps {
  children: ReactNode;
  options: { title?: string; headerRight?: (props: object) => ReactNode };
  navigation: { canGoBack(): boolean; goBack(): void };
  route: { key: string; name: string; params?: Readonly<Record<string, unknown>> };
}

/**
 * Around every screen. Wider than a phone there is no header bar: the screen is told its title and how to get
 * back, and draws them in its own column.
 */
function Paged({ children, options, navigation, route, pushed, sidebar, visitor }: LayoutProps & { pushed: boolean; sidebar: boolean; visitor?: boolean }) {
  const wide = useMedium();
  // Navigating to the same screen can change its arguments without changing its GET path.
  // Load it afresh so a revision returned by a save is never compared with the previous read.
  const { app, tabs } = useFrame();
  // A deep link can push a tab that is hidden for this role.
  const hiddenTab = pushed && tabs !== undefined && app.tabs?.includes(route.name);
  const notice = route.name === app.visitorHome && route.params?.$redirect === true ? app.privateNotice : undefined;
  const screen = app.screens.find((screen) => screen.name === route.name);
  const { params, standalone } = screen ?? {};
  // Pushed app screens cover the ordinary bottom bar. Leave the tab navigator
  // itself and internal routes alone, and use the same filtered tabs as the sidebar.
  const customEntry = route.name === SIGN_IN && app.screens.some(page =>
    page.standalone && (page.name === app.signInPage || page.name === app.inlineJoin));
  const publicTabs = visitor && !standalone && !customEntry ? visitorMenu(app) : undefined;
  const showTabs = pushed && !!screen && !!tabs && !sidebar && !standalone;
  // A visitor landing sits on top of sign-in so its own entry button can pop
  // there. Keep Back if it leads somewhere else or that button is unavailable.
  const entry = useNavigationState(state => {
    if (state.routes[0]?.name !== SIGN_IN) return false;
    const first = state.routes[1];
    if (first?.key === route.key) return route.name === app.visitorStart || route.name === app.visitorHome;
    // Returning home from a refused link should not offer a trip straight
    // back to the refusal. Keep Back for an explicit visit to the same page.
    return route.name === app.visitorStart && state.routes[2]?.key === route.key &&
      first?.name === app.visitorHome && !!first?.params && '$redirect' in first.params &&
      first.params.$redirect === true && app.screens.some(page => page.name === first.name && page.standalone);
  });
  const [links, setLinks] = useState(0);
  const signInLink = useCallback(() => {
    setLinks(count => count + 1);
    return () => setLinks(count => count - 1);
  }, []);
  const key = params && JSON.stringify(params.map((name) => route.params?.[name]));
  const page: Page = standalone ? { standalone } : {
    ...(wide && {
      sidebar,
      title: options.title ?? route.name,
      signInLink: entry ? signInLink : undefined,
      back: pushed && !hiddenTab && !(entry && links) && navigation.canGoBack() ? () => navigation.goBack() : undefined,
      right: options.headerRight?.({}),
    }),
    tabbed: showTabs || !!publicTabs?.length || (!pushed && !sidebar),
  };
  return (
    <PageContext value={page}>
      {notice && <View accessibilityRole="alert" style={styles.header}><Text>{notice}</Text></View>}
      <Guard key={key}>{children}</Guard>
      {showTabs && <AvailableTabs />}
      {publicTabs?.length ? <AvailableTabs visitor={publicTabs} /> : null}
    </PageContext>
  );
}

function visitorMenu(app: AppProps) {
  return app.visitorTabs?.filter(name => app.open?.includes(name) &&
    app.screens.some(page => page.name === name && opensWithoutParams(page)));
}

function AvailableTabs({ visitor }: { visitor?: readonly string[] }) {
  const { app, tabs } = useFrame();
  const navigation = useNavigation();
  const route = useRoute();
  const target = (name: string) => name === app.signInPage ? SIGN_IN : name;
  const { colors } = useTheme();
  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={{ backgroundColor: colors.surface }}>
      <View accessibilityRole="tablist" accessibilityLabel="Available tabs" style={styles.available}>
        {(visitor ?? tabs!).map(name => {
          const selected = !!visitor && target(name) === route.name;
          const icon = visitor && app.icons?.[name];
          return (
            <Pressable key={name} accessibilityRole="tab" aria-selected={selected} accessibilityState={{ selected }}
              onPress={() => navigation.dispatch(visitor ? StackActions.popTo(target(name)) : StackActions.popTo(TABS, { screen: name }))}
              style={({ pressed }: PressState) => [styles.availableTab, pressed && styles.pressed]}>
              {icon && <Icon name={icon} color={selected ? colors.primary : colors.muted} />}
              <RNText style={[styles.label, selected && styles.chosen, { textAlign: 'center', color: colors.text }]}>
                {app.labels?.[name] ?? app.screens.find(screen => screen.name === name)!.title}
              </RNText>
            </Pressable>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

/** The tabs a role sees. */
export const tabsFor = (app: AppProps, role: string | undefined): readonly string[] | undefined =>
  app.tabs?.filter((tab) => !app.tabRoles?.[tab] || (role !== undefined && app.tabRoles[tab].includes(role)));

/** What the back button says above the tabs: the title of the tab left, not the app's name. */
export const tabTitle = (app: AppProps, role: string | undefined, focused: string | undefined): string => {
  const name = focused ?? app.roleHomes?.find(([who]) => who === role)?.[1] ?? app.home ?? tabsFor(app, role)?.[0];
  return app.screens.find((screen) => screen.name === name)?.title ?? app.name;
};

/** What the navigators below share; `asks` is set when flows can ask this person something. */
// The navigation tree is replaced on sign-in, sign-out and account changes.
function Choices({ children }: { children: ReactNode }) {
  const choices = useState<SharedChoices>(() => new Map());
  return <ChoiceContext value={choices}>{children}</ChoiceContext>;
}

const Frame = createContext<{ app: AppProps; asks: boolean; role?: string; tabs?: readonly string[] } | undefined>(undefined);
const useFrame = () => useContext(Frame)!;

/** A refusal reached directly has no allowed previous page to pop to. */
export function useRefusalExit() {
  const { app, tabs } = useFrame();
  const navigation = useNavigation();
  const route = useRoute();
  return (target?: string, params?: object) => {
    const state = navigation.getState();
    if (!state) return;
    if (target) {
      // Direct refusals deliberately leave no private navigator underneath.
      if (tabs?.includes(target) && !state.routes.some(entry => entry.name === TABS)) {
        const tab = { name: target, params };
        navigation.dispatch(CommonActions.reset({ index: 0, routes: [{ name: TABS, state: { routes: [tab] } }] }));
      } else navigation.dispatch(CommonActions.navigate(target, params));
      return;
    }
    const visitor = state.routes[0]?.name === SIGN_IN;
    const redirected = route.params && '$redirect' in route.params && route.params.$redirect === true;
    if (visitor && redirected && app.visitorStart && app.visitorStart !== route.name) {
      navigation.dispatch(CommonActions.reset({ index: 1, routes: [{ name: SIGN_IN }, { name: app.visitorStart }] }));
    } else if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      const home = visitor ? SIGN_IN : app.tabs ? TABS : app.home;
      if (home && home !== route.name) navigation.dispatch(CommonActions.reset({ index: 0, routes: [{ name: home }] }));
    }
  };
}

function QuestionsButton() {
  const navigation = useNavigation<{ navigate(name: string): void }>();
  return (
    <Pressable accessibilityRole="button" onPress={() => navigation.navigate(QUESTIONS)} style={styles.header}>
      <Text bold>Questions</Text>
    </Pressable>
  );
}

const questionsHeader = () => <QuestionsButton />;

interface Question {
  id: string;
  question: string;
  createdAt: string;
}

/** What flows are waiting on this person's role to answer. */
function Questions() {
  const query = useQuery<Question[]>('/_asks');
  const answer = useMutation(async ({ id, reply }: { id: string; reply: 'yes' | 'no' }) => {
    await api(`/_asks/${encodeURIComponent(id)}`, { method: 'POST', body: { answer: reply } });
    await query.refresh();
  });
  return (
    <QueryScreen query={query}>
      {(questions) => (
        <List
          data={questions}
          keyExtractor={(entry) => entry.id}
          emptyMessage="Nothing is waiting for an answer"
          renderItem={(entry) => (
            <Card>
              <Text>{entry.question}</Text>
              <Button title="Yes" disabled={answer.pending} onPress={() => void answer.run({ id: entry.id, reply: 'yes' })} />
              <Button title="No" variant="secondary" disabled={answer.pending} onPress={() => void answer.run({ id: entry.id, reply: 'no' })} />
            </Card>
          )}
        />
      )}
    </QueryScreen>
  );
}

/** The header of a phone screen: part of the page rather than a bar across it. */
function useHeader() {
  const { colors } = useTheme();
  return {
    headerStyle: { backgroundColor: colors.background },
    headerShadowVisible: false,
    headerTitleStyle: { fontWeight: '800', color: colors.text },
  } as const;
}

/** What the sidebar reads of the stack. */
interface Where {
  index: number;
  routes: readonly { name: string; state?: { index?: number; routes: readonly { name: string }[] } }[];
}

export function showSidebar(app: AppProps, state: Where, firstTab = app.tabs?.[0]): boolean {
  const route = state.routes[state.index];
  const tabs = route?.state;
  const name = route?.name === TABS ? tabs?.routes[tabs.index ?? 0]?.name ?? app.home ?? firstTab : route?.name;
  return !app.screens.find(screen => screen.name === name)?.standalone;
}

/** The tabs of a wide screen, down its left side. */
function Sidebar({ state, dispatch }: { state: Where; dispatch: (action: NavigationAction) => void }): ReactElement {
  const { app, asks, tabs } = useFrame();
  const { colors, shape } = useTheme();
  const under = state.routes.find((route) => route.name === TABS)?.state;
  const asking = state.routes[state.index]?.name === QUESTIONS;
  const chosen = asking ? QUESTIONS : (under?.routes[under.index ?? 0]?.name ?? app.home ?? tabs![0]);
  const item = (name: string, title: string, go: NavigationAction) => {
    const selected = name === chosen;
    return (
      <Pressable
        key={name}
        accessibilityRole="tab"
        accessibilityState={{ selected }}
        aria-selected={selected}
        onPress={() => dispatch(go)}
        style={({ pressed, hovered }: PressState) => [
          styles.item,
          app.icons && styles.iconed,
          { borderRadius: Math.min(shape.button, 22) },
          hovered && { backgroundColor: colors.hover },
          selected && { backgroundColor: colors.highlight },
          pressed && styles.pressed,
        ]}
      >
        {app.icons && (app.icons[name] ? <Icon name={app.icons[name]} color={selected ? colors.primary : colors.muted} /> : <View style={styles.blank} />)}
        <RNText style={[type.body, selected ? styles.chosen : styles.other, { color: selected ? colors.text : colors.muted }]}>{title}</RNText>
      </Pressable>
    );
  };
  return (
    <SafeAreaView edges={['top', 'left', 'bottom']} style={[styles.sidebar, { backgroundColor: colors.surface, borderRightColor: colors.border }]}>
      <View style={styles.brand}>
        <View aria-hidden style={[styles.mark, { backgroundColor: colors.fill, borderRadius: Math.min(shape.control, 10) }]}>
          <RNText style={[type.heading, { color: colors.onFill }]}>{app.name.trim().charAt(0).toUpperCase()}</RNText>
        </View>
        <RNText style={[type.heading, styles.name, { color: colors.text }]}>{app.name}</RNText>
      </View>
      <View accessibilityRole="tablist" style={styles.items}>
        {tabs!.map((name) => item(name, app.labels?.[name] ?? app.screens.find((screen) => screen.name === name)!.title, StackActions.popTo(TABS, { screen: name })))}
        {asks && item(QUESTIONS, 'Questions', CommonActions.navigate(QUESTIONS))}
      </View>
    </SafeAreaView>
  );
}

// A fresh tab discards even edited drafts on a tab switch. Covering it
// with a detail screen keeps the current visit, as on ordinary tabs.
function TabVisit({ routeKey, fresh, children }: { routeKey: string; fresh: boolean; children: ReactNode }) {
  const navigation = useNavigation();
  const [visit] = useState(() => ({ snapshots: new Set<() => boolean>(), forms: new Set<() => boolean>() }));
  const [closed, setClosed] = useState(false);
  useLayoutEffect(() => navigation.addListener('state', ({ data: { state } }) => {
    if (state.routes[state.index]?.key === routeKey) setClosed(false);
    else if (fresh || (visit.snapshots.size && ![...visit.snapshots, ...visit.forms].some(editing => editing()))) setClosed(true);
  }), [navigation, routeKey, visit, fresh]);
  return closed ? null : <TabVisitContext value={visit}>{children}</TabVisitContext>;
}

function showSignOut(app: AppProps, name: string, visibleTabs?: readonly string[]) {
  if (app.signOutTo) return !app.customSignOut?.includes(name);
  return app.open?.includes(name) && !app.signOutTabs?.some(([tab, landing]) =>
    landing === name && visibleTabs?.includes(tab));
}

function Tabs() {
  const { app, asks, role, tabs } = useFrame();
  const { colors } = useTheme();
  const header = useHeader();
  const wide = useWide();
  const medium = useMedium();
  const bottom = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  return (
    <Tab.Navigator
      initialRouteName={app.home && tabs?.includes(app.home) ? app.home : undefined}
      screenLayout={(props) => (
        <TabVisit routeKey={props.route.key} fresh={!!app.freshTabs?.includes(props.route.name)}>
          <Paged {...(props as unknown as LayoutProps)} pushed={false} sidebar={wide} />
        </TabVisit>
      )}
      screenOptions={{
        ...header,
        headerShown: !medium,
        tabBarStyle: wide ? styles.gone : [{ backgroundColor: colors.surface, borderTopColor: colors.border }, app.icons && { height: TAB_WITH_ICON + bottom }],
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.muted,
        tabBarIconStyle: app.icons ? undefined : styles.noIcon,
        tabBarLabelStyle: styles.label,
        tabBarLabelPosition: app.icons ? 'below-icon' : 'beside-icon',
        headerRight: asks ? questionsHeader : undefined,
      }}
    >
      {tabs!.map((name) => {
        const screen = app.screens.find((entry) => entry.name === name)!;
        // The label stays; a screen may change its header title to what it loaded.
        const icon = app.icons?.[name];
        const tabBarIcon = icon ? ({ color }: { color: unknown }) => <Icon name={icon} color={String(color)} size={22} /> : () => null;
        return <Tab.Screen key={name} name={name} component={screen.component} options={{
          title: screen.hideTitle ? '' : screen.title,
          ...(screen.standalone && { headerShown: false, tabBarStyle: styles.gone }),
          tabBarLabel: app.labels?.[name] ?? screen.title,
          tabBarIcon,
          ...(role && showSignOut(app, name, tabs) && { headerRight: publicHeader(app.signOutTo ?? name, asks) }),
        }} />;
      })}
    </Tab.Navigator>
  );
}

function publicHeader(landing?: string, asks = false) {
  return function SignOutButton() {
    return (
      <>
        {asks && <QuestionsButton />}
        <Pressable accessibilityRole="button" onPress={() => void signOut(landing)} style={styles.header}>
          <Text bold>Sign out</Text>
        </Pressable>
      </>
    );
  };
}

// Never mount the guest form or forward its parameters to the signed-in destination.
function GuestRedirect() {
  const { app, tabs } = useFrame();
  const navigation = useNavigation();
  const route = useRoute();
  const target = app.guestRedirects?.find(([from]) => from === route.name)?.[1];
  const tab = target && tabs?.includes(target) ? target : undefined;
  const home = app.tabs ? TABS : app.home!;
  const page = target && !app.tabs?.includes(target) ? target : home;
  useEffect(() => {
    const destination = tab ? { name: TABS, state: { routes: [{ name: tab }] } } : { name: page };
    navigation.dispatch(CommonActions.reset({ index: 0, routes: [destination] }));
  }, [page, tab, navigation]);
  return null;
}

function Screens() {
  const { app, asks, role, tabs } = useFrame();
  const pushed = app.screens.filter((screen) => !tabs?.includes(screen.name));
  const header = useHeader();
  const wide = useWide();
  const medium = useMedium();
  const sidebar = wide && !!app.tabs;
  return (
    <Stack.Navigator
      layout={({ children, state, navigation }) => (
        <View style={styles.frame}>
          {sidebar && showSidebar(app, state, tabs?.[0]) ? <Sidebar state={state} dispatch={navigation.dispatch} /> : null}
          <View style={styles.page}>{children}</View>
        </View>
      )}
      screenLayout={(props) => <Paged {...(props as unknown as LayoutProps)} pushed sidebar={sidebar} />}
      screenOptions={{ ...header, headerShown: !medium }}
      initialRouteName={app.tabs ? TABS : app.home}
    >
      {app.tabs && (
        <Stack.Screen
          name={TABS}
          component={Tabs}
          options={({ route }) => ({ headerShown: false, title: tabTitle(app, role, getFocusedRouteNameFromRoute(route)) })}
        />
      )}
      {pushed.map((screen) => (
        <Stack.Screen
          key={screen.name}
          name={screen.name}
          component={role && app.guest?.includes(screen.name) ? GuestRedirect : screen.component}
          options={{
            // A pushed tab is absent from this role's menu. Leave its normal
            // title out of the refusal, while keeping actions and explicit title updates.
            title: screen.hideTitle || app.tabs?.includes(screen.name) ? '' : screen.title,
            ...(app.tabs?.includes(screen.name) && { headerBackVisible: false }),
            ...(screen.standalone && { headerShown: false }),
            headerRight: role && showSignOut(app, screen.name)
              ? publicHeader(app.signOutTo ?? (screen.params?.length ? undefined : screen.name), asks && screen.name === app.home)
              : asks && screen.name === app.home ? questionsHeader : undefined,
          }}
        />
      ))}
      {asks && <Stack.Screen name={QUESTIONS} component={Questions} options={{ title: 'Questions' }} />}
    </Stack.Navigator>
  );
}

function useNavigationTheme() {
  const { scheme, colors } = useTheme();
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  return {
    ...base,
    colors: { ...base.colors, primary: colors.primary, background: colors.background, card: colors.surface, text: colors.text, border: colors.border },
  };
}

function Navigation({ app: declared, user, destination }: { app: AppProps; user?: User; destination?: Destination }) {
  const [initialUser] = useState(user);
  const home = declared.roleHomes?.find(([role]) => role === user?.role)?.[1];
  const app = home ? { ...declared, home } : declared;
  const tabs = tabsFor(app, user?.role);
  // Preserve Back to the normal home, and never force a hidden tab into the navigator.
  const initialState = (() => {
    // Only the first mount should open a deep link. A role switch starts a fresh stack.
    if (app.roleHomes && user !== initialUser) return { routes: [{ name: app.tabs ? TABS : app.home! }] };
    if (!destination || !user || !app.screens.some(screen => screen.name === destination.name)) return;
    if (app.tabs?.includes(destination.name)) {
      if (tabs?.includes(destination.name)) return { routes: [{ name: TABS, state: { routes: [destination] } }] };
      return;
    }
    const root = app.tabs ? TABS : app.home;
    return { routes: root && root !== destination.name ? [{ name: root }, destination] : [destination] };
  })();
  const theme = useNavigationTheme();
  useRoleChanges(!!app.rolesMove && !!user);
  const asks = !!user && !!app.asked?.includes(user.role);
  return (
    <Frame value={{ app, asks, role: user?.role, tabs: tabsFor(app, user?.role) }}>
      <Choices>
        {/* So `go` to a tab works from a screen pushed above the tabs. */}
        <NavigationContainer key={app.roleHomes ? user?.role : undefined} theme={theme} navigationInChildEnabled initialState={initialState} linking={linking(app, tabsFor(app, user?.role), asks)}>
          <Screens />
        </NavigationContainer>
      </Choices>
    </Frame>
  );
}

function opensWithoutParams(screen: AppScreen) {
  return !screen.params?.some(param => !screen.optional?.includes(param));
}

/** The sign-in screen, with a way into the screens that need none. */
function Welcome() {
  const { app } = useFrame();
  const navigation = useNavigation<{ navigate(name: string): void }>();
  const focused = useIsFocused();
  const route = useRoute();
  const restricted = route.params && 'restricted' in route.params && route.params.restricted === true;
  const page = app.screens.find(screen => screen.name === app.inlineJoin && app.open?.includes(screen.name) && !screen.params?.length);
  const summary = app.screens.find(screen => screen.name === app.signInPage && app.open?.includes(screen.name) && !screen.params?.length);
  const Summary = summary?.component;
  const Inline = page?.component;
  const props = { navigation, route };
  // Keep the automatic link until the custom menu actually mounts a usable
  // equivalent. Several buttons can lead to one page and disappear separately.
  const [exits, setExits] = useState<readonly string[]>([]);
  const publicExit = useCallback((name: string) => {
    setExits(previous => [...previous, name]);
    return () => setExits(previous => {
      const index = previous.indexOf(name);
      return index < 0 ? previous : previous.filter((_, i) => i !== index);
    });
  }, []);
  // A standalone screen supplies its own exits, including when embedded in sign-in.
  const menu = summary?.standalone || page?.standalone ? undefined : visitorMenu(app);
  const links = (challenge: boolean) => app.open!.map((name) => {
    if (menu?.includes(name)) return null;
    if (!challenge && (exits.includes(name) || (page && app.inlineLinks?.includes(name)))) return null;
    const screen = app.screens.find(candidate => candidate.name === name);
    if (!screen || name === page?.name || name === summary?.name || !opensWithoutParams(screen)) return null;
    // A standalone fallback with its own separate visitor start, or a shared
    // refusal target, is reachable by redirect and explicit links.
    if (name === app.visitorHome && name !== app.visitorStart &&
        ((screen.standalone && app.visitorStart) || app.guestRedirects?.some(([, target]) => target === name))) return null;
    return <Button key={name} variant="secondary" title={screen.title} onPress={() => navigation.navigate(name)} />;
  });
  return (
    <PageContext value={CENTRED}>
      <SignIn name={app.name} sharedLogin={!!Inline && app.sharedLogin} notice={restricted ? app.privateNotice : undefined} links={links} standalone={summary?.standalone || page?.standalone}
        header={focused && summary?.standalone && Summary && (
          <PageContext value={{ inline: true }}>
            <Guard><Summary {...props} /></Guard>
          </PageContext>
        )}
        inline={focused && ((Summary && !summary?.standalone) || Inline) && (
          <PageContext value={{ inline: true, publicExit }}>
            {Summary && !summary?.standalone && <Guard><Summary {...props} /></Guard>}
            {Inline && page && !page.standalone && !page.hideTitle && <Text variant="heading">{page.title}</Text>}
            {Inline && <Inline {...props} />}
          </PageContext>
        )}
        passwords={app.passwords} usernames={app.usernames} emailLabel={app.emailLabel} signInLabels={app.signInLabels} signInBlank={app.signInBlank} signInError={app.signInError} />
    </PageContext>
  );
}

/** A link from another public screen returns to the one live credential form. */
function ReturnToSignIn() {
  const navigation = useNavigation<{ popToTop(): void }>();
  useEffect(() => navigation.popToTop(), [navigation]);
  return null;
}

function SignedOut({ app }: { app: AppProps }) {
  const theme = useNavigationTheme();
  const header = useHeader();
  const medium = useMedium();
  const navigation = useNavigationContainerRef<Record<string, undefined>>();
  // Registering leads on to the code, which the sign-in screen asks for.
  const { handed, initial, landing: requested } = useSignedOut() ?? {};
  const landing = requested ?? (initial ? visitorStart(app, Platform.OS === 'web' ? window.location.pathname : '/') : undefined);
  const target = app.screens.find((screen) => screen.name === landing && app.open?.includes(screen.name));
  const initialState = target && target.name !== app.signInPage && opensWithoutParams(target)
    ? { routes: [{ name: SIGN_IN }, { name: target.name }] }
    : undefined;
  useEffect(() => {
    if (handed && navigation.isReady() && navigation.getCurrentRoute()?.name !== SIGN_IN) navigation.dispatch(StackActions.popTo(SIGN_IN));
  }, [handed, navigation]);
  return (
    <Frame value={{ app, asks: false }}>
      <Choices>
        <NavigationContainer ref={navigation} theme={theme} initialState={initialState} linking={publicLinking(app)}>
          <Stack.Navigator
            screenLayout={(props) => <Paged {...(props as unknown as LayoutProps)} pushed visitor sidebar={false} />}
            screenOptions={{ ...header, headerShown: !medium }}
          >
            <Stack.Screen name={SIGN_IN} component={Welcome} options={{ headerShown: false, title: app.name }} />
            {app.screens
              .filter((screen) => app.open!.includes(screen.name))
              .map((screen) => (
                <Stack.Screen key={screen.name} name={screen.name} component={screen.name === app.signInPage ? ReturnToSignIn : screen.component} options={{ title: screen.hideTitle ? '' : screen.title, ...(screen.standalone && { headerShown: false }) }} />
              ))}
          </Stack.Navigator>
        </NavigationContainer>
      </Choices>
    </Frame>
  );
}

const CENTRED: Page = { centred: true };

/** What React Native has no way to say: the page behind the app, and a ring round what the keyboard is on. */
function PageStyles() {
  const { colors, scheme, shape } = useTheme();
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const style = document.createElement('style');
    // What is drawn outside React, such as a dialog, takes the theme from these.
    const tokens = {
      surface: colors.surface, text: colors.text, border: colors.border, primary: colors.primary, 'on-primary': colors.onPrimary,
      fill: colors.fill, 'on-fill': colors.onFill,
      danger: colors.danger, 'on-danger': colors.onDanger, card: `${shape.card}px`, button: `${Math.min(shape.button, 24)}px`,
    };
    style.textContent = [
      `:root{${Object.entries(tokens).map(([name, value]) => `--lakon-${name}:${value}`).join(';')}}`,
      `html,body{background:${colors.background};color-scheme:${scheme};-webkit-font-smoothing:antialiased}`,
      `:focus-visible{outline:2px solid ${colors.primary} !important;outline-offset:2px}`,
    ].join('');
    document.head.appendChild(style);
    return () => style.remove();
  }, [colors, scheme, shape.card, shape.button]);
  return null;
}

export function LakonApp(app: AppProps) {
  // Before anything below formats an amount.
  if (app.currency) setCurrency(app.currency);
  const color = app.theme?.color ?? DEFAULT_COLOR;
  const character = app.theme?.character;
  const theme = useMemo(() => makeTheme({ color, character }), [color, character]);
  return (
    <ErrorsAbove value={!!app.errorsAbove}>
      <ThemeContext value={theme}>
        <PageStyles />
        <SafeAreaProvider>
          {app.roles ? (
            // Sign-in is a card in the middle of the page; the app inside says otherwise for itself.
            <PageContext value={CENTRED}>
              {/* Someone else signing in starts from the first screen. */}
              <Session name={app.name} roles={app.roles} passwords={app.passwords} usernames={app.usernames} signInLabels={app.signInLabels} signInBlank={app.signInBlank} signInError={app.signInError} signedOut={app.open ? <SignedOut app={app} /> : undefined}>
                {(user, destination) => <Navigation key={user.id} app={app} user={user} destination={destination} />}
              </Session>
            </PageContext>
          ) : (
            <Navigation app={app} />
          )}
          <StatusBar style="auto" />
        </SafeAreaProvider>
      </ThemeContext>
    </ErrorsAbove>
  );
}

const styles = StyleSheet.create({
  header: { minHeight: MIN_TOUCH, justifyContent: 'center', paddingHorizontal: spacing.md },
  available: { flexDirection: 'row', flexWrap: 'wrap' },
  availableTab: { minHeight: MIN_TOUCH, flex: 1, minWidth: 72, justifyContent: 'center', alignItems: 'center', padding: spacing.xs },
  noIcon: { display: 'none' },
  iconed: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', gap: spacing.md },
  blank: { width: 20 },
  label: { fontSize: 13, fontWeight: '600' },
  gone: { display: 'none' },
  frame: { flex: 1, flexDirection: 'row' },
  page: { flex: 1 },
  sidebar: { width: SIDEBAR, borderRightWidth: 1, paddingHorizontal: spacing.md },
  brand: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xl, paddingHorizontal: spacing.sm },
  mark: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  name: { flexShrink: 1 },
  items: { gap: spacing.xs },
  item: { minHeight: MIN_TOUCH, justifyContent: 'center', paddingHorizontal: spacing.md },
  chosen: { fontWeight: '700' },
  other: { fontWeight: '500' },
  pressed: { opacity: 0.7 },
});
