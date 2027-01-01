import { useRef, useState } from 'react';
import { ApiError, errorMessage, working } from '../shared/api';
import { question, tell } from './dialog';
import type { Mutation } from './types';

/** Refusals that come with a way to load what has changed. */
export const renewals = new WeakMap<object, () => void>();

/** What the server refused is said as it is: only a fault is announced as one. */
export const alertFailure = (error: unknown) => {
  if (!(error instanceof ApiError && error.status >= 400 && error.status < 500)) return tell('Something went wrong', errorMessage(error));
  const latest = renewals.get(error);
  if (!latest) return tell(errorMessage(error));
  question({ title: errorMessage(error), confirm: 'Load latest', cancel: 'Close' }, (yes) => void (yes && latest()));
};

/** Shows an error alert on failure. */
export function useMutation<V = void>(
  mutate: (variables: V) => Promise<unknown>,
  options?: {
    onSuccess?(variables: V): void;
    /** Apply an optimistic update; the returned function rolls it back on failure. */
    onMutate?(variables: V): (() => void) | void;
  },
): Mutation<V> {
  const [pending, setPending] = useState(false);
  const busy = useRef(false);

  const run = async (variables: V) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    let rollback: (() => void) | void = undefined;
    const done = working();
    try {
      rollback = options?.onMutate?.(variables);
      await mutate(variables);
    } catch (error) {
      rollback?.();
      alertFailure(error);
      return;
    } finally {
      done();
      busy.current = false;
      setPending(false);
    }
    options?.onSuccess?.(variables);
  };

  return { run, pending };
}
