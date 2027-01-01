import { NavigationContext } from '@react-navigation/native';
import { useContext, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  Text as RNText,
  ScrollView,
  StyleSheet,
  Switch,
  TextInput,
  type TextInputInstance,
  View,
  type KeyboardTypeOptions,
  type TextInputProps,
} from 'react-native';
import { HeroContext, RevealContext, RowContext, SnugContext } from './context';
import { question } from './dialog';
import { PageContext, Text, type PressState } from './display';
import { Icon } from './icon';
import type { IconName } from './icon-data';
import { MIN_TOUCH, spacing, type, useMedium, useTheme, useWide } from './theme';
import type { FieldBinding } from './types';

const ARROWS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * A browser's keys for choices and tick boxes, which react-native-web leaves out: Space presses the one in hand, and
 * with `arrows`, they move to the next choice and make it. A phone is given nothing.
 */
function keyboard(arrows: boolean): { ref?: (node: unknown) => (() => void) | undefined } {
  if (Platform.OS !== 'web') return {};
  return {
    ref: (node) => {
      if (!node) return undefined;
      const element = node as HTMLElement;
      const listen = (event: KeyboardEvent) => {
        const target = event.target as HTMLElement;
        const step = arrows ? ARROWS[event.key] : undefined;
        if (event.key !== ' ' && !step) return;
        if (!['radio', 'checkbox'].includes(target.getAttribute('role')!)) return;
        event.preventDefault();
        if (!step) {
          if (!event.repeat) target.click();
          return;
        }
        const choices = [...element.querySelectorAll<HTMLElement>('[role=radio]')];
        const next = choices[(choices.indexOf(target) + step + choices.length) % choices.length]!;
        next.focus();
        next.click();
      };
      element.addEventListener('keydown', listen);
      return () => element.removeEventListener('keydown', listen);
    },
  };
}
// Made once, so that a redraw does not take the listener off and put it back.
const CHOICES = keyboard(true);
const PRESSED = keyboard(false);

/** A box's label, with its row where it is one of several. */
export function useRowName(): (label: string) => string {
  const row = useContext(RowContext);
  return (label) => (row ? `${label}, ${row}` : label);
}

export function Button({
  title,
  onPress,
  variant = 'primary',
  loading = false,
  disabled = false,
  confirm,
  accessibilityLabel,
  icon,
  outlined = false,
  small,
}: {
  title: string;
  /** Drawn before the title. */
  icon?: IconName;
  /** Where the title does not say which one, such as "Remove product 2". */
  accessibilityLabel?: string;
  onPress: () => void;
  /** `bare` has neither fill nor line; `bare-danger` is one in red. */
  variant?: 'primary' | 'secondary' | 'bare' | 'bare-danger' | 'danger';
  /** A `danger` button that is not the main one: a red line instead of a red fill. It is so in a list item or a row. */
  outlined?: boolean;
  /** As wide as what it says, as buttons in a list item, a row and a hero are by themselves. */
  small?: boolean;
  /** Shows a spinner and disables the button. */
  loading?: boolean;
  disabled?: boolean;
  /** Ask before calling onPress. */
  confirm?: { title: string; message?: string; confirmLabel: string; cancelLabel?: string };
}): ReactElement {
  const { colors, shape } = useTheme();
  // Across a wide page a button is as wide as what it says; on a card of its own it fills it.
  const medium = useMedium();
  const { centred } = useContext(PageContext);
  const snug = medium && !centred;
  const inactive = disabled || loading;
  const inRow = useContext(SnugContext);
  const hero = useContext(HeroContext);
  const narrow = small ?? (inRow || hero !== undefined);
  const ringed = variant === 'danger' && (outlined || inRow);
  const bare = variant === 'bare' || variant === 'bare-danger';
  const red = ringed || variant === 'bare-danger';
  const look = (): { fill: string; ink: string; edge: string } => {
    const clear = 'transparent';
    if (hero) {
      const on = hero === 'picture' ? '#ffffff' : colors.onFill;
      const under = hero === 'picture' ? '#111418' : colors.fill;
      if (variant === 'primary') return { fill: on, ink: under, edge: on };
      // Over a picture the shade thins out below the words, so a button that is not filled brings its own.
      return { fill: hero === 'picture' ? 'rgba(0, 0, 0, 0.6)' : clear, ink: on, edge: bare ? clear : on };
    }
    if (bare) return { fill: clear, ink: red ? colors.danger : colors.primary, edge: clear };
    if (ringed) return { fill: clear, ink: colors.danger, edge: colors.danger };
    if (variant === 'danger') return { fill: colors.danger, ink: colors.onDanger, edge: colors.danger };
    // A very light fill is ringed in the darker colour, so that the button's edge can be seen.
    if (variant === 'primary') return { fill: colors.fill, ink: colors.onFill, edge: colors.primary };
    return { fill: colors.surface, ink: colors.primary, edge: colors.border };
  };
  const { fill, ink, edge } = look();
  const filled = fill !== 'transparent' && fill !== colors.surface;

  const press = () => {
    if (!confirm) return onPress();
    const { title: heading, message, confirmLabel, cancelLabel } = confirm;
    question({ title: heading, message, confirm: confirmLabel, cancel: cancelLabel, danger: variant === 'danger' || variant === 'bare-danger' }, (yes) => {
      if (yes) onPress();
    });
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive}
      onPress={press}
      style={({ pressed, hovered }: PressState) => [
        styles.button,
        { backgroundColor: fill, borderColor: edge },
        { borderRadius: shape.button },
        (snug || narrow) && styles.snug,
        narrow && styles.small,
        // Words with no box around them line up with what is above and below.
        (snug || narrow) && bare && styles.flush,
        small && inRow && !icon && Array.from(title).length === 1 && styles.keyButton,
        hovered && !inactive && (filled || hero ? styles.lit : { backgroundColor: colors.hover, borderColor: red ? colors.danger : colors.primary }),
        inactive && styles.disabled,
        pressed && styles.sunk,
      ]}
    >
      {loading ? <ActivityIndicator color={ink} /> : icon && <Icon name={icon} color={ink} size={18} />}
      <RNText style={[type.body, styles.strong, { color: ink }]}>{title}</RNText>
    </Pressable>
  );
}

function useInputStyle(error?: string) {
  const { colors, shape } = useTheme();
  return [
    styles.input,
    { borderRadius: Math.min(shape.control, 22) },
    type.body,
    // A fixed line height clips and misaligns single-line inputs on iOS.
    { lineHeight: undefined, color: colors.text, backgroundColor: colors.surface },
    { borderColor: error ? colors.danger : colors.input },
  ];
}

export function Field({ label, error, children }: { label?: string; error?: string; children: ReactNode }) {
  const wide = useMedium();
  return (
    <View style={[styles.field, wide && styles.narrow]}>
      {!!label && <Text variant="caption">{label}</Text>}
      {children}
      {!!error && (
        <View accessible accessibilityRole="alert" accessibilityLiveRegion="polite">
          <Text variant="caption" tone="danger">
            {error}
          </Text>
        </View>
      )}
    </View>
  );
}

export function SearchInput({
  value,
  onChangeText,
  placeholder,
}: {
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
}): ReactElement {
  const { colors } = useTheme();
  const wide = useMedium();
  const style = useInputStyle();
  return (
    <TextInput
      accessibilityRole="search"
      accessibilityLabel={placeholder ?? 'Search'}
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={colors.muted}
      autoCorrect={false}
      autoCapitalize="none"
      clearButtonMode="while-editing"
      returnKeyType="search"
      style={[style, wide && styles.narrow]}
    />
  );
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
  error,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label?: string;
  error?: string;
}): ReactElement {
  const named = useRowName();
  const { colors, shape } = useTheme();
  const wide = useMedium();
  const round = Math.min(shape.button, 24);
  // Equal shares of a phone's row hold this much text. Longer labels take the width they need, over more rows.
  const long = options.length * Math.max(0, ...options.map((option) => option.label?.length ?? 0)) > 36;
  return (
    <Field label={label} error={error}>
      <View
        {...(CHOICES as object)}
        accessibilityRole="radiogroup"
        accessibilityLabel={label === undefined ? undefined : named(label)}
        style={[styles.segments, wide && styles.snug, long && styles.rows, { backgroundColor: colors.track, borderRadius: round }]}
      >
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityLabel={option.label === undefined ? undefined : named(option.label)}
              accessibilityState={{ checked: selected, selected }}
              // One Tab stop for the group: the chosen one, or the first where none is.
              {...(Platform.OS === 'web' && { 'aria-checked': selected, tabIndex: (selected || (!options.some((one) => one.value === value) && option === options[0]) ? 0 : -1) as 0 | -1 })}
              onPress={() => onChange(option.value)}
              style={({ hovered }: PressState) => [
                styles.segment,
                wide && styles.segmentWide,
                long && styles.segmentLong,
                { borderRadius: Math.max(0, round - 3) },
                hovered && !selected && { backgroundColor: colors.surface },
                selected && { backgroundColor: colors.fill },
              ]}
            >
              <RNText
                style={[type.body, selected && styles.strong, { color: selected ? colors.onFill : colors.text }]}
              >
                {option.label}
              </RNText>
            </Pressable>
          );
        })}
      </View>
    </Field>
  );
}

/** Chooses one of a list of items, however long, in a sheet over the screen. */
export function PickField({
  label,
  options,
  value,
  error,
  onChange,
  clearsUnknown = false,
}: FieldBinding<string> & {
  label: string;
  options: readonly { value: string; label: string }[];
  /** Empties a value that is not among the options, so that it is never sent unseen. */
  clearsUnknown?: boolean;
}): ReactElement {
  const { colors, shape } = useTheme();
  const wide = useWide();
  const [open, setOpen] = useState(false);
  const chosen = options.find((option) => option.value === value);
  const text = chosen ? chosen.label : options.length ? 'Select' : 'Nothing to choose';
  const unknown = clearsUnknown && value !== '' && !chosen;
  useEffect(() => {
    if (unknown) onChange('');
  }, [unknown, onChange]);

  return (
    <Field label={label} error={error}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${text}`}
        accessibilityHint={error}
        accessibilityState={{ expanded: open, disabled: !options.length }}
        disabled={!options.length}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
        }}
        style={[styles.input, styles.date, { borderRadius: Math.min(shape.control, 22), backgroundColor: colors.surface, borderColor: error ? colors.danger : colors.input }]}
      >
        <RNText style={[type.body, { color: chosen ? colors.text : colors.muted }]}>{text}</RNText>
      </Pressable>
      {open && (
        <Modal transparent animationType={wide ? 'fade' : 'slide'} onRequestClose={() => setOpen(false)}>
          <View style={[styles.backdrop, wide && styles.middle]}>
            <View accessibilityViewIsModal style={[styles.sheet, { backgroundColor: colors.surface }, { borderTopLeftRadius: shape.card, borderTopRightRadius: shape.card }, wide && [styles.dialog, { borderRadius: shape.card }]]}>
              <ScrollView {...(PRESSED as object)} accessibilityRole="radiogroup" accessibilityLabel={label}>
                {options.map((option) => {
                  const selected = option.value === value;
                  return (
                    <Pressable
                      key={option.value}
                      accessibilityRole="radio"
                      accessibilityLabel={option.label}
                      accessibilityState={{ checked: selected, selected }}
                      {...(Platform.OS === 'web' && { 'aria-checked': selected })}
                      onPress={() => {
                        onChange(option.value);
                        setOpen(false);
                      }}
                      style={({ hovered }: PressState) => [styles.option, { borderRadius: Math.min(shape.control, 22) }, (hovered || selected) && { backgroundColor: colors.highlight }]}
                    >
                      <RNText style={[type.body, selected && styles.strong, { color: selected ? colors.primary : colors.text }]}>
                        {option.label}
                      </RNText>
                    </Pressable>
                  );
                })}
              </ScrollView>
              <Button title="Close" variant="secondary" onPress={() => setOpen(false)} />
            </View>
          </View>
        </Modal>
      )}
    </Field>
  );
}

/**
 * A password: hidden until asked for, with the names a password manager looks for. It is emptied on leaving the
 * screen, so that none is left behind in one that is still there.
 */
export function PasswordField({
  label,
  value,
  error,
  onChange,
  autoComplete,
  onSubmit,
  submitBehavior,
}: FieldBinding<string> & {
  label: string;
  autoComplete: 'current-password' | 'new-password';
  submitBehavior?: TextInputProps['submitBehavior'];
  onSubmit?: (text: string) => void;
}): ReactElement {
  const named = useRowName();
  const style = useInputStyle(error);
  const { colors } = useTheme();
  const [shown, setShown] = useState(false);
  // Not every place it is drawn in has a screen.
  const navigation = useContext(NavigationContext);
  const latest = useRef({ value, onChange });
  useEffect(() => {
    latest.current = { value, onChange };
  });
  useEffect(
    () =>
      navigation?.addListener('blur', () => {
        setShown(false);
        if (latest.current.value) latest.current.onChange('');
      }),
    [navigation],
  );
  return (
    <Field label={label} error={error}>
      <View style={styles.secret}>
        <TextInput
          accessibilityLabel={named(label)}
          accessibilityHint={error}
          value={value}
          onChangeText={onChange}
          secureTextEntry={!shown}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          // On iOS, 'newPassword' throws the cursor to the box above at the first letter of a fresh form, and
          // the other letters are lost. iOS still offers its Passwords button and to save without it.
          autoComplete={Platform.OS === 'ios' ? 'current-password' : autoComplete}
          textContentType={Platform.OS !== 'ios' && autoComplete === 'new-password' ? 'newPassword' : 'password'}
          placeholderTextColor={colors.muted}
          onSubmitEditing={onSubmit && ((event) => onSubmit(event?.nativeEvent?.text ?? value))}
          returnKeyType={onSubmit ? 'go' : undefined}
          submitBehavior={submitBehavior}
          style={[style, styles.secretBox]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={shown ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          onPress={() => setShown(!shown)}
          style={styles.reveal}
        >
          <RNText style={[type.body, { color: colors.primary, fontWeight: '700' }]}>{shown ? 'Hide' : 'Show'}</RNText>
        </Pressable>
      </View>
    </Field>
  );
}

export function TextField({
  label,
  value,
  error,
  onChange,
  multiline,
  lines,
  keyboardType,
  autoCapitalize,
  autoComplete,
  textContentType,
  maxLength,
  autoFocus,
  onSubmit,
  submitBehavior,
  placeholder,
  onBlur,
}: FieldBinding<string> & {
  label: string;
  multiline?: boolean;
  /** Visible height of a multiline field. */
  lines?: number;
  keyboardType?: KeyboardTypeOptions;
  autoCapitalize?: TextInputProps['autoCapitalize'];
  /** What the system can fill in, such as a code from a message. */
  autoComplete?: TextInputProps['autoComplete'];
  textContentType?: TextInputProps['textContentType'];
  maxLength?: number;
  autoFocus?: boolean;
  placeholder?: string;
  onBlur?: () => void;
  /** The keyboard's return key, with what the box holds then: `value` may not have caught up with it. */
  onSubmit?: (text: string) => void;
  /** `'submit'` keeps the box focused after Return, so that the keyboard stays for a box that takes over. */
  submitBehavior?: TextInputProps['submitBehavior'];
}): ReactElement {
  const named = useRowName();
  const style = useInputStyle(error);
  const { colors } = useTheme();
  const reveal = useContext(RevealContext);
  const box = useRef<TextInputInstance>(null);
  const waiting = useRef<() => void>(undefined);
  useEffect(() => () => waiting.current?.(), []);
  return (
    <Field label={label} error={error}>
      <TextInput
        {...(multiline &&
          reveal && {
            ref: box,
            onFocus: () => void (waiting.current = reveal(box.current!)),
            onBlur: () => waiting.current?.(),
          })}
        {...(onBlur && { onBlur })}
        placeholder={placeholder}
        placeholderTextColor={placeholder === undefined ? undefined : colors.muted}
        accessibilityLabel={named(label)}
        accessibilityHint={error}
        value={value}
        onChangeText={onChange}
        multiline={multiline}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        autoCorrect={keyboardType === 'email-address' ? false : undefined}
        autoComplete={autoComplete}
        textContentType={textContentType}
        maxLength={maxLength}
        autoFocus={autoFocus}
        onSubmitEditing={onSubmit && ((event) => onSubmit(event?.nativeEvent?.text ?? value))}
        returnKeyType={onSubmit ? 'go' : undefined}
        submitBehavior={submitBehavior}
        numberOfLines={lines}
        style={[style, multiline && styles.multiline, multiline && lines !== undefined && { minHeight: lines * 22 + 2 * spacing.sm }]}
      />
    </Field>
  );
}

export function SwitchField({
  label,
  value,
  error,
  onChange,
  disabled,
}: FieldBinding<boolean> & { label: string; disabled?: boolean }): ReactElement {
  const named = useRowName();
  const { colors } = useTheme();
  return (
    <Field error={error}>
      <View style={styles.switchRow}>
        <View style={styles.grow}>
          <Text>{label}</Text>
        </View>
        <Switch disabled={disabled} style={styles.switch} trackColor={{ true: colors.primary, false: colors.input }} accessibilityLabel={named(label)} accessibilityHint={error} value={value} onValueChange={onChange} />
      </View>
    </Field>
  );
}

export function Checkbox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }): ReactElement {
  const { colors, shape } = useTheme();
  return (
    <Pressable
      {...(PRESSED as object)}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked }}
      {...(Platform.OS === 'web' && { 'aria-checked': checked })}
      onPress={() => onChange(!checked)}
      style={({ pressed, hovered }: PressState) => [styles.checkRow, { borderRadius: Math.min(shape.control, 22) }, hovered && { backgroundColor: colors.hover }, pressed && styles.pressed]}
    >
      <View style={[styles.box, { borderColor: colors.primary, borderRadius: Math.round(Math.min(shape.control, 16) / 2) }]}>
        {checked && <View style={[styles.mark, { backgroundColor: colors.primary, borderRadius: Math.min(shape.control, 2) }]} />}
      </View>
      <View style={styles.grow}>
        <Text>{label}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.sm,
  },
  snug: { alignSelf: 'flex-start', minWidth: 120 },
  small: { minWidth: 0, paddingHorizontal: spacing.lg },
  keyButton: { minWidth: MIN_TOUCH, paddingHorizontal: spacing.sm },
  flush: { minWidth: 0, paddingHorizontal: spacing.xs },
  narrow: { width: '100%', maxWidth: 560 },
  lit: { opacity: 0.9 },
  sunk: { opacity: 0.8, transform: [{ scale: 0.98 }] },
  strong: { fontWeight: '600' },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.7 },
  field: { gap: spacing.xs },
  secret: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  secretBox: { flex: 1 },
  reveal: { minHeight: MIN_TOUCH, minWidth: MIN_TOUCH, alignItems: 'center', justifyContent: 'center' },
  input: {
    minHeight: MIN_TOUCH,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0, 0, 0, 0.4)' },
  sheet: { maxHeight: '70%', padding: spacing.lg, gap: spacing.sm },
  option: { minHeight: MIN_TOUCH, justifyContent: 'center', paddingHorizontal: spacing.md },
  middle: { justifyContent: 'center', alignItems: 'center' },
  dialog: { width: 420, maxWidth: '90%' },
  multiline: { minHeight: 104, textAlignVertical: 'top' },
  date: { justifyContent: 'center' },
  segments: { flexDirection: 'row', padding: 3, gap: 2 },
  segment: {
    // Written out, since the wide one overrides some of it: a phone reads `flex` as a basis of nothing.
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
  },
  segmentWide: { flexGrow: 0, flexBasis: 'auto', paddingHorizontal: spacing.xl },
  rows: { flexWrap: 'wrap' },
  segmentLong: { flexBasis: 'auto', paddingHorizontal: spacing.md },
  // React Native aligns switches to the top by default.
  switch: { alignSelf: 'center' },
  checkRow: { minHeight: MIN_TOUCH, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  box: { width: 22, height: 22, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  mark: { width: 12, height: 12 },
  switchRow: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  grow: { flex: 1 },
});
