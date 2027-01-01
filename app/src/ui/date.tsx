import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { createElement, useEffect, useImperativeHandle, useRef, useState, type ChangeEvent, type ReactElement, type Ref } from 'react';
import { Keyboard, Platform, Pressable, Text as RNText, StyleSheet, View } from 'react-native';
import { dayAs, dayProblem, typedDay, type Written } from '../lakon/pure';
import { Button, Field, TextField, useRowName } from './controls';
import { formatDate, formatTime, toISODate } from './format';
import { MIN_TOUCH, spacing, type, useTheme } from './theme';
import type { FieldBinding } from './types';

const two = (part: number) => String(part).padStart(2, '0');

/** As a browser's date box writes a moment: the day, and the time, where the person is. */
function local(date: Date, time: boolean): string {
  const day = `${String(date.getFullYear()).padStart(4, '0')}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return time ? `${day}T${two(date.getHours())}:${two(date.getMinutes())}` : day;
}

/** The moment a date box holds; a day alone is its noon, so that it is that day whatever the clocks do. */
function fromLocal(text: string): Date | undefined {
  const [, year, month, day, hour = '12', minute = '0'] = /^(\d{4,})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d))?/.exec(text) ?? [];
  if (!year) return undefined;
  const date = new Date(2000, 0, 1, Number(hour), Number(minute));
  // Set apart from the rest: the constructor takes a year below 100 for one in the 1900s.
  date.setFullYear(Number(year), Number(month) - 1, Number(day));
  return date;
}

/** Safari on an iPhone or iPad, which draws a date box its own way: centred, its own width, blank when empty. */
const apple = () => typeof CSS !== 'undefined' && !!CSS.supports?.('-webkit-touch-callout', 'none');

/** The box of a `typed` date: numbers and `-` to hand, and what to type shown while it is empty. */
export const DAY_BOX = { placeholder: 'YYYY-MM-DD', keyboardType: Platform.OS === 'ios' ? 'numbers-and-punctuation' : undefined, autoCapitalize: 'none' } as const;

/** The box of a value typed in a format: the format itself shows what to type. */
export const typedBox = (format: Written) => ({ ...DAY_BOX, placeholder: format, keyboardType: format === 'DD MMM YYYY' ? undefined : DAY_BOX.keyboardType });

/** What the screen asks before it sends a day: a box that shows what cannot be sent says so, and holds the press. */
export interface DateBox {
  ok(): boolean;
}

/** What is wrong with a day against the days that can be chosen. */
function outside(value: Date | undefined, minimum?: Date, maximum?: Date): string | undefined {
  if (!value) return undefined;
  const day = toISODate(value);
  if (minimum && day < toISODate(minimum)) return `Choose ${formatDate(toISODate(minimum))} or later`;
  if (maximum && day > toISODate(maximum)) return `Choose ${formatDate(toISODate(maximum))} or earlier`;
  return undefined;
}

/** A day typed into a plain box, for a `date` with `typed`. What is no day is said, and changes nothing that must stay. */
export function TypedDate({
  label,
  value,
  error,
  onChange,
  format,
  minimumDate,
  maximumDate,
  ref,
}: FieldBinding<Date | undefined> & { label: string; format?: Written; minimumDate?: Date; maximumDate?: Date; ref?: Ref<DateBox> }): ReactElement {
  const day = value ? toISODate(value) : '';
  const written = (iso: string) => (format ? dayAs(iso, format) : iso);
  const [text, setText] = useState(written(day));
  const [left, setLeft] = useState(false);
  // What this box last gave: a value that is not it was set from outside, and is shown.
  const given = useRef(day);
  useEffect(() => {
    if (day === given.current) return;
    given.current = day;
    setText(format ? dayAs(day, format) : day);
  }, [day, format]);
  const change = (next: string) => {
    setText(next);
    setLeft(false);
    const typed = typedDay(next, format);
    // What is no day changes nothing: it is never taken for none. An emptied box is none.
    if (!typed && next.trim()) return;
    given.current = typed ?? '';
    onChange(typed ? fromLocal(typed) : undefined);
  };
  const out = outside(value, minimumDate, maximumDate);
  const problem = (left || text.trim().length >= (format?.length ?? 10) ? dayProblem(text, format) : undefined) ?? out;
  useImperativeHandle(ref, () => ({
    ok: () => {
      const wrong = dayProblem(text, format) ?? out;
      if (wrong) setLeft(true);
      return !wrong;
    },
  }));
  const leave = () => {
    setLeft(true);
    // A state that cannot be emptied keeps its day, so an emptied box says it again.
    if (!text.trim() && day) setText(written(day));
  };
  return <TextField {...(format ? typedBox(format) : DAY_BOX)} label={label} value={text} error={error ?? problem} onChange={change} onBlur={leave} />;
}

export function DateField({
  label,
  value,
  error,
  onChange,
  minimumDate,
  maximumDate,
  time = false,
  clearable = false,
  ref,
}: FieldBinding<Date | undefined> & { label: string; minimumDate?: Date; maximumDate?: Date; time?: boolean; clearable?: boolean; ref?: Ref<DateBox> }): ReactElement {
  // Asked only of a `date` with `min` or `max`: a browser lets a day outside them be typed.
  const out = ref ? outside(value, minimumDate, maximumDate) : undefined;
  useImperativeHandle(ref, () => ({ ok: () => !out }));
  error ??= out;
  const named = useRowName();
  const { colors, scheme, shape } = useTheme();
  const corner = Math.min(shape.control, 22);
  const [open, setOpen] = useState(false);
  // Held, so that a calendar with nothing chosen is not moved when the screen is drawn again.
  const [drawn] = useState(() => new Date());
  const fallback = minimumDate && minimumDate > drawn ? minimumDate : maximumDate && maximumDate < drawn ? maximumDate : drawn;
  const shown = value ?? fallback;
  const written = (date: Date) => (time ? `${formatDate(toISODate(date))}, ${formatTime(date.toISOString())}` : formatDate(toISODate(date)));
  const text = value ? written(value) : time ? 'Select date and time' : 'Select date';

  if (Platform.OS === 'web') {
    const touch = apple();
    return (
      <Field label={label} error={error}>
        <View>
          {createElement('input', {
            type: time ? 'datetime-local' : 'date',
            value: value ? local(value, time) : '',
            min: minimumDate ? local(minimumDate, time) : undefined,
            max: maximumDate ? local(maximumDate, time) : undefined,
            'aria-label': named(label),
            'aria-invalid': error ? true : undefined,
            onChange: (event: ChangeEvent<HTMLInputElement>) => onChange(fromLocal(event.target.value)),
            style: {
              minHeight: MIN_TOUCH,
              boxSizing: 'border-box',
              width: '100%',
              minWidth: 0,
              // Only there: elsewhere it is as it should be, with its button to open the calendar.
              ...(touch && { appearance: 'none', WebkitAppearance: 'none', textAlign: 'left' }),
              border: `1px solid ${error ? colors.danger : colors.input}`,
              borderRadius: corner,
              padding: `${spacing.sm}px ${spacing.md}px`,
              backgroundColor: colors.surface,
              color: colors.text,
              colorScheme: scheme,
              fontFamily: 'system-ui, sans-serif',
              fontSize: type.body.fontSize,
            },
          })}
          {/* The day itself is centred by a part of the box that only a style sheet reaches. */}
          {touch && createElement('style', null, 'input[type^="date"]::-webkit-date-and-time-value{text-align:left;margin:0}')}
          {touch && !value && (
            <View aria-hidden style={styles.hint}>
              <RNText style={[type.body, { color: colors.muted }]}>{text}</RNText>
            </View>
          )}
        </View>
        {clearable && value !== undefined && <Button title={`Clear ${label}`} variant="secondary" onPress={() => onChange(undefined)} />}
      </Field>
    );
  }

  const press = () => {
    Keyboard.dismiss();
    if (Platform.OS === 'android') {
      DateTimePickerAndroid.open({
        mode: 'date',
        value: shown,
        minimumDate,
        maximumDate,
        onValueChange: (_event, date) => {
          if (!time) return onChange(date);
          // Android has no picker for both, so the time is asked for after the day.
          DateTimePickerAndroid.open({
            mode: 'time',
            value: date,
            is24Hour: true,
            onValueChange: (_next, moment) => onChange(moment),
            onDismiss: () => {},
          });
        },
        onDismiss: () => {},
      });
    } else {
      setOpen((current) => !current);
    }
  };

  return (
    <Field label={label} error={error}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${named(label)}, ${text}`}
        accessibilityHint={error}
        accessibilityState={{ expanded: Platform.OS === 'ios' ? open : undefined }}
        onPress={press}
        style={[styles.input, { borderRadius: corner, backgroundColor: colors.surface, borderColor: error ? colors.danger : colors.input }]}
      >
        <RNText style={[type.body, { color: value ? colors.text : colors.muted }]}>{text}</RNText>
      </Pressable>
      {clearable && value !== undefined && (
        <Button
          title={`Clear ${label}`}
          variant="secondary"
          onPress={() => {
            onChange(undefined);
            setOpen(false);
          }}
        />
      )}
      {open && Platform.OS === 'ios' && (
        <View>
          <DateTimePicker
            testID="date-picker"
            // The calendar is narrower than a phone, and would hug the left edge.
            style={styles.calendar}
            mode={time ? 'datetime' : 'date'}
            display="inline"
            value={shown}
            minimumDate={minimumDate}
            maximumDate={maximumDate}
            locale="en-GB"
            themeVariant={scheme}
            accentColor={colors.primary}
            onValueChange={(_event, date) => onChange(date)}
          />
          {/* The highlighted day fires no change event, so Done accepts it. */}
          <Button
            title="Done"
            variant="secondary"
            onPress={() => {
              if (!value) onChange(shown);
              setOpen(false);
            }}
          />
        </View>
      )}
    </Field>
  );
}

const styles = StyleSheet.create({
  calendar: { alignSelf: 'center' },
  // Over an empty box, and a tap goes through it to the box.
  hint: { position: 'absolute', top: 0, bottom: 0, left: spacing.md + 1, justifyContent: 'center', pointerEvents: 'none' },
  input: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
});
