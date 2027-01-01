// What generated screens share, built on the app's ui library.
import { Children, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Image, Pressable, Text as RNText, StyleSheet, View } from 'react-native';

import {
  Badge,
  Button,
  Card,
  Checkbox,
  formatDate,
  formatMoney,
  formatMoneyWhole,
  formatPercent,
  formatDecimal,
  formatDecimal2,
  formatDecimal3,
  formatTime,
  formatWeekday,
  RowContext,
  ScreenDataContext,
  showToast,
  StatTile,
  SwitchField,
  Text,
  timeAgo,
  useForm,
  useMutation,
  type FieldBinding,
  type Form,
  type Query,
  type Rules,
  type Tone,
  type Validator,
  type IconName,
} from '../ui';
import { fileUrl, photoHeaders } from '../shared/api';
import { useFocusEffect } from '@react-navigation/native';
import { ChoiceContext, GridContext, HeroContext, SnugContext, TabVisitContext } from '../ui/context';
import { ask } from '../ui/dialog';
import { ErrorsAbove, SharedLogin, ListPlaceContext, Loading, PageContext, through, useRowShape, type PressState } from '../ui/display';
import { inFront, onShown } from '../ui/query';
import { MIN_TOUCH, spacing, type, useTheme } from '../ui/theme';
import { blankable, eq, instant, maxNumber, minNumber, now, today } from './pure';

export * from './pure';

const MINUTE = 60_000;

/**
 * For a screen that reads `now` or `today`: draws it again at each full minute, or with `days` when the day has
 * turned, so that what it shows stays true. Nothing is loaded. It waits while the app is not in front.
 */
export function useClock(days?: 'days'): void {
  const read = useCallback(() => (days ? today() : String(Math.floor(Date.now() / MINUTE))), [days]);
  const [, setRead] = useState(read);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = (front: boolean) => {
      clearTimeout(timer);
      if (!front) return;
      // The same as last time draws nothing.
      setRead(read());
      timer = setTimeout(() => run(true), MINUTE - (Date.now() % MINUTE));
      // In Node, a timer alone does not keep a test or a script from ending.
      (timer as { unref?(): void }).unref?.();
    };
    run(inFront());
    const stop = onShown(run);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [read]);
}

const moment = () => ({ now: now(), today: today() });

/**
 * `now` and `today` as the paths of a screen ask with them: as they were when it was last come to, on this screen
 * or back to the app.
 */
export function useAskedAt(): { now: string; today: string } {
  const [asked, setAsked] = useState(moment);
  // Within the minute it is the same question still.
  const again = useCallback(() => setAsked((was) => (Math.floor(Date.parse(was.now) / MINUTE) === Math.floor(Date.now() / MINUTE) ? was : moment())), []);
  useFocusEffect(again);
  useEffect(() => onShown((front) => void (front && again())), [again]);
  return asked;
}

/** For a `view`: the data of the screen it is on, which its actions load again. */
export const useScreenData = () => useContext(ScreenDataContext);

/** A number that is not one, such as an average of nothing, shows as a dash. */
const numeric = (format: (value: number) => string) => blankable((value: number) => (Number.isFinite(value) ? format(value) : '–'));
export const money = numeric(formatMoney);
export const moneyWhole = numeric(formatMoneyWhole);
export const percent = numeric(formatPercent);
export const decimal = numeric(formatDecimal);
export const decimal2 = numeric(formatDecimal2);
export const decimal3 = numeric(formatDecimal3);
export const date = blankable(formatDate);
export const time = blankable(formatTime);
export const dateTime = blankable((value: string) => `${formatDate(value)}, ${formatTime(value)}`);
/** Like `timeAgo`, which only knows the past, and also "in 2 hours". */
export const ago = blankable((value: string) => {
  const minutes = Math.floor((instant(value) - Date.now()) / 60_000);
  if (minutes < 1) return timeAgo(value);
  const [count, unit] =
    minutes < 60 ? [minutes, 'minute'] : minutes < 60 * 24 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / (60 * 24)), 'day'];
  return `in ${count} ${unit}${count === 1 ? '' : 's'}`;
});
/** Chart labels are narrow, so a date there drops the year. */
export const shortDate = blankable((value: string) => formatDate(value).replace(/ \d{4}$/, ''));
export const weekday = blankable(formatWeekday);

/** Keep the first complete reply, including an explicit missing value, through live refreshes. */
export function useLoadedState<T>(ready: boolean, initial: () => T) {
  const tab = useContext(TabVisitContext);
  const [box, setBox] = useState<{ start: T; value: T }>();
  let current = box;
  if (!current && ready) {
    const start = initial();
    current = { start, value: start };
    setBox(current);
  }
  useLayoutEffect(() => {
    if (!tab) return;
    const edited = () => !eq(current?.start, current?.value);
    tab.snapshots.add(edited);
    return () => { tab.snapshots.delete(edited); };
  }, [tab, current]);
  const set = useCallback((next: T | ((previous: T) => T)) => {
    setBox(previous => {
      if (!previous) return previous;
      const value = typeof next === 'function' ? (next as (previous: T) => T)(previous.value) : next;
      return Object.is(previous.value, value) ? previous : { ...previous, value };
    });
  }, []);
  return [current?.value, set] as const;
}

/** Local controls edited alongside a loaded revision belong to the same visit. */
export function useVisitState<T>(initial: T) {
  const [value, set] = useLoadedState(true, () => initial);
  return [value as T, set] as const;
}

export function useSharedChoice<T extends string>(name: string, initial: T) {
  const [values, setValues] = useContext(ChoiceContext)!;
  const set = useCallback((next: T | ((current: T) => T)) => {
    setValues(previous => {
      const current = (previous.get(name) ?? initial) as T;
      const value = typeof next === 'function' ? next(current) : next;
      return current === value ? previous : new Map(previous).set(name, value);
    });
  }, [initial, name, setValues]);
  return [(values.get(name) ?? initial) as T, set] as const;
}

/** Several loads that are ready, fail, retry and refresh as one. */
/** What was picked while the list still has it, and its first item otherwise. */
export function usePickedId(picked: string | undefined, list: () => readonly { id: string }[]): string | undefined {
  const items = list();
  // Where nothing was picked, what is shown stays shown when the list comes back in another order.
  const [last, setLast] = useState<string>();
  const has = (id: string | undefined) => items.some((item) => item.id === id);
  const shown = has(picked) ? picked : has(last) ? last : items[0]?.id;
  if (shown !== undefined && shown !== last) setLast(shown);
  return shown;
}

export function combine<T extends unknown[]>(...queries: { [K in keyof T]: Query<T[K]> }): Query<T> {
  const list = queries as Query<unknown>[];
  // One that has nothing to ask for, for want of a pick, holds nobody up.
  const ready = list.every((query) => query.skipped || query.data !== undefined);
  return {
    data: ready ? (list.map((query) => query.data) as T) : undefined,
    error: list.find((query) => query.error !== undefined)?.error,
    final: list.find((query) => query.error !== undefined)?.final,
    refreshing: list.some((query) => query.refreshing),
    refresh: async () => {
      await Promise.all(list.map((query) => query.refresh()));
    },
    retry: () => list.forEach((query) => query.retry()),
    setData: (data) => list.forEach((query, index) => query.setData(data?.[index])),
    latest: () => {
      const all = list.map((query) => query.latest());
      return {
        data: all.every((one, index) => list[index]!.skipped || one.data !== undefined) ? (all.map((one) => one.data) as T) : undefined,
        error: all.find((one) => one.error !== undefined)?.error,
        stale: all.some((one) => one.stale),
      };
    },
  };
}

/**
 * Like `combine`, for a screen where `follows` marks the queries that a `state` changes. Once the screen has
 * been shown it stays up while those are asked for again: each has a `Pending` where it is first read.
 */
export function useCombined<T extends unknown[]>(queries: { [K in keyof T]: Query<T[K]> }, follows: boolean[]): Query<T> {
  const list = queries as Query<unknown>[];
  const [shown, setShown] = useState(false);
  const waits = (query: Query<unknown>, index: number) => !query.skipped && query.data === undefined && !(shown && follows[index]);
  const ready = !list.some(waits);
  if (ready && !shown) setShown(true);
  const all = combine<T>(...queries);
  const told = (query: Query<unknown>, index: number) => query.error !== undefined && !(shown && follows[index] && query.data === undefined);
  return {
    ...all,
    data: ready ? (list.map((query) => query.data) as T) : undefined,
    // A failure with nothing to show for it is told where its data would be.
    error: list.find(told)?.error,
    final: list.find(told)?.final,
    latest: () => {
      const now = list.map((query) => query.latest());
      return {
        data: now.every((one, index) => list[index]!.skipped || follows[index] || one.data !== undefined) ? (now.map((one) => one.data) as T) : undefined,
        error: now.find((one) => one.error !== undefined)?.error,
        stale: now.some((one) => one.stale),
      };
    },
  };
}

/** Stands where the first view that reads a query would be, while it loads or after it has failed. */
export function Pending({ query }: { query: Query<unknown> }): ReactElement | null {
  if (query.skipped || query.data !== undefined) return null;
  if (query.error === undefined) return <Loading rows={2} />;
  return (
    <View style={styles.pending}>
      <View accessibilityRole="alert" accessible>
        <Text>{query.error}</Text>
      </View>
      {!query.final && <Button title="Retry" onPress={query.retry} />}
    </View>
  );
}

/**
 * Keeps a form, and what is typed in it, while the data it reads is asked for again: `children` is then given the
 * last `values` there were. Until there are any, `pending` says what is being waited for.
 */
export function Keep<T extends unknown[]>({
  values,
  queries,
  pending = [],
  ready: there,
  children,
}: {
  values: { [K in keyof T]: T[K] | undefined };
  /** Those the values come from. */
  queries: Query<unknown>[];
  pending?: Query<unknown>[];
  /** Said where not all of the values are needed, as when one of two is asked for. */
  ready?: boolean;
  children: (values: T) => ReactNode;
}): ReactElement {
  const waiting = queries.some((query) => !query.skipped && query.data === undefined);
  // What was not asked for is not waited for: what reads it says so itself.
  const ready = there ?? (values.every((value) => value !== undefined) || (!waiting && queries.some((query) => query.skipped)));
  const from = queries.map((query) => query.data);
  const [last, setLast] = useState<{ from: unknown[]; values: T }>();
  if (ready && (!last || from.some((data, index) => data !== last.from[index]))) setLast({ from, values: values as T });
  // Nothing on its way: what was read is gone, as when a `when` no longer holds.
  else if (!ready && !waiting && last) setLast(undefined);
  // Where one of two is read, what was read before may not do for the branch taken now.
  const kept = waiting && there === undefined ? last?.values : undefined;
  // What was not asked for then, and has come since, is taken as it is now.
  const shown = ready ? (values as T) : (kept?.map((value, index) => (value === undefined ? values[index] : value)) as T | undefined);
  if (shown !== undefined) return <>{children(shown)}</>;
  return (
    <>
      {pending.map((query, index) => (
        <Pending key={index} query={query} />
      ))}
    </>
  );
}

/** What a query holds now, for an action that has outlived the render it started in. */
export function current<T>(query: Query<T>, rendered: T): T {
  const { data } = query.latest();
  return data === undefined ? rendered : data;
}

/** The state as last rendered or set, for the steps of an action. */
export function useLive<T extends object>(value: T) {
  const live = useRef(value);
  useLayoutEffect(() => {
    live.current = value;
  });
  return live;
}

/** A screen title that depends on loaded data or parameters. */
export function useTitle<T>(navigation: { setOptions(options: { title: string }): void }, data: T | undefined, title: (data: T) => string) {
  const text = data === undefined ? undefined : title(data);
  useLayoutEffect(() => {
    if (text !== undefined) navigation.setOptions?.({ title: text });
  }, [navigation, text]);
}

/** Resolves false when the person backs out, including by dismissing the dialog. */
export const confirm = (message: string, label: string, danger = false, cancel = 'Go back'): Promise<boolean> =>
  ask({ title: message, confirm: label, cancel, danger });

/** `min` and `max` of a money box, said as money: £0.10, not 0.1. */
export const minMoney =
  (min: number) =>
  (text: string): string | undefined =>
    minNumber(min)(text) && `Must be at least ${formatMoney(min)}`;

export const maxMoney =
  (max: number) =>
  (text: string): string | undefined =>
    maxNumber(max)(text) && `Must be at most ${formatMoney(max)}`;

export const toast = (message: string) => showToast(message);

/** A button that owns its action chain: busy until it ends, and one run at a time. */
/** One item of a list state: ticked while the list holds its value. */
export function Tick<T>({ label, value, picked, onChange }: { label: string; value: T; picked: readonly T[]; onChange: (next: T[]) => void }) {
  return (
    <Checkbox label={label} checked={picked.includes(value)} onChange={(on) => onChange(on ? [...picked, value] : picked.filter((other) => other !== value))} />
  );
}

/** Unticks what no list shows any more. Until the lists have loaded, \`shown\` is not known. */
export function Ticked<T>({ picked, shown, onChange }: { picked: readonly T[]; shown: readonly T[] | undefined; onChange: (next: T[]) => void }) {
  useEffect(() => {
    if (shown && picked.some((value) => !shown.includes(value))) onChange(picked.filter((value) => shown.includes(value)));
  });
  return null;
}

export function ActionSwitch({ label, value, run }: { label: string; value: boolean; run: (next: boolean) => Promise<void> }) {
  const action = useMutation(run);
  return <SwitchField label={label} value={value} disabled={action.pending} onChange={next => void action.run(next)} />;
}

export function ActionButton({
  label,
  opens,
  danger,
  quiet,
  bare,
  small,
  icon,
  disabled,
  run,
}: {
  label: string;
  opens?: string;
  danger?: boolean;
  /** Another button is the main one of its block. */
  quiet?: boolean;
  /** The `quiet` of a Lakon button: no fill and no line. */
  bare?: boolean;
  small?: boolean;
  icon?: IconName;
  disabled?: boolean;
  run: () => Promise<unknown>;
}) {
  const { publicExit } = useContext(PageContext);
  useLayoutEffect(() => {
    if (opens && !disabled) return publicExit?.(opens);
  }, [opens, disabled, publicExit]);
  const action = useMutation(run);
  return <Button title={label} icon={icon} small={small} outlined={quiet} variant={bare ? (danger ? 'bare-danger' : 'bare') : danger ? 'danger' : quiet ? 'secondary' : 'primary'} loading={action.pending} disabled={disabled} onPress={() => void action.run()} />;
}

export function Label({
  value,
  variant,
  tone,
  bold,
}: {
  value: string | null | undefined;
  variant?: 'title' | 'heading' | 'caption';
  tone?: Tone | 'muted';
  bold?: boolean;
}) {
  if (!value) return null;
  return (
    <Text variant={variant} tone={tone} bold={bold}>
      {value}
    </Text>
  );
}

/** How long after each failure a stored photo is asked for again. */
const RETRY_AFTER = [2_000, 10_000, 30_000];

/**
 * A picture at an https address, or one of the project's files. Its box is the same size before, while and after it loads, so nothing
 * moves; where it cannot load, the box says what it would have shown.
 */
export function Picture({
  uri,
  label,
  round,
  wide,
  square,
  blank,
  variant,
}: {
  uri: string | null | undefined;
  /** What it shows, for those who cannot see it. */
  label: string;
  round?: boolean;
  wide?: boolean;
  square?: boolean;
  /** Without a picture, keep the room of one, as a grey box. */
  blank?: boolean;
  /** `caption` is the small size. */
  variant?: 'title' | 'heading' | 'caption';
}): ReactElement | null {
  const { colors, shape } = useTheme();
  // Kept with the address, so that another one is tried afresh.
  const [failure, setFailure] = useState<{ uri: string; times: number; showing: boolean }>();
  // A stored photo is asked for again: the network may have dropped, or the server been restarting.
  useEffect(() => {
    if (!failure?.showing || !failure.uri.startsWith('/files/_p/') || failure.times > RETRY_AFTER.length) return undefined;
    const timer = setTimeout(() => setFailure({ ...failure, showing: false }), RETRY_AFTER[failure.times - 1]);
    return () => clearTimeout(timer);
  }, [failure]);
  if (!uri && !blank) return null;
  const small = variant === 'caption';
  const size = round
    ? { width: small ? 40 : 88, height: small ? 40 : 88 }
    : wide
      ? { alignSelf: 'stretch' as const, minWidth: small ? 160 : 240, aspectRatio: square ? 1 : small ? 4 : 16 / 6, ...(square && { maxWidth: 560 }) }
      : { width: small ? 64 : 320, maxWidth: '100%' as const, aspectRatio: small || square ? 1 : 4 / 3 };
  const corner = round ? 999 : Math.min(shape.card, small ? 8 : 24);
  if (!uri) return <View style={[styles.picture, size, { borderRadius: corner, backgroundColor: colors.highlight }]} />;
  const address = fileUrl(uri);
  const failed = address === undefined || (failure?.uri === uri && failure.showing);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      style={[styles.picture, size, { borderRadius: corner, backgroundColor: colors.highlight }]}
    >
      {failed && (small || round) ? (
        // Too small for words: a plain mark, the same for whatever it stood for.
        <View style={[styles.mark, { backgroundColor: colors.border }]} />
      ) : failed ? (
        <RNText numberOfLines={3} style={[type.caption, styles.instead, { color: colors.muted }]}>
          {label}
        </RNText>
      ) : (
        <Image
          accessibilityIgnoresInvertColors
          source={{ uri: address, headers: photoHeaders(uri) }}
          resizeMode="cover"
          onError={() => setFailure((last) => ({ uri, times: last?.uri === uri ? last.times + 1 : 1, showing: true }))}
          style={styles.filling}
        />
      )}
    </View>
  );
}

export function Tag({ value, tone = 'neutral', icon }: { value: string | null | undefined; tone?: Tone | 'muted'; icon?: IconName }) {
  const hero = useContext(HeroContext);
  if (!value) return null;
  const badge = <Badge label={value} tone={tone === 'muted' ? 'neutral' : tone} icon={icon} />;
  // In a hero, a line to itself: beside the tiles it would push one of them down.
  return hero ? <View style={styles.line}>{badge}</View> : badge;
}

export function Stat({ label, value, tone, icon }: { label: string; value: string | number; tone?: Tone | 'muted'; icon?: IconName }) {
  const grid = useContext(GridContext);
  const hero = useContext(HeroContext);
  // StatTile stretches along its parent's main axis, so give it a horizontal one.
  return (
    <View style={[styles.stat, through, grid && !hero && styles.share, hero && styles.heroStat]}>
      <StatTile label={label} value={value} tone={tone} icon={icon} />
    </View>
  );
}

/** The longest label that is kept whole: a word or three. */
const SHORT = 20;

export function Row({ spread, fill, buttons: pressable, children }: { spread?: boolean; fill?: boolean; /** It is written with a button, shown or not. */ buttons?: boolean; children: ReactNode }) {
  // In a list, a row written with a button is as tall without one as with it, so that rows do not differ.
  const inList = useContext(ListPlaceContext) !== undefined;
  const level = inList && spread && pressable;
  const parts = Children.toArray(children);
  // Tiles have no width of their own: they share the row, all as tall as the tallest.
  const tiles = parts.some((child) => (child as ReactElement).type === Stat);
  // What each button among them says. A phone's layout knows no longest word, so a short label beside other
  // things does not shrink at all, and buttons with nothing else beside them go on to the next line.
  const labels = parts.map((child) => {
    const { type: kind, props } = child as ReactElement<{ label?: string; title?: string }>;
    return kind === ActionButton ? props.label : kind === Button ? props.title : undefined;
  });
  const buttons = labels.filter((label) => label !== undefined).length;
  const only = buttons > 1 && buttons === parts.length;
  // A row of single-character keys can use part of the list inset for its touch targets.
  const keys = only && !spread && !fill && labels.every((label, index) => {
    const { small, icon } = (parts[index] as ReactElement<{ small?: boolean; icon?: string }>).props;
    return small && !icon && label && Array.from(label).length === 1;
  });
  // Three or more would leave the words beside them no room.
  const held = !only && buttons <= 2;
  // Words, more words and a button: the first words take the room, so that the rest stand together at the end.
  const led = spread && !fill && parts.length > 2 && labels[0] === undefined && labels[labels.length - 1] !== undefined;
  // Words with no box around them end where the words of other rows do.
  const last = parts[parts.length - 1] as ReactElement<{ quiet?: boolean; bare?: boolean; variant?: string }> | undefined;
  const flush = spread && labels[labels.length - 1] !== undefined && (last!.props.bare || last!.props.variant?.startsWith('bare'));
  return (
    <View testID="row" style={[styles.row, spread && styles.spread, fill && styles.top, tiles && styles.stretched, only && styles.wraps, keys && styles.keys, keys && inList && styles.listKeys, level && styles.level]}>
      <SnugContext value>
      {parts.map((child, index) => (
        // The child's own key holds its place, so an input is not remounted when a sibling appears.
        // A banner takes the room that is left: by itself it would be no wider than its smallest.
        <GridContext value={(child as ReactElement).type === Stat} key={(child as ReactElement).key ?? index}>
        <View
          style={[
            fill || (child as ReactElement).type === Stat || (child as ReactElement<{ wide?: boolean }>).props?.wide ? styles.share : (child as ReactElement).type === Tag || (held && labels[index] !== undefined && labels[index].length <= SHORT) ? styles.whole : styles.shrink,
            led && index === 0 && styles.lead,
            flush && index === parts.length - 1 && styles.flush,
            (child as ReactElement).type === Stat && through,
          ]}
        >
          {child}
        </View>
        </GridContext>
      ))}
      </SnugContext>
    </View>
  );
}

export function Column({ children }: { children: ReactNode }) {
  return <View style={styles.column}>{children}</View>;
}

/**
 * One entry of a list. Without `card` it looks like a library list row. `extra` holds the parts with
 * their own buttons, kept outside the pressable area so they stay separately reachable.
 */
export function Item(props: Parameters<typeof Entry>[0]): ReactElement {
  return (
    <SnugContext value>
      <Entry {...props} />
    </SnugContext>
  );
}

function Entry({
  children,
  extra,
  card,
  run,
  nested,
  boxed,
  leading,
}: {
  /** A small picture, icon or badge that leads the row, beside its texts. */
  leading?: ReactNode;
  children: ReactNode;
  extra?: ReactNode;
  card?: boolean;
  /** What it holds is a card already, so no row is drawn around it. */
  boxed?: boolean;
  run?: () => Promise<unknown>;
  /** The children themselves contain buttons. */
  nested?: boolean;
}): ReactElement {
  const { colors, shape } = useTheme();
  const place = useRowShape();
  const action = useMutation(async () => run?.());
  const row = [styles.item, { backgroundColor: colors.surface }, place];
  const position = useContext(ListPlaceContext);
  const spacingStyle = position?.cell ? through : [styles.spaced, through];
  // Text of its own, so that it is read with the row.
  const number = position?.number;
  // What stands before the row's words: its number, then its picture or icon.
  const numbered = (content: ReactNode) =>
    number === undefined && !leading ? (
      content
    ) : (
      <View style={styles.numbered}>
        {number !== undefined && (
          // The first three are the ones a ranking is read for.
          <View style={[styles.place, number <= 3 && { backgroundColor: colors.highlight }]}>
            <RNText style={[type.body, number <= 3 ? styles.top3 : styles.number, { color: colors.primary }]}>{number}</RNText>
          </View>
        )}
        {!!leading && <View testID="leading">{leading}</View>}
        <View style={[styles.share, styles.column]}>{content}</View>
      </View>
    );

  const press = (content: ReactNode, style: object | object[]) =>
    run ? (
      <Pressable
        accessible={!nested}
        accessibilityRole="button"
        accessibilityState={{ disabled: action.pending, busy: action.pending }}
        disabled={action.pending}
        onPress={() => void action.run()}
        style={({ pressed, hovered }: PressState) => [
          style,
          // A row lights up under the pointer; a card gets a ring.
          hovered && !card && !extra && { backgroundColor: colors.hover },
          hovered && card && !extra && { borderRadius: shape.card, boxShadow: `0px 0px 0px 2px ${colors.primary}` },
          (pressed || action.pending) && styles.pressed,
        ]}
      >
        {content}
      </Pressable>
    ) : (
      <View style={style}>{content}</View>
    );

  if (boxed) {
    // A list inside it starts its own rows.
    const inner = numbered(<ListPlaceContext value={undefined}>{children}</ListPlaceContext>);
    return (
      <View style={spacingStyle}>
        {press(inner, [styles.column, through])}
        {extra}
      </View>
    );
  }
  if (card) {
    // A list inside a card starts its own rows.
    const inner = numbered(<ListPlaceContext value={undefined}>{children}</ListPlaceContext>);
    const body = (
      <Card>
        {inner}
        {extra}
      </Card>
    );
    if (!run) return <View style={spacingStyle}>{body}</View>;
    if (!extra) return <View style={spacingStyle}>{press(<Card>{inner}</Card>, [styles.column, through])}</View>;
    return (
      <View style={spacingStyle}>
        <Card>
          {press(inner, styles.cardBody)}
          {extra}
        </Card>
      </View>
    );
  }
  if (!extra) return press(numbered(children), row);
  return (
    <View style={row}>
      {press(numbered(children), styles.column)}
      {extra}
    </View>
  );
}

export function FormBlock<V extends object>({
  button,
  initial: given,
  rules,
  submit,
  children,
  data,
  waiting = false,
  belongsTo,
  keyed,
  sent,
  required,
  messages,
  holds,
  snapshotSubmit,
  exact,
  secret,
  clearOnFailure,
  registration,
  sharedUsername,
  switchLabels,
  passwordFirst,
  passwordLast,
  firstOnly,
}: {
  firstOnly?: boolean;
  registration?: keyof V;
  sharedUsername?: keyof V;
  switchLabels?: readonly [string, string];
  passwordFirst?: boolean;
  passwordLast?: boolean;
  /** The fields that hold a password: see `useForm`. */
  secret?: readonly (keyof V)[];
  clearOnFailure?: readonly (keyof V)[];
  exact?: readonly (keyof V)[];
  /** The loaded values it sends without showing: see `useForm`. */
  holds?: readonly unknown[];
  snapshotSubmit?: boolean;
  /** What is said of a field, where its line has a message of its own. */
  messages?: Partial<Record<keyof V, string>>;
  /** The `rows` with `required`: nothing is sent until something in them is chosen. */
  required?: readonly (keyof V)[];
  /** The inputs the action sends under other names than the fields', so that what is said of one finds its field. */
  sent?: Readonly<Record<string, keyof V | ''>>;
  /** The fields that are one row for each item of a list. */
  keyed?: readonly (keyof V)[];
  /** The record that each of these fields starts from. */
  belongsTo?: Partial<Record<keyof V, unknown>>;
  /** Some of what it reads is being loaded again: it cannot be sent until that is there. */
  waiting?: boolean;
  /** The loaded data the initial values come from. */
  data?: readonly unknown[];
  button: string;
  /** A function where something starts from the clock, which is read as it was when the form opened. */
  initial: V | ((opened: { now: string; today: string }) => V);
  rules: (values: V) => Rules<V>;
  /** The action. It calls `reset` once every step has succeeded. */
  submit: (values: V, reset: Form<V>['reset']) => Promise<unknown>;
  children: (form: Form<V> & { registering: boolean }, values: V) => ReactNode;
}) {
  const [opened, setOpened] = useState(moment);
  const initial = typeof given === 'function' ? (given as (at: typeof opened) => V)(opened) : given;
  const checks = required
    ? (values: V): Rules<V> => {
        const all: Rules<V> = { ...rules(values) };
        // Asked after the rows' own rules: what is wrong in a box is said first.
        for (const name of required) all[name] = [...(all[name] ?? []), (rows) => (isChosen(rows, initial[name]) ? undefined : NOTHING_CHOSEN)];
        return all;
      }
    : rules;
  const errorsAbove = useContext(ErrorsAbove);
  const shared = useContext(SharedLogin);
  const login = shared && sharedUsername !== undefined ? { ...shared, username: sharedUsername } : undefined;
  const [joining, setJoining] = useState(false);
  const switching = login && switchLabels;
  const registering = !switching || joining;
  const form = useForm<V>({ login, errorsAbove, initialValues: initial, rules: checks, onSubmit: (values) => submit(values, reset), reinitializeOn: data, holds, snapshotSubmit, belongsTo, keyed, sent, messages, exact, secret, clearOnFailure, registration, passwordFirst, passwordLast, firstOnly });
  // Emptied, it is a form opened anew.
  const reset: Form<V>['reset'] = (kept) => {
    if (switching) setJoining(false);
    setOpened(moment());
    form.reset(kept);
  };
  return (
    <View style={styles.form}>
      {form.errors?.map((message, index) => (
        <View key={index} accessible accessibilityRole="alert"><Text tone="danger">{message}</Text></View>
      ))}
      {children({ ...form, reset, registering }, form.values)}
      {login && !joining && <Button title={login.label} onPress={form.signIn} disabled={waiting || form.submitting} />}
      {registering && <Button title={button} onPress={form.submit} loading={form.submitting} disabled={waiting} />}
      {switching && <Button title={switching[joining ? 1 : 0]} variant="secondary" disabled={waiting || form.submitting}
        onPress={() => { if (form.switchMode()) setJoining(!joining); }} />}
    </View>
  );
}

const NOTHING_CHOSEN = 'Nothing chosen yet, so nothing was sent';

/** Whether a box of any of `rows ... from` holds something else than it started with. */
function isChosen(rows: unknown, start: unknown): boolean {
  const was = new Map((start as Record<string, unknown>[]).map((row) => [row.$key, row]));
  const held = (value: unknown) => (value instanceof Date ? value.getTime() : typeof value === 'string' ? value.trim() : value);
  return (rows as Record<string, unknown>[]).some((row) => {
    const first = was.get(row.$key);
    return !!first && Object.keys(row).some((name) => held(row[name]) !== held(first[name]));
  });
}

type RowChecks<R> = Rules<R> | ((row: R) => Rules<R>);

const cellError = <R,>(check: Rules<R>, row: R, name: keyof R): string | undefined => {
  for (const validate of check[name] ?? []) {
    const error = validate(row[name]);
    if (error) return error;
  }
  return undefined;
};

/** The rule of a form's `rows`: how many there are, and every box of every row. */
export const rowRules =
  <R,>(check: RowChecks<R>, min: number, max: number | undefined, summary = false): Validator<R[]> =>
  (rows) => {
    if (rows.length < min) return `Add at least ${min}`;
    if (max !== undefined && rows.length > max) return `Use at most ${max}`;
    for (const row of rows) {
      const validators = typeof check === 'function' ? check(row) : check;
      const names = Object.keys(validators) as (keyof R)[];
      for (const name of names) {
        const problem = cellError(validators, row, name);
        if (problem) return summary ? problem : 'Check the rows';
      }
    }
    return undefined;
  };

type RowItem = { key: string; title: string };

/**
 * One row of boxes for each item of a list, such as an answer for each option: none to add or remove.
 * The values are matched to the items by id, so a row stays with its item when the list loads again.
 */
export function ItemRows<R extends { $key: string }, I extends RowItem = RowItem>({
  items,
  check,
  value,
  error,
  row: refused,
  onChange,
  children,
}: FieldBinding<R[]> & {
  items: readonly I[];
  check: RowChecks<NoInfer<R>>;
  children: (cell: <K extends keyof R>(name: K) => FieldBinding<R[K]>, item: I) => ReactNode;
}) {
  const { colors, shape } = useTheme();
  return (
    <View style={styles.form}>
      {items.map((item) => {
        const { key, title } = item;
        const row = value.find((other) => other.$key === key);
        return row === undefined ? null : (
          <View key={key} style={[styles.rowsRow, { borderColor: colors.border, borderRadius: Math.min(shape.card, 16) }]}>
            <Text bold>{title}</Text>
            <RowContext.Provider value={title}>
              {children((name) => ({
                value: row[name],
                error: error === undefined ? undefined : cellError(typeof check === 'function' ? check(row) : check, row, name),
                onChange: (next) => onChange(value.map((other) => (other.$key === key ? { ...other, [name]: next } : other))),
              }), item)}
            </RowContext.Provider>
            {refused && value[refused.index] === row && <Text tone="danger">{refused.problem}</Text>}
          </View>
        );
      })}
      {error === NOTHING_CHOSEN && <Text tone="danger">{error}</Text>}
    </View>
  );
}

/** The boxes of a form repeated for each item of a list, with a button to add one and one to take each away. */
export function Rows<R>({
  label,
  min,
  max,
  blank,
  check,
  addLabel,
  removeLabel = 'Remove',
  value,
  error,
  row: refused,
  onChange,
  children,
}: FieldBinding<R[]> & {
  /** What the two buttons say, where the form names them. */
  addLabel?: string;
  removeLabel?: string;
  label: string;
  min: number;
  max?: number;
  /** A row as it starts. */
  blank: NoInfer<R>;
  check: RowChecks<NoInfer<R>>;
  children: (cell: <K extends keyof R>(name: K) => FieldBinding<R[K]>) => ReactNode;
}) {
  const { colors, shape } = useTheme();
  const noun = label.charAt(0).toLowerCase() + label.slice(1);
  // A row keeps its key when one above it goes: a box may hold typed text of its own, which must not move.
  const [held, setHeld] = useState<{ keys: number[]; next: number }>({ keys: [], next: 0 });
  if (held.keys.length !== value.length) {
    const added = Math.max(0, value.length - held.keys.length);
    setHeld({ keys: [...held.keys.slice(0, value.length), ...Array.from({ length: added }, (_, at) => held.next + at)], next: held.next + added });
  }
  return (
    <View style={styles.form}>
      {value.map((row, index) => (
        <View key={held.keys[index] ?? index} style={[styles.rowsRow, { borderColor: colors.border, borderRadius: Math.min(shape.card, 16) }]}>
          <Text bold>{`${label} ${index + 1}`}</Text>
          <RowContext.Provider value={`${label} ${index + 1}`}>
            {children((name) => ({
              value: row[name],
              // Shown once the form has found something wrong with the rows.
              error: error === undefined ? undefined : cellError(typeof check === 'function' ? check(row) : check, row, name),
              onChange: (next) => onChange(value.map((other, at) => (at === index ? { ...other, [name]: next } : other))),
            }))}
          </RowContext.Provider>
          {refused?.index === index && <Text tone="danger">{refused.problem}</Text>}
          {value.length > min && (
            <Button title={removeLabel} accessibilityLabel={`Remove ${noun} ${index + 1}`} variant="secondary" onPress={() => {
              setHeld({ keys: held.keys.filter((_, at) => at !== index), next: held.next });
              onChange(value.filter((_, at) => at !== index));
            }} />
          )}
        </View>
      ))}
      {(value.length < min || (max !== undefined && value.length > max)) && <Text tone="danger">{error ?? ''}</Text>}
      {(max === undefined || value.length < max) && <Button title={addLabel ?? `Add ${noun}`} variant="secondary" onPress={() => onChange([...value, blank])} />}
    </View>
  );
}

const styles = StyleSheet.create({
  rowsRow: { gap: spacing.sm, borderWidth: 1, padding: spacing.md },
  picture: { overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  instead: { textAlign: 'center', padding: spacing.xs },
  mark: { width: '40%', aspectRatio: 1, borderRadius: 999 },
  filling: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
  pending: { alignItems: 'center', gap: spacing.sm },
  stat: { flexDirection: 'row' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  spread: { justifyContent: 'space-between', gap: spacing.md },
  // With the item's own padding, a 44 px button has 8 px above and below it.
  level: { minHeight: MIN_TOUCH, marginVertical: -spacing.xs },
  lead: { flexGrow: 1 },
  // A button with no box keeps this much room and a line at its sides: see `Button`.
  flush: { marginRight: -(spacing.xs + 1) },
  numbered: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  place: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  number: { fontWeight: '600' },
  top3: { fontWeight: '800' },
  shrink: { flexShrink: 1 },
  wraps: { flexWrap: 'wrap' },
  keys: { gap: spacing.xs / 2 },
  listKeys: { marginHorizontal: -spacing.md },
  // A badge or a short button is a word or two: the text beside it gives way, so that it does not stick out past the row.
  whole: { flexShrink: 0, maxWidth: '60%' },
  share: { flex: 1 },
  stretched: { alignItems: 'stretch' },
  // Not beside `share`: a phone reads `flex` as a basis of nothing, whatever basis is written over it.
  heroStat: { flexGrow: 1, flexShrink: 1, flexBasis: 130 },
  line: { flexBasis: '100%', alignItems: 'flex-start' },
  top: { alignItems: 'flex-start' },
  column: { gap: spacing.xs },
  cardBody: { gap: spacing.sm },
  item: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  spaced: { marginBottom: spacing.md },
  pressed: { opacity: 0.7 },
  form: { gap: spacing.md },
});
