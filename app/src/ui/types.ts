import type { Tone } from './palette';

export type { Tone };

export interface Query<T> {
  data: T | undefined;
  error: string | undefined;
  /** The server refused: asking again would be refused again. */
  final?: boolean;
  refreshing: boolean;
  refresh(): Promise<void>;
  retry(): void;
  setData(data: T | undefined): void;
  /** The newest result, without waiting for a render. `stale`: it is that of a previous path. */
  latest(): { data?: T; error?: string; stale?: boolean };
  /** There is nothing to ask for yet, so there will be no data. */
  skipped?: boolean;
}

export interface Mutation<V> {
  run(variables: V): Promise<void>;
  pending: boolean;
}

export interface FieldBinding<T> {
  value: T;
  error?: string;
  /** For a list of rows: what the server refused about one of them. */
  row?: { index: number; problem: string };
  onChange(value: T): void;
}

export type Validator<T> = (value: T) => string | undefined;

export interface Form<V> {
  errors?: string[];
  /** Current, untrimmed values. */
  values: V;
  field<K extends keyof V>(name: K): FieldBinding<V[K]>;
  /** Trims strings, validates, shows field errors, then calls onSubmit with the trimmed values. */
  submit(): void;
  /** For another button: checks the fields it sends, says what is wrong beside each, then runs it. */
  send(names: readonly (keyof V)[], needed: readonly (keyof V)[], run: (values: V) => Promise<void>, sent?: Readonly<Record<string, keyof V | ''>>): Promise<void>;
  submitting: boolean;
  /** Back to the initial values as they are after the next render, with no errors showing. */
  /** Back to the starting values, with `sent` standing in until new data arrives. */
  reset(sent?: Partial<V>): void;
}
