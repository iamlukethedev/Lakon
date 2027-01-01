import { HeaderHeightContext } from '@react-navigation/elements';
import { NavigationContext } from '@react-navigation/native';
import { Children, createContext, Fragment, isValidElement, useCallback, useContext, useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text as RNText,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaInsetsContext, SafeAreaView } from 'react-native-safe-area-context';
import { Button } from './controls';
import { GridContext, InScrollContext, ListInsetContext, RefreshContext, reveal, RevealContext, ScreenDataContext, type Placed } from './context';
import { Appear, EmptyState, ListPlaceContext, Loading, PageContext, RoomyContext, Text, through, useRoomy, type PressState } from './display';
import { MEDIUM, MIN_TOUCH, SIDEBAR, spacing, type, useTheme, useWide } from './theme';
import { ToastView } from './toast';
import type { Query } from './types';

interface ScreenBodyProps {
  children: ReactNode;
  scroll?: boolean;
  padded?: boolean;
  refresh?: { refreshing: boolean; onRefresh: () => void };
  /** The last thing on the screen is a list, which scrolls under the home indicator. */
  listAtEnd?: boolean;
  /** A list is coming: the column is as wide while it loads as it will be. */
  list?: boolean;
}

/** How far a list reaches out of a centred column, so that it scrolls with the pointer anywhere. */
const GutterContext = createContext(0);

/** The title of a wide screen, in its column, with the way back above it. */
function PageHeader() {
  const { colors } = useTheme();
  const { title, back, right } = useContext(PageContext);
  if (title === undefined || (!title && !back && !right)) return null;
  return (
    <View style={styles.header}>
      {back && (
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={back} style={({ pressed, hovered }: PressState) => [styles.back, (pressed || hovered) && styles.faded]}>
          <RNText style={[type.body, styles.backText, { color: colors.primary }]}>{'\u2190  Back'}</RNText>
        </Pressable>
      )}
      <View style={styles.titleRow}>
        <RNText accessibilityRole="header" style={[type.display, styles.title, { color: colors.text }]}>
          {title}
        </RNText>
        {right}
      </View>
    </View>
  );
}

function ScreenBody({ children, scroll = false, padded = true, refresh, listAtEnd = false, list = false }: ScreenBodyProps) {
  const { colors, shape } = useTheme();
  // KeyboardAvoidingView measures relative to its parent, so it needs the header height.
  // Zero outside a navigator.
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const inset = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const page = useContext(PageContext);
  // Above a tab bar there is nothing at the foot of the phone to keep clear of.
  const bottom = page.tabbed ? 0 : inset;
  const wide = useWide();
  const window = useWindowDimensions().width;
  const [measured, setMeasured] = useState<number>();
  const [asked, setRoomy] = useState(false);
  const roomy = list || asked;
  const ask = useCallback(() => setRoomy(true), []);
  const medium = window >= MEDIUM;
  const card = !!page.centred && medium;
  const column = roomy ? 1040 : 720;
  // Wider than a phone, the column is centred, with its title at its head.
  const width = measured ?? window - (page.sidebar ? SIDEBAR : 0);
  const gutter = medium && !page.centred ? Math.max(wide ? spacing.xxl : spacing.lg, (width - column) / 2) : 0;
  const content = [styles.content, padded && styles.padded];
  // iOS scroll views move the focused field clear of the keyboard themselves.
  const avoid = !(scroll && Platform.OS === 'ios');
  // Of a tall box of text they clear only the line being typed.
  const ios = scroll && Platform.OS === 'ios';
  const scroller = useRef<ScrollViewInstance>(null);
  const offset = useRef(0);
  const clear = useCallback((field: Placed) => {
    const show = (keyboardTop: number) => {
      const view = scroller.current;
      if (view) reveal(field, view as unknown as Placed, keyboardTop, offset.current, (y) => view.scrollTo({ y, animated: true }));
    };
    const open = Keyboard.metrics();
    if (open?.height) {
      // It is up already, from another box.
      const frame = requestAnimationFrame(() => show(open.screenY));
      return () => cancelAnimationFrame(frame);
    }
    const shown = Keyboard.addListener('keyboardDidShow', (event) => {
      shown.remove();
      show(event.endCoordinates.screenY);
    });
    return () => shown.remove();
  }, []);
  // A sign-in card is the same children, in the middle of the page.
  const inside = page.centred ? (
    <Appear style={card ? [styles.signIn, { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: shape.line, borderRadius: shape.card, ...(shape.shadow !== undefined && { boxShadow: shape.shadow }) }] : styles.phoneIn}>
      {children}
    </Appear>
  ) : (
    children
  );

  return (
    <SafeAreaView
      // With its title in the column there is no header bar above to keep clear of the status bar.
      edges={[...(page.standalone || page.title !== undefined ? (['top'] as const) : []), ...(scroll || listAtEnd || page.tabbed ? [] : (['bottom'] as const)), 'left', 'right']}
      style={[styles.fill, { backgroundColor: colors.background }]}
      onLayout={(event) => setMeasured(event.nativeEvent.layout.width)}
    >
      <KeyboardAvoidingView style={styles.fill} behavior="padding" enabled={avoid} keyboardVerticalOffset={headerHeight}>
        <RevealContext value={ios ? clear : undefined}>
          <InScrollContext value={scroll}>
            <RefreshContext value={scroll ? undefined : refresh}>
              <RoomyContext value={ask}>
                {scroll ? (
                  <ScrollView
                    testID="screen-scroll"
                    style={styles.fill}
                    contentContainerStyle={[
                      content,
                      styles.grow,
                      { paddingBottom: bottom + (padded ? spacing.lg : 0) },
                      gutter > 0 && [styles.wide, { paddingHorizontal: gutter }],
                      card && styles.middle,
                    ]}
                    keyboardShouldPersistTaps="handled"
                    automaticallyAdjustKeyboardInsets
                    {...(ios && {
                      ref: scroller,
                      onScroll: (event) => void (offset.current = event.nativeEvent.contentOffset.y),
                      scrollEventThrottle: 16,
                    })}
                    refreshControl={
                      refresh && <RefreshControl {...refresh} tintColor={colors.muted} colors={[colors.primary]} progressBackgroundColor={colors.surface} />
                    }
                  >
                    <PageHeader />
                    {inside}
                  </ScrollView>
                ) : (
                  <ListInsetContext value={listAtEnd ? bottom : 0}>
                    <GutterContext value={gutter}>
                      <View style={[styles.fill, content, listAtEnd && styles.toEnd, gutter > 0 && [styles.wideFixed, { paddingHorizontal: gutter }]]}>
                        <PageHeader />
                        {children}
                      </View>
                    </GutterContext>
                  </ListInsetContext>
                )}
              </RoomyContext>
            </RefreshContext>
          </InScrollContext>
        </RevealContext>
      </KeyboardAvoidingView>
      <ToastView />
    </SafeAreaView>
  );
}

export function Screen(props: { children: ReactNode; scroll?: boolean; padded?: boolean; listAtEnd?: boolean }): ReactElement {
  if (useContext(PageContext).inline) return <>{props.children}</>;
  return <ScreenBody {...props} />;
}

/**
 * A Screen that shows loading and error-with-retry states until the query has data.
 * Pull to refresh is wired into the scroll view, or into any scrollable List inside it.
 */
export function QueryScreen<T>({
  query,
  errorAction,
  children,
  scroll,
  padded,
  listAtEnd,
  roomy,
}: {
  /** It will ask for the wide column once it has loaded, so it loads in it. */
  roomy?: boolean;
  query: Query<T>;
  errorAction?: ReactNode;
  children: (data: T) => ReactNode;
  scroll?: boolean;
  padded?: boolean;
  listAtEnd?: boolean;
}): ReactElement {
  const { colors, shape } = useTheme();
  const wide = useWide();
  // A wide screen has its way back above the title already.
  const navigation = useContext(NavigationContext);
  const page = useContext(PageContext);
  const headed = page.back !== undefined;
  // Sign-in already supplies the scroll view and keyboard handling.
  const Body = page.inline ? Screen : ScreenBody;

  if (query.data === undefined) {
    return (
      <Body padded list={roomy ?? listAtEnd}>
        <View style={query.error === undefined ? styles.fill : styles.center}>
          {query.error === undefined ? (
            <Loading />
          ) : (
            <>
              <View accessibilityRole="alert" accessible>
                <Text>{query.error}</Text>
              </View>
              {!query.final ? (
                <Button title="Retry" onPress={query.retry} />
              ) : (
                <>
                  {!page.standalone && !headed && navigation?.canGoBack() && <Button title="Back" onPress={() => navigation.goBack()} />}
                  {errorAction}
                </>
              )}
            </>
          )}
        </View>
      </Body>
    );
  }

  return (
    <Body
      scroll={scroll}
      padded={padded}
      listAtEnd={listAtEnd}
      list={roomy}
      refresh={{ refreshing: query.refreshing, onRefresh: () => void query.refresh() }}
    >
      {query.error !== undefined && (
        <View
          accessible
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={[styles.banner, { backgroundColor: colors.tone.danger.bg, borderRadius: Math.min(shape.control, 22) }]}
        >
          <Text tone="danger">{`Couldn’t refresh. ${query.error}`}</Text>
        </View>
      )}
      <ScreenDataContext value={query}>
        {Platform.OS === 'web' ? (
          // What has arrived eases in. Phones have the navigator's own transitions.
          <Appear style={[{ gap: wide ? spacing.lg : spacing.md }, scroll ? {} : styles.fill]}>{children(query.data)}</Appear>
        ) : (
          children(query.data)
        )}
      </ScreenDataContext>
    </Body>
  );
}

/**
 * A key for each row. Two may not share one, or what one holds, such as typed text, could pass to the other: those
 * that would are told apart by all they hold.
 */
function apart<T>(data: readonly T[], keyExtractor: (item: T, index: number) => string): string[] {
  const keys = data.map(keyExtractor);
  if (new Set(keys).size === keys.length) return keys;
  const times = new Map<string, number>();
  for (const key of keys) times.set(key, (times.get(key) ?? 0) + 1);
  const seen = new Map<string, number>();
  return keys.map((key, index) => {
    if (times.get(key) === 1) return key;
    const full = `${key} ${JSON.stringify(data[index])}`;
    const before = seen.get(full) ?? 0;
    seen.set(full, before + 1);
    return before ? `${full} ${before}` : full;
  });
}

interface ListProps<T> {
  data: readonly T[];
  keyExtractor: (item: T, index: number) => string;
  renderItem: (item: T) => ReactElement;
  /** Without one, an empty list shows nothing. */
  emptyMessage?: string;
  /** Set to false inside a scrolling parent. */
  scrollable?: boolean;
  /** Each row is told its number, from 1, to show before what it holds. */
  numbered?: boolean;
}

/** A direct list contributes one cell per item. Keep them under one parent so moving between rows preserves edits. */
export function Grid({ columns, children }: { columns: number; children: ReactNode }): ReactElement {
  useRoomy();
  const width = `${100 / Math.max(1, Math.floor(columns))}%` as const;
  const cell = (content: ReactNode, key?: string) => (
    <View key={key} style={[styles.cell, { width }, through]}>
      <GridContext value>{content}</GridContext>
    </View>
  );
  return (
    <View style={styles.grid}>
      {Children.map(children, child => {
        if (child == null) return null;
        if (!isValidElement<ListProps<unknown>>(child) || child.type !== List) return cell(child);
        const { data, keyExtractor, renderItem, numbered, emptyMessage } = child.props;
        if (!data.length) return emptyMessage === undefined ? null : cell(<EmptyState message={emptyMessage} />);
        const keys = apart(data, keyExtractor);
        return data.map((item, index) => cell(
          <ListPlaceContext value={{ first: true, last: true, cell: true, ...(numbered && { number: index + 1 }) }}>
            {renderItem(item)}
          </ListPlaceContext>,
          keys[index],
        ));
      })}
    </View>
  );
}

export function List<T>({
  data,
  keyExtractor,
  renderItem,
  emptyMessage,
  scrollable = true,
  numbered = false,
}: ListProps<T>): ReactElement {
  const inScroll = useContext(InScrollContext);
  const refresh = useContext(RefreshContext);
  const inset = useContext(ListInsetContext);
  const { colors } = useTheme();
  const gutter = useContext(GutterContext);
  const wide = useWide();
  const virtual = scrollable && !inScroll;
  const keys = apart(data, keyExtractor);
  // The list that is the screen makes it a wide one; a list among a form and details does not.
  useRoomy(virtual);
  const row = (item: T, index: number) => (
    <ListPlaceContext value={{ first: index === 0, last: index === data.length - 1, ...(numbered && { number: index + 1 }) }}>{renderItem(item)}</ListPlaceContext>
  );

  if (!virtual) {
    return (
      <View>
        {data.length === 0 ? (
          emptyMessage !== undefined && <EmptyState message={emptyMessage} />
        ) : (
          data.map((item, index) => <Fragment key={keys[index]}>{row(item, index)}</Fragment>)
        )}
      </View>
    );
  }

  return (
    <InScrollContext value>
      {/* Around the list, not on it: with a pull to refresh, a list's own style is applied twice on the web. */}
      <View style={[styles.fill, gutter > 0 && { marginHorizontal: -gutter }]}>
        <FlatList
          testID="list"
          style={styles.fill}
          contentContainerStyle={[styles.grow, { paddingBottom: inset }, gutter > 0 && { paddingHorizontal: gutter }, wide && { paddingBottom: inset + spacing.xl }]}
          data={data}
          keyExtractor={(_, index) => keys[index]!}
          renderItem={({ item, index }) => row(item, index)}
          ListEmptyComponent={emptyMessage === undefined ? undefined : <EmptyState message={emptyMessage} />}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={
            refresh && <RefreshControl {...refresh} tintColor={colors.muted} colors={[colors.primary]} progressBackgroundColor={colors.surface} />
          }
        />
      </View>
    </InScrollContext>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: spacing.md, marginHorizontal: -spacing.md / 2 },
  cell: { paddingHorizontal: spacing.md / 2 },
  fill: { flex: 1 },
  grow: { flexGrow: 1 },
  content: { gap: spacing.md },
  padded: { padding: spacing.lg },
  wide: { gap: spacing.lg, paddingTop: spacing.xxl, paddingBottom: spacing.xxl * 2 },
  wideFixed: { gap: spacing.lg, paddingTop: spacing.xxl, paddingBottom: 0 },
  middle: { justifyContent: 'center', alignItems: 'center', paddingVertical: spacing.xxl },
  signIn: { width: '100%', maxWidth: 420, padding: spacing.xxl, gap: spacing.md },
  phoneIn: { gap: spacing.md, paddingTop: spacing.xxl * 2 },
  header: { gap: spacing.xs },
  back: { minHeight: MIN_TOUCH, alignSelf: 'flex-start', justifyContent: 'center' },
  backText: { fontWeight: '600' },
  faded: { opacity: 0.7 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  title: { flexShrink: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg },
  banner: { padding: spacing.md },
  toEnd: { paddingBottom: 0 },
});
