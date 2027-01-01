import { types } from 'node:util';

export class HttpError extends Error {
  status: number;
  fields: Record<string, string> | undefined;

  constructor(status: number, message: string, fields?: Record<string, string>) {
    super(message);
    this.status = status;
    // Which of the inputs was wrong would tell someone turned away that there is something there.
    this.fields = status === 403 || status === 404 ? undefined : fields;
  }
}

/** An error as text. Never throws, whatever was thrown. */
export function describe(error: unknown, full = false): string {
  try {
    const text = error instanceof Error ? ((full && error.stack) || error.message) : String(error);
    return String(text).slice(0, 4000);
  } catch {
    return 'An error that cannot be shown';
  }
}

/**
 * JSON for replies and storage: `NaN` and `Infinity` are refused instead of becoming null. `instead` sees each
 * value as it is, before its `toJSON`, and may say what is written for it.
 */
export const toJson = (value: unknown, instead?: (raw: unknown, item: unknown) => unknown): string =>
  JSON.stringify(value, function (this: Record<string, unknown>, key, item: unknown) {
    const out = instead ? instead(this[key], item) : item;
    if (typeof out === 'number' && !Number.isFinite(out)) throw new TypeError(`${key || 'The value'} is not a finite number`);
    return out;
  });

/** Refuses functions that would run after their transaction ended. */
export function assertPlain(work: Function, what: string): void {
  if (types.isAsyncFunction(work) || types.isGeneratorFunction(work)) throw new Error(`${what} must be synchronous`);
}
