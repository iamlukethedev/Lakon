export const PRIMITIVES = ['Text', 'Number', 'Bool', 'Money', 'Date', 'DateTime', 'Id', 'Email', 'Url'] as const;
export type Primitive = (typeof PRIMITIVES)[number];

export type Type =
  /** `markdown` marks a Text that is Markdown: a page draws it with `markdown`. */
  | { kind: Primitive; markdown?: boolean }
  | { kind: 'choice'; options: string[] }
  /** `public`: of a stored field whose picture anyone may see. */
  | { kind: 'Photo'; public?: boolean }
  /** Only written: from an `input`, by `add`, into who signs in. */
  | { kind: 'Password' }
  | { kind: 'list'; of: Type }
  /** `sure`: fields a `where` has left nothing out of, so they are always there. */
  | { kind: 'record'; name: string; sure?: readonly string[] | undefined }
  /** `soft` marks a form field that may simply not be filled in yet. */
  | { kind: 'optional'; of: Type; soft?: boolean; caller?: string }
  | { kind: 'none' }
  /** Already reported; compatible with everything so one mistake is not reported twice. */
  | { kind: 'error' };

export const ERROR: Type = { kind: 'error' };
export const BOOL: Type = { kind: 'Bool' };
export const TEXT: Type = { kind: 'Text' };
export const NUMBER: Type = { kind: 'Number' };

export const bare = (type: Type): Type => (type.kind === 'optional' ? type.of : type);
export const optional = (type: Type): Type =>
  type.kind === 'optional' || type.kind === 'none' || type.kind === 'error' ? type : { kind: 'optional', of: type };

export type Category = 'number' | 'text' | 'Date' | 'DateTime' | 'Bool' | 'choice' | 'other';

export function category(type: Type): Category {
  switch (bare(type).kind) {
    case 'Number':
    case 'Money':
      return 'number';
    case 'Text':
    case 'Id':
    case 'Email':
    case 'Url':
      return 'text';
    case 'Date':
      return 'Date';
    case 'DateTime':
      return 'DateTime';
    case 'Bool':
      return 'Bool';
    case 'choice':
      return 'choice';
    default:
      return 'other';
  }
}

export function typeName(type: Type): string {
  switch (type.kind) {
    case 'choice':
      return type.options.join(' | ');
    case 'list':
      return `[${typeName(type.of)}]`;
    case 'record':
      // The record of a `return {...}` or of a list written out is named by its fields.
      return type.name === '(user)' || type.name === '(anyone)' ? 'user' : type.name;
    case 'optional':
      return `${typeName(type.of)}?`;
    case 'error':
      return 'unknown';
    default:
      return type.kind;
  }
}

/** Whether a value of `from` can be stored where `to` is wanted. */
/** The fields known to be there, as a text to compare two types by. */
export const sureness = (type: Type): string =>
  type.kind === 'optional' || type.kind === 'list' ? sureness(type.of) : type.kind === 'record' && type.sure ? [...type.sure].sort().join() : '';

/** `type` without what a `where` made sure of. */
export function unsure(type: Type): Type {
  // The same object where there is nothing to drop: some types are filled in later.
  if (!sureness(type)) return type;
  if (type.kind === 'record') return type.sure ? { kind: 'record', name: type.name } : type;
  if (type.kind === 'optional' || type.kind === 'list') return { ...type, of: unsure(type.of) } as Type;
  return type;
}

export function assignable(from: Type, to: Type): boolean {
  if (from.kind === 'error' || to.kind === 'error') return true;
  if (to.kind === 'optional') return from.kind === 'none' || assignable(bare(from), to.of);
  if (from.kind === 'optional' || from.kind === 'none') return false;
  if (from.kind === 'choice') return to.kind === 'choice' && from.options.every((o) => to.options.includes(o));
  if (from.kind === 'Photo') return to.kind === 'Photo';
  if (from.kind === 'list') return to.kind === 'list' && assignable(from.of, to.of);
  if (from.kind === 'record') return to.kind === 'record' && to.name === from.name;
  const group = category(from);
  return group !== 'other' && group === category(to);
}
