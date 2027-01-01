import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { api, ApiError, errorMessage, onReturn, onWrite, retriable, standing, wsUrl } from '../shared/api';
import type { Query } from './types';

interface State<T> {
  path?: string;
  keep?: string;
  data?: T;
  error?: string;
  final?: boolean;
  refreshing: boolean;
  /** The last answer to each path this screen has asked for, newest last. */
  held?: ReadonlyMap<string, T>;
}

/** How many answers one query holds on to. */
const HELD = 10;

function holding<T>(held: ReadonlyMap<string, T> | undefined, path: string, data: T): Map<string, T> {
  const next = new Map(held);
  next.delete(path);
  next.set(path, data);
  if (next.size > HELD) next.delete(next.keys().next().value!);
  return next;
}

/**
 * How often what is on screen is asked for again, in ms, and how long after failures at most. A part is added by
 * chance, so that many clients do not ask together.
 */
export const POLLING = { every: 3000, spread: 1000, longest: 30_000, enabled: () => !faked() };

export const inFront = () =>
  Platform.OS === 'web'
    ? typeof document === 'undefined' || document.visibilityState !== 'hidden'
    : AppState.currentState !== 'background' && AppState.currentState !== 'inactive';

/** Says when the app, or its tab, comes to the front or leaves it. Returns what stops it. */
export function onShown(changed: (front: boolean) => void): () => void {
  if (Platform.OS === 'web') {
    if (typeof document === 'undefined') return () => {};
    const seen = () => changed(inFront());
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }
  const listening = AppState.addEventListener('change', (next) => changed(next === 'active'));
  return () => listening?.remove();
}

/**
 * A test's fake timers run all there is to run, and a timer that sets the next one would never be done. So under
 * them nothing is asked on a timer.
 */
const faked = () => Object.prototype.hasOwnProperty.call(setTimeout, 'clock');

const holding_ = new Set<readonly unknown[]>();

/** Keeps a timer from renewing any answer that has one of these values in it. Returns what lets go. */
export function hold(values: readonly unknown[]): () => void {
  holding_.add(values);
  return () => void holding_.delete(values);
}

// A form may depend on just one list in a reply. Keep that list by reference
// across unrelated changes so the next poll still sees the hold.
function polled<T>(before: T, next: T): T {
  if (!holding_.size) return next;
  const held = [...holding_].flat();
  const containsHeld = containsAny(held);
  if (!containsHeld(before)) return next;
  if (held.includes(before) || !before || !next || typeof before !== 'object' || typeof next !== 'object'
    || Array.isArray(before) || Array.isArray(next)) return before;
  const result = { ...next };
  for (const [key, part] of Object.entries(before)) {
    if (!containsHeld(part)) continue;
    if (!Array.isArray(part) || !held.includes(part) || JSON.stringify(part) !== JSON.stringify(next[key as keyof T])) return before;
    result[key as keyof T] = before[key as keyof T];
  }
  return result;
}

/** Match a list by identity even when empty, and its rows when used separately. */
function containsAny(values: readonly unknown[]): (data: unknown) => boolean {
  const wanted = new Set([...values, ...values.flat()]);
  const within = (value: unknown): boolean =>
    typeof value === 'object' && value !== null && (wanted.has(value) || Object.values(value).some(within));
  return within;
}

/** The queries on screens, each with what it has and how to ask again. */
const shown_ = new Set<{ data(): unknown; load(): Promise<void> }>();

/** Asks again, as the person wants, for every answer with one of these values in it: a hold is on timers only. */
export function renew(values: readonly unknown[]): void {
  const matches = containsAny(values);
  for (const query of shown_) if (matches(query.data())) void query.load();
}

/**
 * Loads on screen focus; with no path there is nothing to ask for, and the query is `skipped`. Going back to a path
 * shows the answer it had while it is asked again. While `keep` stays the same, the data of the previous path stays
 * in place until the new path has loaded, as when a search term changes.
 */
export function useQuery<T>(path: string | undefined, keep?: string): Query<T> {
  const [state, setState] = useState<State<T>>({ path, keep, refreshing: false });
  const newest = useRef<{ keep?: string; path?: string; data?: T; error?: string }>({ path });
  const currentKeep = useRef(keep);
  const mounted = useRef(true);
  const sequence = useRef(0);
  const latest = useRef<Promise<void>>(Promise.resolve());
  const currentPath = useRef(path);
  const answers = useRef<ReadonlyMap<string, T>>(new Map());
  /** Loads that have not been answered, and whether one asked by a timer has not. */
  const loading = useRef(0);
  const polling = useRef(false);

  useLayoutEffect(() => {
    currentPath.current = path;
    currentKeep.current = keep;
  }, [path, keep]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A refusal invalidates both the visible answer and earlier results of the same query.
  const refuse = useCallback((target: string, reason: ApiError) => {
    const error = errorMessage(reason);
    answers.current = new Map();
    newest.current = { path: target, error };
    setState({ path: target, error, refreshing: false, final: true });
  }, []);

  // Never rejects. A superseded call resolves with the request that replaced it.
  const load = useCallback((target: string | undefined, refreshing: boolean): Promise<void> => {
    // A callback kept from a previous path must not overwrite the current one.
    if (!mounted.current || target === undefined || target !== currentPath.current) return Promise.resolve();
    const id = ++sequence.current;
    const kept = currentKeep.current;
    setState((previous) => {
      if (previous.path === target) {
        return { ...previous, error: previous.data === undefined ? undefined : previous.error, refreshing: refreshing || previous.refreshing };
      }
      const data = previous.held?.get(target) ?? (kept !== undefined && previous.keep === kept ? previous.data : undefined);
      return { path: target, keep: kept, data, refreshing, held: previous.held };
    });
    const settle = (result: { data: T } | { error: string; final: boolean }) => {
      if (id !== sequence.current) return latest.current;
      const before = newest.current;
      const same = before.path === target || (kept !== undefined && before.keep === kept);
      if ('data' in result) answers.current = holding(answers.current, target, result.data);
      newest.current = { path: target, keep: kept, data: same ? before.data : answers.current.get(target), error: undefined, ...result };
      if (mounted.current) {
        setState((previous) => ({
          path: target,
          keep: kept,
          data: previous.path === target ? previous.data : undefined,
          error: undefined,
          final: undefined,
          ...result,
          refreshing: false,
          held: 'data' in result ? holding(previous.held, target, result.data) : previous.held,
        }));
      }
    };
    loading.current++;
    const answered = () => void loading.current--;
    const request: Promise<void> = api<T>(target).then(
      (data) => {
        answered();
        return settle({ data });
      },
      (error: unknown) => {
        answered();
        if (error instanceof ApiError && error.status === 403 && id === sequence.current && mounted.current && target === currentPath.current) {
          return refuse(target, error);
        }
        return settle({ error: errorMessage(error), final: !retriable(error) });
      },
    );
    latest.current = request;
    return request;
  }, [refuse]);

  /**
   * Asks again for what is shown, saying nothing: no sign of loading. Only a refusal clears the answer. The answer is
   * used only if nothing else was loaded or changed meanwhile, and only if it differs. False when it failed.
   */
  const poll = useCallback(async (target: string, wanted: () => boolean): Promise<boolean> => {
    const idle = () => !loading.current && inFront() && newest.current.path === target && newest.current.data !== undefined;
    const before = standing();
    if (polling.current || before === undefined || !idle()) return true;
    const id = sequence.current;
    polling.current = true;
    let data: T;
    try {
      data = await api<T>(target, { poll: true });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && mounted.current && id === sequence.current && target === currentPath.current) {
        refuse(target, error);
      }
      return false;
    } finally {
      polling.current = false;
    }
    if (!wanted() || !mounted.current || id !== sequence.current || standing() !== before || target !== currentPath.current || !idle()) return true;
    const had = newest.current;
    const differs = JSON.stringify(data) !== JSON.stringify(had.data);
    // An answer is also the end of "Couldn't refresh".
    if (!differs && had.error === undefined) return true;
    const next = differs ? polled(had.data as T, data) : (had.data as T);
    if (differs && next === had.data) return true;
    newest.current = { path: target, keep: had.keep, data: next };
    answers.current = holding(answers.current, target, next);
    setState((previous) =>
      previous.path === target
        ? { ...previous, data: next, error: undefined, final: undefined, held: holding(previous.held, target, next) }
        : previous,
    );
    return true;
  }, [refuse]);

  useEffect(() => {
    const query = { data: () => newest.current.data, load: () => load(currentPath.current, true) };
    shown_.add(query);
    return () => void shown_.delete(query);
  }, [load]);

  useFocusEffect(
    useCallback(() => {
      void load(path, false);
      if (path === undefined) return;
      let gone = false;
      let failed = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const wait = () => {
        if (gone || !POLLING.enabled()) return;
        const after = failed ? Math.min(POLLING.every * 2 ** failed, POLLING.longest) : POLLING.every;
        timer = setTimeout(() => void ask(), after + Math.random() * POLLING.spread);
        // In Node, a timer alone does not keep a test or a script from ending.
        (timer as { unref?(): void }).unref?.();
      };
      const ask = async () => {
        clearTimeout(timer);
        timer = undefined;
        const ok = await poll(path, () => !gone);
        failed = ok ? 0 : failed + 1;
        // Not where one has been set meanwhile, by coming back to the app.
        if (timer === undefined) wait();
      };
      // Back in front, it is asked at once. What has nothing to show is loaded, as on opening.
      const again = () => {
        if (newest.current.path === path && newest.current.data !== undefined) void ask();
        else void load(path, false);
      };
      wait();
      const front = onShown((shown) => void (shown && ask()));
      const back = onReturn(again);
      return () => {
        gone = true;
        clearTimeout(timer);
        front();
        back?.();
      };
    }, [load, poll, path]),
  );

  // A change made on a screen above this one is fetched at once, not when this one is shown again: going back
  // shows what is true. Signing in and out changes nothing that is listed.
  const navigation = useNavigation();
  useEffect(
    () =>
      onWrite((written) => {
        if (!written.startsWith('/_sign') && !navigation.isFocused()) void load(currentPath.current, false);
      }),
    [load, navigation],
  );

  const current: State<T> =
    path === undefined
      ? { path, refreshing: false }
      : state.path === path
        ? state
        : { path, data: state.held?.get(path) ?? (keep !== undefined && state.keep === keep ? state.data : undefined), refreshing: false };

  return {
    data: current.data,
    skipped: path === undefined,
    error: current.error,
    final: current.final,
    refreshing: current.refreshing,
    refresh: () => load(path, true),
    retry: () => void load(path, false),
    setData: (data) => {
      if (path !== currentPath.current) return;
      // Anything still in flight is older than this value.
      sequence.current++;
      latest.current = Promise.resolve();
      newest.current = { path, keep, data };
      if (path !== undefined && data !== undefined) answers.current = holding(answers.current, path, data);
      setState((previous) => ({ path, keep, data, refreshing: false, held: path === undefined || data === undefined ? previous.held : holding(previous.held, path, data) }));
    },
    latest: () => {
      const { data, error, ...from } = newest.current;
      const now = currentPath.current;
      if (now === undefined) return {};
      if (from.path === now) return { data, error };
      // What is on screen for the new path: its held answer, else that of the old one while `keep` lasts, else nothing.
      const held = answers.current.get(now);
      if (held !== undefined) return { data: held };
      return keep !== undefined && from.keep === keep ? { data, error, stale: true } : {};
    },
  };
}

/** One query that is ready, refreshes and retries only as a whole. */
export function combineQueries<A, B>(a: Query<A>, b: Query<B>): Query<[A, B]> {
  return {
    data: a.data === undefined || b.data === undefined ? undefined : [a.data, b.data],
    error: a.error ?? b.error,
    final: a.error !== undefined ? a.final : b.final,
    refreshing: a.refreshing || b.refreshing,
    refresh: async () => {
      await Promise.all([a.refresh(), b.refresh()]);
    },
    retry: () => {
      a.retry();
      b.retry();
    },
    setData: (data) => {
      a.setData(data?.[0]);
      b.setData(data?.[1]);
    },
    latest: () => {
      const first = a.latest();
      const second = b.latest();
      return {
        data: first.data === undefined || second.data === undefined ? undefined : [first.data, second.data],
        error: first.error ?? second.error,
      };
    },
  };
}

/** Latest JSON message from a socket path. Reconnects on drop and closes on unmount. */
export function useWebSocket<T>(path: string): T | undefined {
  const [message, setMessage] = useState<{ path: string; value: T }>();

  useEffect(() => {
    let socket: WebSocket;
    let timer: ReturnType<typeof setTimeout>;
    let delay = 1000;
    let closed = false;
    const connect = () => {
      socket = new WebSocket(wsUrl(path));
      socket.onopen = () => {
        delay = 1000;
      };
      socket.onmessage = (event) => {
        try {
          setMessage({ path, value: JSON.parse(event.data) as T });
        } catch {
          // Ignore anything that is not JSON.
        }
      };
      socket.onclose = () => {
        if (closed) return;
        timer = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 30_000);
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      socket.close();
    };
  }, [path]);

  return message?.path === path ? message.value : undefined;
}
