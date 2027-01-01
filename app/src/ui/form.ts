import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { Keyboard, Platform } from 'react-native';
import { isUrl, textLength } from '../lakon/pure';
import { ApiError, errorMessage, working } from '../shared/api';
import { TabVisitContext } from './context';
import { tell } from './dialog';
import { alertFailure, renewals } from './mutation';
import { hold, renew } from './query';
import type { Form, Validator } from './types';

const isBlank = (value: unknown) =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

export const rules: {
  required(message?: string): Validator<unknown>;
  email(message?: string): Validator<string>;
  url(message?: string): Validator<string>;
  maxLength(max: number, exact?: boolean): Validator<string>;
  notInPast(message?: string): Validator<Date | undefined>;
  passwordChars(allowed: true | string, message?: string): Validator<string>;
  noSpaces(message?: string): Validator<string>;
  password(minimum?: number, tooShort?: string, fallback?: string, maximum?: number, tooLong?: string): Validator<string>;
} = {
  required:
    (message = 'Required') =>
    (value) =>
      isBlank(value) ? message : undefined,
  // Blank passes; pair with required() to reject it.
  email:
    (message = 'Enter a valid email address') =>
    (value) =>
      value.trim() === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? undefined : message,
  url:
    (message = 'Enter an address that starts with https://') =>
    (value) =>
      value.trim() === '' || isUrl(value.trim()) ? undefined : message,
  maxLength: (max, exact) => (value) => (textLength(exact && value.trim() ? value : value.trim()) > max ? `Use ${max} characters or fewer` : undefined),
  notInPast:
    (message = 'Date cannot be in the past') =>
    (value) =>
      value && startOfDay(value) < startOfDay(new Date()) ? message : undefined,
  passwordChars: (allowed, message = 'Invalid password.') => (value) =>
    /[^!-~]/.test(value) || (allowed !== true && [...value].some(ch => !/[a-zA-Z0-9]/.test(ch) && !allowed.includes(ch)))
      ? message : undefined,
  noSpaces: (message = 'Use a password without spaces.') => (value) => /\s/u.test(value) ? message : undefined,
  // Counted as the server counts: in code points, spaces and all. Blank passes; pair with required().
  password: (minimum = 8, tooShort, fallback, maximum = 200, tooLong) => (value) => {
    const upper = Math.min(200, maximum);
    const lower = Math.max(8, minimum);
    const size = [...value.normalize('NFC')].length;
    if (value === '') return undefined;
    if (size > upper) return tooLong ?? fallback ?? `Use ${upper} characters or fewer`;
    if (size >= lower) return undefined;
    return tooShort ?? fallback ?? (lower === 8 ? 'Use 8 characters or more' : `Password must be at least ${lower} characters.`);
  },
};

export type Rules<V> = { [K in keyof V]?: Validator<V[K]>[] };

/** Rules may depend on the current values, as when a field is only checked while shown. */
type RulesOption<V> = Rules<V> | ((values: V) => Rules<V>);

const resolve = <V>(rules: RulesOption<V> | undefined, values: V) => (typeof rules === 'function' ? rules(values) : rules);

const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);

// Reloaded JSON can be a new object with exactly the same defaults and revision.
// Compare only the data dependencies, never the contents of the form.
const unchangedData = (before?: readonly unknown[], after?: readonly unknown[]) =>
  before === after || (before?.length === after?.length && !!after && after.every((value, index) => {
    const old = before?.[index];
    return same(value, old) || (value !== null && old !== null && typeof value === 'object' && typeof old === 'object' &&
      JSON.stringify(value) === JSON.stringify(old));
  }));

function hasEdits(values: object, initial: object) {
  return Object.entries(values).some(([name, value]) => {
    const was = (initial as Record<string, unknown>)[name];
    return Array.isArray(value) ? JSON.stringify(value) !== JSON.stringify(was) : !same(value, was);
  });
}

type Row = { $key: string } & Record<string, unknown>;

/** `next` rows, keeping what was typed into the rows of the same items. */
function mergeRows(typed: readonly Row[], before: readonly Row[], next: readonly Row[]): Row[] {
  return next.map((row) => {
    const mine = typed.find((other) => other.$key === row.$key);
    const was = before.find((other) => other.$key === row.$key);
    if (!mine || !was) return row;
    return { ...row, ...Object.fromEntries(Object.keys(row).filter((key) => !same(mine[key], was[key])).map((key) => [key, mine[key]])) };
  });
}

/** Keep passwords and exact text as typed. */
const trimmed = <V extends object>(values: V, { secret, exact }: { secret?: readonly (keyof V)[]; exact?: readonly (keyof V)[] }): V =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => {
      if (typeof value !== 'string' || secret?.includes(key as keyof V)) return [key, value];
      const clean = value.trim();
      return [key, clean && exact?.includes(key as keyof V) ? value : clean];
    }),
  ) as V;

function firstError<V>(name: keyof V, values: V, all: Rules<V> | undefined): string | undefined {
  for (const validate of all?.[name] ?? []) {
    const error = validate(values[name]);
    if (error) return error;
  }
  return undefined;
}

export function useForm<V extends object>(options: {
  initialValues: V;
  rules?: RulesOption<V>;
  /** When any of these change, fields the user has not edited follow the new initialValues. */
  reinitializeOn?: readonly unknown[];
  /**
   * For a field, what its value is a value of, such as the id of the record it starts from. When that changes,
   * which it does along with `reinitializeOn`, what was typed there is dropped.
   */
  belongsTo?: Partial<Record<keyof V, unknown>>;
  /**
   * Fields that hold one row for each item of a list, each row with the item's id as `$key`. When the
   * list changes, rows are matched by it: a box the user has not edited follows its item, new items get
   * a row and those that have left lose theirs.
   */
  keyed?: readonly (keyof V)[];
  /**
   * Where `onSubmit` sends a field under another name, or gives a name a value that is no field's: then
   * what the server says about it goes to that field, or, with `''`, to none.
   */
  sent?: Readonly<Record<string, keyof V | ''>>;
  /** The fields that hold a password: not trimmed. */
  secret?: readonly (keyof V)[];
  /** Registration text to erase on refusal, without changing validation or the request. */
  clearOnFailure?: readonly (keyof V)[];
  exact?: readonly (keyof V)[];
  /** A required password on a registration request. */
  registration?: keyof V;
  login?: { username: keyof V; attempt(name: string, password: string): Promise<void>; clear(): void };
  /** Report password errors before the server checks invitations. */
  passwordFirst?: boolean;
  /** Include a blank password in the checks deferred until after registration guards. */
  passwordLast?: boolean;
  firstOnly?: boolean;
  errorsAbove?: boolean;
  /** What to say of a field that is refused, in place of what the server or the form itself would. */
  messages?: Partial<Record<keyof V, string>>;
  onSubmit(values: V): Promise<unknown>;
  /**
   * Loaded values that are sent without being on screen, such as a version number. While the form holds what was
   * typed, what they are part of is not renewed by a timer: else it would be sent as if the person had seen it. A
   * refusal does not end that: it may be about something else. Loading by the person's own doing does.
   */
  holds?: readonly unknown[];
  /** Keep the request's original version when editing, while polling the rest of the screen. */
  snapshotSubmit?: boolean;
  /** Alerted after onSubmit resolves successfully. */
  successMessage?: string;
}): Form<V> & { signIn(): void; switchMode(): boolean } {
  const [values, setValues] = useState(options.initialValues);
  // Fields showing live errors: those checked by a submit, or edited after one.
  const [touched, setTouched] = useState<ReadonlySet<keyof V>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<string>();
  // What the server refused about one field, shown beside it until that is edited or the form sent again.
  const [refused, setRefused] = useState<Partial<Record<keyof V, string>>>({});
  // The same for one row of a list that was sent.
  const [refusedRow, setRefusedRow] = useState<{ name: keyof V; index: number; problem: string }>();
  // The fields on screen in this rendering: what is said of one that is not is alerted, not lost.
  const drawn = new Set<keyof V>();
  const latestValues = useRef(values);
  const latestOptions = useRef(options);
  const busy = useRef(false);
  const original = useRef<typeof options.onSubmit | undefined>(undefined);
  const renewing = useRef<readonly unknown[] | undefined>(undefined);
  const [resets, setResets] = useState(0);
  const kept = useRef<Partial<V>>({});
  /** Of what a button of the form last sent: the fields its request needs, and those it can do without. */
  const [button, setButton] = useState<{ needed: ReadonlySet<keyof V>; spare: ReadonlySet<keyof V> }>({ needed: new Set(), spare: new Set() });
  /** `reinitializeOn` as it was when the form was last sent. */
  const sentOwners = useRef<typeof options.belongsTo>(undefined);
  const sentData = useRef<readonly unknown[] | undefined>(undefined);

  useLayoutEffect(() => {
    latestOptions.current = options;
  });

  const update = (next: V) => {
    latestValues.current = next;
    setValues(next);
  };

  const initial = useRef(options.initialValues);
  const owners = useRef(options.belongsTo);
  const keptData = useRef<readonly unknown[] | undefined>(undefined);
  useLayoutEffect(() => {
    const previous = initial.current;
    const next = options.initialValues;
    const names = (Object.keys(next) as (keyof V)[]).filter((name) => !options.keyed?.includes(name));
    const moved = names.filter((name) => owners.current?.[name] !== options.belongsTo?.[name]);
    owners.current = options.belongsTo;
    if (!moved.length && keptData.current && unchangedData(keptData.current, options.reinitializeOn)) return;
    keptData.current = undefined;
    const changed = names.filter((name) => !same(previous[name], next[name]));
    if (!changed.length && !moved.length) return;
    // Rows are compared with what they started from by their own effect, below.
    initial.current = { ...next, ...Object.fromEntries((options.keyed ?? []).map((name) => [name, previous[name]])) };
    const untouched = [...moved, ...changed.filter((name) => same(latestValues.current[name], previous[name]))];
    if (untouched.length) {
      update({ ...latestValues.current, ...Object.fromEntries(untouched.map((name) => [name, next[name]])) });
    }
    // The caller's list is the dependency list; initialValues is read when it changes.
  }, options.reinitializeOn ?? []);

  // Rows can change with the data or with what they are filtered by, so what they would start as is watched.
  const starting = options.keyed && JSON.stringify(options.keyed.map((name) => options.initialValues[name]));
  const started = useRef(starting);
  useLayoutEffect(() => {
    if (started.current === starting) return;
    started.current = starting;
    for (const name of options.keyed ?? []) {
      const next = options.initialValues[name];
      update({ ...latestValues.current, [name]: mergeRows(latestValues.current[name] as Row[], initial.current[name] as Row[], next as Row[]) });
      initial.current = { ...initial.current, [name]: next };
    }
  });

  // Done in an effect, so data that was reloaded just before the call has been rendered.
  useLayoutEffect(() => {
    if (!resets) return;
    const { initialValues, reinitializeOn } = latestOptions.current;
    // What was sent stands until new data arrives.
    const names = Object.keys(kept.current) as (keyof V)[];
    const keep = names.length > 0 && names.every((name) => sentOwners.current?.[name] === latestOptions.current.belongsTo?.[name])
      && unchangedData(sentData.current, reinitializeOn);
    keptData.current = keep ? reinitializeOn : undefined;
    initial.current = keep ? { ...initialValues, ...kept.current } : initialValues;
    update(initial.current);
    setTouched(new Set());
    setSubmitted(false);
    setFailure(undefined);
    setRefused({});
    setRefusedRow(undefined);
    setButton({ needed: new Set(), spare: new Set() });
  }, [resets]);

  const tab = useContext(TabVisitContext);
  useLayoutEffect(() => {
    if (!tab) return;
    const editing = () => busy.current || hasEdits(latestValues.current, initial.current);
    tab.forms.add(editing);
    return () => { tab.forms.delete(editing); };
  }, [tab]);

  useLayoutEffect(() => {
    if (!options.holds?.length) return;
    const edited = hasEdits(latestValues.current, initial.current);
    if (options.snapshotSubmit) {
      if (!edited) {
        original.current = undefined;
        renewing.current = undefined;
      } else if (!original.current || renewing.current?.some((value, index) => value !== options.holds![index])) {
        original.current = options.onSubmit;
        renewing.current = undefined;
      }
    } else if (edited) return hold(options.holds);
  });

  /** What a refusal says of each field, if all it says is of fields that are on screen. */
  const beside = (error: unknown, sent = latestOptions.current.sent): Partial<Record<keyof V, string>> | undefined => {
    if (!(error instanceof ApiError) || !error.fields) return undefined;
    const found: Partial<Record<keyof V, string>> = {};
    for (const [input, problem] of Object.entries(error.fields)) {
      const [whole, list, row] = /^(.+)\.(\d+)$/.exec(input) ?? [input];
      const name = (sent && Object.hasOwn(sent, list ?? whole) ? sent[list ?? whole] : (list ?? whole)) as keyof V;
      if (row !== undefined) {
        // Under its row, where the form shows one row for each value sent.
        const rows = latestValues.current[name];
        if (!drawn.has(name) || !Array.isArray(rows) || !rows[Number(row)]) return undefined;
        setRefusedRow({ name, index: Number(row), problem });
        continue;
      }
      // The rows of a form have no one box to put it beside.
      if (!drawn.has(name) || Array.isArray(latestValues.current[name])) return undefined;
      // What the server found wrong with the value (400) is said in the field's words. A rule of an api's own
      // (`require`, 409) keeps its message.
      found[name] = (error.status === 400 ? latestOptions.current.messages?.[name] : undefined) ?? problem;
    }
    return Object.keys(found).length || Object.keys(error.fields).some((input) => /\.\d+$/.test(input)) ? found : undefined;
  };

  /**
   * A form that keeps what it was opened from can be refused because that has changed. So a refusal of that kind
   * offers the latest: what was typed stays, and what is sent unseen is renewed only if the person asks.
   */
  const offering = (error: unknown): boolean => {
    const { holds } = latestOptions.current;
    if (!holds?.length || !(error instanceof ApiError) || error.status !== 409) return false;
    renewals.set(error, () => {
      const current = latestOptions.current.holds ?? holds;
      if (latestOptions.current.snapshotSubmit) renewing.current = current;
      renew(current);
    });
    return true;
  };

  // Keep a form-wide rejection visible in first-error mode. A reload offer still needs its dialog.
  const showFailure = (error: unknown, offered: boolean): boolean =>
    !offered && error instanceof ApiError && (
      (!!options.errorsAbove && error.status >= 400 && error.status < 500) ||
      (!!options.firstOnly && error.status === 409 && !error.fields)
    );

  // Validate and send blanks as empty strings. Keep the draft on screen
  // so rejecting a blank submission does not erase what was typed.
  const prepare = () => {
    const current = latestValues.current;
    const next = trimmed(current, latestOptions.current);
    const shown = { ...next };
    for (const key of Object.keys(next) as (keyof V)[]) {
      if (next[key] === '') shown[key] = current[key];
    }
    update(shown);
    return next;
  };

  const switchMode = () => {
    const { login, registration, secret } = latestOptions.current;
    if (busy.current || !login || registration === undefined) return false;
    login.clear();
    setFailure(undefined);
    setRefused({});
    setRefusedRow(undefined);
    setTouched(new Set());
    setSubmitted(false);
    // No credential leaves the form. A hidden confirmation must be entered again.
    const other = secret?.filter(name => name !== registration);
    if (other?.length) update({ ...latestValues.current, ...Object.fromEntries(other.map(name => [name, ''])) });
    return true;
  };

  const signIn = async () => {
    const { login, registration, secret } = latestOptions.current;
    if (busy.current || !login || registration === undefined || !secret?.includes(registration)) return;
    const current = latestValues.current;
    const username = current[login.username];
    const password = current[registration];
    if (typeof username !== 'string' || typeof password !== 'string') return;
    busy.current = true;
    setSubmitting(true);
    setFailure(undefined);
    setRefused({});
    setRefusedRow(undefined);
    setTouched(new Set());
    const clear = [...secret, ...(latestOptions.current.clearOnFailure ?? [])];
    update({ ...current, ...Object.fromEntries(clear.map(name => [name, ''])) });
    try {
      await login.attempt(username, password);
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  };

  const submit = async () => {
    if (busy.current) return;
    latestOptions.current.login?.clear();
    const { rules: option, onSubmit, successMessage } = latestOptions.current;
    const next = prepare();
    const all = resolve(option, next);
    const checked = (Object.keys(all ?? {}) as (keyof V)[]).filter((name) => all?.[name]?.length);
    setSubmitted(true);
    setFailure(undefined);
    setRefused({});
    setRefusedRow(undefined);
    setButton({ needed: new Set(), spare: new Set() });
    const { registration, secret, passwordFirst, passwordLast } = latestOptions.current;
    const shown = latestValues.current;
    const clearOnFailure = latestOptions.current.clearOnFailure ?? [];
    const clearRegistration = (issue?: keyof V) => {
      if (registration === undefined || !secret?.includes(registration)) return;
      // Preserve the error for what was submitted, even after clearing the boxes.
      if (issue !== undefined) {
        setTouched(new Set());
        setRefused({ [issue]: firstError(issue, next, all) } as Partial<Record<keyof V, string>>);
      }
      const current = latestValues.current;
      const unchanged = [...secret, ...clearOnFailure].filter(name => current[name] === shown[name]);
      update({ ...current, ...Object.fromEntries(unchanged.map(name => [name, ''])) });
    };
    let deferred: keyof V | undefined;
    if (registration !== undefined && secret?.includes(registration)) {
      const errors = checked.filter(name => firstError(name, next, all));
      const local = errors.find(name => next[name] === '' && !(passwordLast && secret.includes(name))) ?? errors.find(name => !secret.includes(name));
      // The confirmation can appear before the password in the generated rules.
      const passwordError = errors.includes(registration) ? registration : errors[0];
      const immediate = local ?? (passwordFirst ? passwordError : undefined);
      setTouched(new Set());
      if (immediate !== undefined) return clearRegistration(immediate);
      deferred = passwordError;
    } else {
      setTouched((previous) => new Set([...previous, ...checked]));
      if (checked.some((name) => firstError(name, next, all))) return;
    }

    busy.current = true;
    sentData.current = latestOptions.current.reinitializeOn;
    sentOwners.current = latestOptions.current.belongsTo;
    setSubmitting(true);
    const done = working();
    try {
      // An empty password must be refused even by an older server. Neither secret leaves the device.
      const sent = deferred === undefined ? next : { ...next, ...Object.fromEntries(secret!.map(name => [name, ''])) };
      await (original.current ?? onSubmit)(sent);
      // It has gone: the keyboard would only cover what comes of it. A browser closes its own.
      if (Platform.OS !== 'web') Keyboard.dismiss();
      if (successMessage) tell(successMessage);
    } catch (error) {
      const offered = offering(error);
      const under = beside(error);
      if (deferred !== undefined && registration !== undefined && error instanceof ApiError && error.status === 400 && under?.[registration]) {
        const other = (Object.keys(under) as (keyof V)[]).find(name => name !== registration);
        if (other !== undefined) setRefused({ [other]: under[other] } as Partial<Record<keyof V, string>>);
        clearRegistration(other === undefined ? deferred : undefined);
        return;
      }
      clearRegistration();
      if (under) setRefused(under);
      if (!under && showFailure(error, offered)) {
        setFailure(errorMessage(error));
      } else if (!under || offered) alertFailure(error);
    } finally {
      done();
      busy.current = false;
      setSubmitting(false);
    }
  };

  /** What is wrong with a field, for the form's own button or for another that asks less of it. */
  const problem = (name: keyof V, now: V, all: Rules<V> | undefined, needed: boolean, spare: boolean, messages: typeof options.messages): string | undefined => {
    if (isBlank(now[name])) {
      if (spare) return undefined;
      return firstError(name, now, all) ?? (needed ? (messages?.[name] ?? 'Required') : undefined);
    }
    return firstError(name, now, all);
  };

  /**
   * For another button of the form: every field it sends is checked, and what is wrong is said beside each, before
   * `run`. A field in `needed` may not be empty; any other may, whatever the form's own button asks.
   */
  const send = async (names: readonly (keyof V)[], needed: readonly (keyof V)[], run: (values: V) => Promise<void>, sent?: Readonly<Record<string, keyof V | ''>>): Promise<void> => {
    const next = prepare();
    const all = resolve(latestOptions.current.rules, next);
    const must = new Set(needed);
    const spare = new Set(names.filter((name) => !must.has(name)));
    setButton({ needed: must, spare });
    setFailure(undefined);
    setRefused({});
    setRefusedRow(undefined);
    setTouched((previous) => new Set([...previous, ...names]));
    if (names.filter((name) => problem(name, next, all, must.has(name), spare.has(name), latestOptions.current.messages)).length) return;
    try {
      // What it is given, not what its button was drawn with: the last letter may not have been drawn yet.
      sentData.current = latestOptions.current.reinitializeOn;
      sentOwners.current = latestOptions.current.belongsTo;
      await run(next);
    } catch (error) {
      const offered = offering(error);
      const under = beside(error, sent);
      // Thrown on, it is said by whoever sent it, with the offer.
      if (!under) {
        if (!showFailure(error, offered)) throw error;
        setFailure(errorMessage(error));
        return;
      }
      setRefused(under);
      if (offered) alertFailure(error);
    }
  };

  const current = resolve(options.rules, values);
  const errorFor = (name: keyof V) =>
    (touched.has(name) ? problem(name, values, current, button.needed.has(name), button.spare.has(name), options.messages) : undefined) ?? refused[name];
  // Keep validation and submission unchanged. Resolve display order from the
  // declared fields, even when the server returned them in a different order.
  const first = options.firstOnly
    ? (Object.keys(values) as (keyof V)[]).find(name => errorFor(name) || refusedRow?.name === name)
    : undefined;

  const errors = failure ? [failure] : options.errorsAbove && (Object.keys(values) as (keyof V)[]).flatMap(name => {
    if (first !== undefined && name !== first) return [];
    const message = refusedRow?.name === name ? refusedRow.problem : errorFor(name);
    return message ? [message] : [];
  });

  return {
    ...(errors && { errors }),
    values,
    field: (name) => {
      drawn.add(name);
      return {
        value: values[name],
        error: !options.errorsAbove && (first === undefined || first === name) ? errorFor(name) : undefined,
        ...(!options.errorsAbove && (first === undefined || first === name) && refusedRow?.name === name && { row: { index: refusedRow.index, problem: refusedRow.problem } }),
        onChange: (value) => {
          latestOptions.current.login?.clear();
          setFailure(undefined);
          if (refusedRow?.name === name) setRefusedRow(undefined);
          update({ ...latestValues.current, [name]: value });
          if (submitted && options.registration === undefined) setTouched((previous) => new Set(previous).add(name));
          if (refused[name]) setRefused((previous) => ({ ...previous, [name]: undefined }));
        },
      };
    },
    switchMode,
    signIn: () => void signIn(),
    submit: () => void submit(),
    send,
    submitting,
    reset: (sent = {}) => {
      kept.current = sent;
      // A button of the form that sends its fields ends here, not in `submit`.
      if (Platform.OS !== 'web') Keyboard.dismiss();
      setResets((count) => count + 1);
    },
  };
}
