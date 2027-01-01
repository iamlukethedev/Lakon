import { createContext, useContext, useLayoutEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Animated, Easing, Image, Platform, Pressable, Text as RNText, StyleSheet, View, type PressableStateCallbackType, type ViewStyle } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { fileUrl, photoHeaders } from '../shared/api';
import { GridContext, HeroContext } from './context';
import { Icon } from './icon';
import type { IconName } from './icon-data';
import { contrast, radii, spacing, type, useTheme, useWide, type Colors, type Shape } from './theme';
import type { Tone } from './types';

/** What the frame says of the screen being drawn. */
export interface Page {
  standalone?: boolean;
  /** An embedded form shares the surrounding sign-in screen and its keyboard handling. */
  inline?: boolean;
  /** Where to centre a card instead of filling the screen, as for signing in. */
  centred?: boolean;
  /** There is a sidebar beside the screen. */
  sidebar?: boolean;
  /** There is a tab bar under the screen. */
  tabbed?: boolean;
  /** Wide screens have no header bar: the screen draws its title in its own column. */
  title?: string;
  back?: () => void;
  /** Register a visible sign-in link until it is disabled or removed. */
  signInLink?: () => () => void;
  /** A working exit already shown in the custom sign-in menu. */
  publicExit?: (name: string) => () => void;
  right?: ReactNode;
}
export const ErrorsAbove = createContext(false);
export const SharedLogin = createContext<{
  label: string;
  attempt(username: string, password: string): Promise<void>;
  clear(): void;
} | undefined>(undefined);

export const PageContext = createContext<Page>({});

/** A list or a grid asks its screen for the wider column. */
export const RoomyContext = createContext<(() => void) | undefined>(undefined);

export function useRoomy(wanted = true): void {
  const ask = useContext(RoomyContext);
  useLayoutEffect(() => {
    if (wanted) ask?.();
  }, [ask, wanted]);
}

/** Where a row stands in its list: the first and last close the panel the rows make. */
export const ListPlaceContext = createContext<{ first: boolean; last: boolean; cell?: boolean; /** In a `numbered` list. */ number?: number } | undefined>(undefined);

export function useRowShape(): ViewStyle {
  const { colors, shape } = useTheme();
  const place = useContext(ListPlaceContext);
  const line = StyleSheet.hairlineWidth;
  if (!place) return { borderBottomWidth: line, borderColor: colors.border };
  return {
    borderColor: colors.border,
    borderLeftWidth: shape.line,
    borderRightWidth: shape.line,
    borderTopWidth: place.first ? shape.line : 0,
    borderBottomWidth: place.last ? shape.line : line,
    ...(place.first && { borderTopLeftRadius: shape.card, borderTopRightRadius: shape.card }),
    ...(place.last && { borderBottomLeftRadius: shape.card, borderBottomRightRadius: shape.card }),
  };
}

/** What a `Pressable` is told: the web also says when the pointer is over it. */
export type PressState = PressableStateCallbackType & { hovered?: boolean };

/** A surface raised off the page. */
export const raised = (colors: Colors, shape: Shape): ViewStyle => ({
  backgroundColor: colors.surface,
  borderColor: colors.border,
  borderWidth: shape.line,
  borderRadius: shape.card,
  ...(shape.shadow !== undefined && { boxShadow: shape.shadow }),
});

/** The web makes a layer of every view: this one lets what is in it be drawn under the views beside it. */
export const through: ViewStyle = Platform.OS === 'web' ? { zIndex: 'auto' as unknown as number } : {};

/**
 * A view paints its shadow over the views before it, so beside other cards it would grey the one to its left.
 * There the shadow is a layer of its own, under every card. `lifted` goes round the card, which takes `look`.
 */
function useShadowUnder(beside: boolean, look: ViewStyle, fill?: boolean) {
  const { boxShadow, ...flat } = look;
  if (!beside || boxShadow === undefined) return { look, lifted: (card: ReactElement) => card };
  return {
    look: flat as ViewStyle,
    lifted: (card: ReactElement) => (
      <View style={[through, fill && styles.cell]}>
        <View testID="shadow" aria-hidden style={[styles.under, { borderRadius: look.borderRadius, boxShadow }]} />
        {card}
      </View>
    ),
  };
}

const still = () => Platform.OS !== 'web' || (typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

/** Eases its children in, on the web. Phones have the navigator's own transitions. */
export function Appear({ children, style }: { children: ReactNode; style?: ViewStyle | ViewStyle[] }): ReactElement {
  const [quiet] = useState(still);
  const [shown] = useState(() => new Animated.Value(quiet ? 1 : 0));
  useLayoutEffect(() => {
    if (quiet) return;
    const ease = Animated.timing(shown, { toValue: 1, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    ease.start();
    return () => ease.stop();
  }, [quiet, shown]);
  if (quiet) return <View style={style}>{children}</View>;
  return (
    <Animated.View style={[style, { opacity: shown, transform: [{ translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) }] }]}>
      {children}
    </Animated.View>
  );
}

/** Grey shapes where the content will be. */
export function Loading({ rows = 3 }: { rows?: number }): ReactElement {
  const { colors, shape } = useTheme();
  const bar = (width: `${number}%`, height: number) => <View style={{ width, height, borderRadius: height / 2, backgroundColor: colors.track }} />;
  return (
    <View accessible accessibilityLabel="Loading" accessibilityRole="progressbar" style={styles.loading}>
      {['55%', '40%', '65%', '48%'].slice(0, rows).map((width) => (
        <View key={width} style={[raised(colors, shape), styles.placeholder]}>
          {bar(width as `${number}%`, 14)}
          {bar('30%', 10)}
        </View>
      ))}
    </View>
  );
}

export function Text({
  children,
  variant = 'body',
  tone,
  bold,
}: {
  children: ReactNode;
  variant?: 'title' | 'heading' | 'body' | 'caption';
  tone?: Tone | 'muted';
  bold?: boolean;
}): ReactElement {
  const { colors } = useTheme();
  const resolved = tone ?? (variant === 'caption' ? 'muted' : undefined);
  // Tone foregrounds are picked to read on both the background and their own tint.
  const color =
    resolved === undefined || resolved === 'neutral'
      ? colors.text
      : resolved === 'muted'
        ? colors.muted
        : colors.tone[resolved].fg;
  return (
    <RNText
      accessibilityRole={variant === 'title' || variant === 'heading' ? 'header' : undefined}
      style={[type[variant], { color }, bold && styles.strong]}
    >
      {children}
    </RNText>
  );
}

export function EmptyState({ message }: { message: string }): ReactElement {
  const { colors, shape } = useTheme();
  return (
    <View style={[styles.empty, { borderColor: colors.border, borderRadius: shape.card }]}>
      {/* A blank page, drawn: decoration only. */}
      <View aria-hidden style={[styles.sheet, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <View style={[styles.line, { width: 20, backgroundColor: colors.primary }]} />
        <View style={[styles.line, { width: 26, backgroundColor: colors.track }]} />
        <View style={[styles.line, { width: 16, backgroundColor: colors.track }]} />
      </View>
      <RNText style={[type.body, styles.centre, { color: colors.muted }]}>{message}</RNText>
    </View>
  );
}

export function Badge({ label, tone, icon }: { label: string; tone: Tone; icon?: IconName }): ReactElement {
  const { colors } = useTheme();
  return (
    <View style={[styles.badge, { backgroundColor: colors.tone[tone].bg }]}>
      {icon && <Icon name={icon} color={colors.tone[tone].fg} size={13} />}
      <RNText style={[type.caption, styles.badgeText, { color: colors.tone[tone].fg }]}>{label}</RNText>
    </View>
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }): ReactElement {
  const { colors, shape } = useTheme();
  const wide = useWide();
  const { look, lifted } = useShadowUnder(useContext(GridContext), raised(colors, shape));
  return lifted(
    <View style={[styles.card, wide && styles.roomyCard, look]}>
      {title !== undefined && <Text variant="heading">{title}</Text>}
      {children}
    </View>,
  );
}

/** An icon on a little square of the theme's tint. */
function Chip({ name, size = 20 }: { name: IconName; size?: number }): ReactElement {
  const { colors, shape } = useTheme();
  return (
    <View style={[styles.chip, { backgroundColor: colors.highlight, borderRadius: Math.min(shape.control, 12) }]}>
      <Icon name={name} color={colors.primary} size={size} />
    </View>
  );
}

/**
 * What lies under words over a picture: a near black of the theme's colour, as strong where the words begin
 * as white takes to read (4.5:1) on a white picture, the worst it can be, and stronger below.
 */
export function shadeFor(color: string): { color: string; opacity: number; foot: number } {
  const channels = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  const keep = Math.min(0.12, 22 / Math.max(1, ...channels));
  const deep = channels.map((channel) => channel * keep);
  const hex = (values: number[]) => `#${values.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
  let opacity = 0.45;
  while (opacity < 1 && contrast('#ffffff', hex(deep.map((value) => value * opacity + 255 * (1 - opacity)))) < 4.6) opacity += 0.01;
  opacity = Math.round(opacity * 100) / 100;
  return { color: hex(deep), opacity, foot: Math.min(0.9, Math.round((opacity + 0.26) * 100) / 100) };
}

const STEPS = Array.from({ length: 17 }, (_, step) => step / 16);

/**
 * The shade as one fall, only ever darker: in from nothing above the words, eased so that no edge shows, then
 * on to the foot.
 */
export function shadeStops({ opacity, foot }: { opacity: number; foot: number }) {
  return {
    above: STEPS.map((at) => ({ at, opacity: opacity * at * at * (3 - 2 * at) })),
    below: STEPS.map((at) => ({ at, opacity: opacity + (foot - opacity) * at })),
  };
}

/**
 * The opening of a screen: its title and a line, on the theme's colour or on a picture, with what else it
 * holds set out below.
 */
export function Hero({
  title,
  line,
  picture,
  label,
  children,
}: {
  title: string;
  line?: string;
  /** An address as for any picture. It fills the whole of the hero, behind its words. */
  picture?: string | null;
  /** What the picture shows. */
  label?: string;
  children?: ReactNode;
}): ReactElement {
  const { colors, shape } = useTheme();
  const wide = useWide();
  const [failed, setFailed] = useState<string>();
  const uri = picture ? fileUrl(picture) : undefined;
  const shown = uri !== undefined && uri !== failed;
  const ink = picture ? '#ffffff' : colors.onFill;
  const words = (
    <>
      <RNText accessibilityRole="header" style={[type.title, wide && styles.big, { color: ink }]}>
        {title}
      </RNText>
      {!!line && <RNText style={[type.body, styles.line2, { color: ink }]}>{line}</RNText>}
    </>
  );
  const held = children !== undefined && (
    <HeroContext value={picture ? 'picture' : 'fill'}>
      <View style={styles.held}>{children}</View>
    </HeroContext>
  );
  const box = [styles.hero, { backgroundColor: colors.fill, borderRadius: shape.card }];
  if (!picture) {
    return (
      <View style={[box, styles.inside, wide && styles.wideInside]}>
        {words}
        {held}
      </View>
    );
  }
  const shade = shadeFor(colors.fill);
  const stops = shadeStops(shade);
  const fading = (id: string, steps: { at: number; opacity: number }[]) => (
    <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 1 1">
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          {steps.map(({ at, opacity }) => (
            <Stop key={at} offset={at} stopColor={shade.color} stopOpacity={opacity} />
          ))}
        </LinearGradient>
      </Defs>
      <Rect x="0" y="0" width="1" height="1" fill={`url(#${id})`} />
    </Svg>
  );
  return (
    <View style={[box, wide ? styles.tallWide : styles.tall]}>
      {shown && (
        <View accessible accessibilityRole="image" accessibilityLabel={label ?? title} style={styles.behind}>
          <Image accessibilityIgnoresInvertColors source={{ uri, headers: picture ? photoHeaders(picture) : undefined }} resizeMode="cover" onError={() => setFailed(uri)} style={styles.behind} />
        </View>
      )}
      {/* The picture is left as it is above its words: only words with nothing of their own to stand on need
          the shade, and it is there while the picture loads or if it cannot. */}
      <View aria-hidden style={wide ? styles.wideFade : styles.fade}>
        {fading('hero-above', stops.above)}
      </View>
      <View style={[styles.foot, wide && styles.wideFoot]}>
        {/* By its edges alone: a size in per cent would leave out the padding around the words. */}
        <View aria-hidden style={styles.edges}>
          {fading('hero-below', stops.below)}
        </View>
        {words}
        {held}
      </View>
    </View>
  );
}

export function Section({ title, icon, tone, children }: { title: string; icon?: IconName; tone?: Tone | 'muted'; children: ReactNode }): ReactElement {
  return (
    <View style={styles.section}>
      {icon ? (
        <View style={styles.headed}>
          <Chip name={icon} />
          <Text variant="heading" tone={tone}>{title}</Text>
        </View>
      ) : (
        <Text variant="heading" tone={tone}>{title}</Text>
      )}
      {/* A row or total in here is no row of a list around the section: it must not take that row's edges. */}
      <ListPlaceContext value={undefined}>{children}</ListPlaceContext>
    </View>
  );
}

export function StatTile({
  label,
  value,
  tone,
  icon,
}: {
  label: string;
  value: string | number;
  tone?: Tone | 'muted';
  icon?: IconName;
}): ReactElement {
  const { colors, shape } = useTheme();
  const ink = tone === undefined || tone === 'neutral' ? colors.text : tone === 'muted' ? colors.muted : colors.tone[tone].fg;
  // Nothing to show is a dash, never an empty tile.
  const shown = value === '' || value === null || value === undefined ? '–' : value;
  const grid = useContext(GridContext);
  const hero = useContext(HeroContext) !== undefined;
  const { look, lifted } = useShadowUnder(grid || hero, raised(colors, shape), true);
  return lifted(
    <View
      accessible
      accessibilityLabel={`${label}: ${shown}`}
      // The line round it comes out of the padding, so that the words have the same room with a line as without.
      style={[styles.card, styles.cell, styles.stat, look, { padding: spacing.lg - shape.line }]}
    >
      {icon ? (
        // In a narrow tile the words go under the icon, rather than break in the middle of one.
        <View style={[styles.headed, styles.wraps]}>
          <Chip name={icon} size={16} />
          <RNText style={[type.caption, styles.statLabel, styles.beside, { color: colors.muted }]}>{label}</RNText>
        </View>
      ) : (
        <RNText style={[type.caption, styles.statLabel, { color: colors.muted }]}>{label}</RNText>
      )}
      <RNText style={[type.display, { color: ink }]}>{shown}</RNText>
    </View>,
  );
}

/** A bar filled to `value` of `goal`, full at most. With no goal, or nothing to count, it is empty. */
export function Progress({ value, goal, tone = 'neutral' }: { value: number | null | undefined; goal: number | null | undefined; tone?: Tone }): ReactElement {
  const { colors } = useTheme();
  const share = goal && goal > 0 ? Math.min(1, Math.max(0, (value ?? 0) / goal)) || 0 : 0;
  const now = Math.floor(share * 100);
  const fill = tone === 'neutral' || tone === 'info' ? colors.fill : colors.tone[tone].fg;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Progress"
      accessibilityValue={{ min: 0, max: 100, now }}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={now}
      style={[styles.progress, { backgroundColor: colors.track, borderColor: colors.border }]}
    >
      <View style={[styles.progressFill, { width: `${now}%`, backgroundColor: fill }]} />
    </View>
  );
}

const BAR_HEIGHT = 132;

export function BarChart({
  data,
  emptyMessage,
  labelLines = 1,
}: {
  data: { label: string; value: number }[];
  /** Shown when there is nothing to draw. */
  emptyMessage?: string;
  /** Lines a bar's label may wrap onto. */
  labelLines?: number;
}): ReactElement | null {
  const { colors, shape } = useTheme();
  const max = Math.max(0, ...data.map((bar) => bar.value));
  if (max === 0 && emptyMessage !== undefined) return <EmptyState message={emptyMessage} />;
  if (!data.length) return null;
  const corner = Math.min(8, shape.card);
  return (
    <View style={[styles.chart, raised(colors, shape)]}>
      {data.map((bar, index) => (
        <View key={index} accessible accessibilityLabel={`${bar.label}: ${bar.value}`} style={styles.column}>
          <RNText style={[type.caption, styles.strong, { color: colors.text }]}>{bar.value}</RNText>
          <View style={[styles.track, { borderColor: colors.border }]}>
            <View
              style={[
                styles.bar,
                {
                  height: max && (Math.max(0, bar.value) / max) * BAR_HEIGHT,
                  // Filled as a button is, and ringed for a fill too light to see by itself.
                  backgroundColor: colors.fill,
                  borderColor: colors.primary,
                  borderWidth: bar.value > 0 && colors.fill !== colors.primary ? 1 : 0,
                  borderTopLeftRadius: corner,
                  borderTopRightRadius: corner,
                },
              ]}
            />
          </View>
          <RNText
            numberOfLines={labelLines}
            style={[type.caption, labelLines > 1 && styles.centre, { color: colors.muted }]}
          >
            {bar.label}
          </RNText>
        </View>
      ))}
    </View>
  );
}

export function ListRow({
  title,
  subtitle,
  value,
  valueTone,
  caption,
  emphasized,
  muted,
  highlighted,
  disabled,
  onPress,
  onLongPress,
}: {
  title: string;
  subtitle?: string;
  value?: string;
  valueTone?: Tone;
  caption?: string;
  emphasized?: boolean;
  muted?: boolean;
  highlighted?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
}): ReactElement {
  const { colors } = useTheme();
  const place = useRowShape();
  const strong = emphasized ? styles.strong : undefined;
  const label = [title, subtitle, value, caption].filter(Boolean).join(', ');
  const rowStyle = [
    styles.listRow,
    { backgroundColor: highlighted ? colors.highlight : colors.surface },
    place,
    disabled && styles.disabled,
  ];
  const content = (
    <>
      <View style={styles.cell}>
        <RNText style={[type.body, strong, { color: muted ? colors.muted : colors.text }]}>{title}</RNText>
        {!!subtitle && <Text variant="caption">{subtitle}</Text>}
      </View>
      <View style={styles.trailing}>
        {!!value && (
          <RNText
            style={[
              type.body,
              strong,
              { color: valueTone ? colors.tone[valueTone].fg : muted ? colors.muted : colors.text },
            ]}
          >
            {value}
          </RNText>
        )}
        {!!caption && <Text variant="caption">{caption}</Text>}
      </View>
    </>
  );

  if (!onPress && !onLongPress) {
    return (
      <View accessible accessibilityLabel={label} accessibilityState={{ disabled, selected: highlighted }} style={rowStyle}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, selected: !!highlighted }}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed, hovered }: PressState) => [rowStyle, hovered && !highlighted && { backgroundColor: colors.hover }, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  progress: { alignSelf: 'stretch', width: '100%', minWidth: 96, height: 10, borderRadius: 5, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 5 },
  chip: { padding: 6 },
  hero: { overflow: 'hidden', justifyContent: 'flex-end' },
  inside: { padding: spacing.xl, gap: spacing.sm },
  wideInside: { paddingHorizontal: spacing.xxl, paddingBottom: spacing.xxl },
  foot: { paddingHorizontal: spacing.xl, paddingTop: spacing.xs, paddingBottom: spacing.xl, gap: spacing.xs },
  wideFoot: { paddingHorizontal: spacing.xxl, paddingBottom: spacing.xxl },
  tall: { minHeight: 240 },
  tallWide: { minHeight: 340 },
  // Never less of the picture than this above the words, however much they are.
  fade: { height: 88, marginTop: 120 },
  wideFade: { height: 112, marginTop: 168 },
  behind: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, width: '100%', height: '100%' },
  edges: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  big: { fontSize: 36, lineHeight: 43 },
  line2: { maxWidth: 560 },
  held: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm, marginTop: spacing.sm },
  loading: { gap: spacing.md, alignSelf: 'stretch' },
  placeholder: { padding: spacing.lg, gap: spacing.md },
  empty: { paddingVertical: spacing.xxl, paddingHorizontal: spacing.xl, alignItems: 'center', alignSelf: 'stretch', gap: spacing.md, borderWidth: 1, borderStyle: 'dashed' },
  sheet: { width: 48, paddingVertical: spacing.md, paddingLeft: spacing.sm, gap: 5, borderWidth: 1, borderRadius: spacing.sm },
  line: { height: 4, borderRadius: 2 },
  centre: { textAlign: 'center' },
  headed: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  shrinks: { flexShrink: 1 },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    alignSelf: 'flex-start',
    borderRadius: radii.pill,
    paddingHorizontal: 10,
    paddingVertical: 2,
  },
  badgeText: { fontWeight: '700' },
  strong: { fontWeight: '700' },
  card: { padding: spacing.lg, gap: spacing.sm },
  roomyCard: { padding: spacing.xl, gap: spacing.md },
  section: { gap: spacing.md, marginTop: spacing.sm },
  cell: { flex: 1 },
  under: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: -1, pointerEvents: 'none' },
  stat: { justifyContent: 'space-between', gap: spacing.xs },
  statLabel: { fontWeight: '600' },
  wraps: { flexWrap: 'wrap' },
  beside: { flexGrow: 1, flexShrink: 1, flexBasis: 72, minWidth: 72 },
  chart: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm, padding: spacing.lg },
  column: { flex: 1, alignItems: 'center', gap: spacing.xs },
  track: { height: BAR_HEIGHT, alignSelf: 'stretch', justifyContent: 'flex-end', borderBottomWidth: 1 },
  // No wider than this, however few there are.
  bar: { width: '100%', maxWidth: 48, alignSelf: 'center' },
  listRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  trailing: { alignItems: 'flex-end', flexShrink: 1 },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.7 },
});
