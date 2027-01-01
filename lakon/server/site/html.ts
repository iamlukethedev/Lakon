// The only way a page is written. Text is always escaped, and there is no way to put HTML in: what is not
// text is an `Html` this file made, which data can never be.

let make: (text: string) => Html;
let read: (value: unknown) => string | undefined;

export class Html {
  #text: string;
  private constructor(text: string) {
    this.#text = text;
  }
  toString(): string {
    return this.#text;
  }
  static {
    make = (text) => new Html(text);
    read = (value) => (typeof value === 'object' && value !== null && #text in value ? value.#text : undefined);
  }
}
export type Child = Html | string | number | null | undefined | false | readonly Child[];
export type Attrs = Record<string, string | number | boolean | null | undefined>;

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Good in text and in a quoted attribute. Characters XML refuses are dropped, so a feed stays readable. */
export const escape = (text: string): string =>
  text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"']/g, (c) => ENTITIES[c]!);

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The address if it is one a page may hold, or null: https, http on this machine, mail, or a path of this site. */
export function safeUrl(value: unknown): string | null {
  // Spaces, control characters and backslashes are read differently by different readers.
  if (typeof value !== 'string' || !value || /[\u0000-\u0020\u007f-\u009f\\]/.test(value)) return null;
  if (value.startsWith('/')) return value.startsWith('//') ? null : value;
  if (value.startsWith('#') || value.startsWith('?')) return value;
  if (/^mailto:./i.test(value)) return value;
  if (!/^https?:\/\/[^/]/i.test(value)) return null;
  try {
    const url = new URL(value);
    // A name before an `@` passes one place off as another.
    if (url.username || url.password) return null;
    return url.protocol === 'https:' || LOCAL.has(url.hostname) ? value : null;
  } catch {
    return null;
  }
}

const VOID = new Set(['br', 'hr', 'img', 'input', 'link', 'meta', 'source', 'wbr']);
const ADDRESSES = new Set(['href', 'src', 'action', 'formaction', 'poster', 'xlink:href', 'cite']);

function children(child: Child): string {
  if (child === null || child === undefined || child === false) return '';
  if (typeof child === 'string') return escape(child);
  if (typeof child === 'number') return String(child);
  if (Array.isArray(child)) {
    let out = '';
    for (const one of child) out += children(one);
    return out;
  }
  const made = read(child);
  if (made === undefined) throw new TypeError('Only text, numbers and HTML made here can be put in a page');
  return made;
}

export function el(tag: string, attrs?: Attrs | null, ...inside: Child[]): Html {
  if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(tag) || /^(style|iframe|object|embed|base)$/i.test(tag)) throw new Error(`No <${tag}> in a page`);
  if (/^script$/i.test(tag) && (inside.length || !/^\/(?!\/)/.test(String(attrs?.src ?? '')))) throw new Error('A script is a file of this site');
  let out = `<${tag}`;
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (!/^[a-zA-Z][a-zA-Z0-9:_-]*$/.test(name) || /^(on|style$|srcdoc$|srcset$)/i.test(name)) throw new Error(`No attribute ${name} in a page`);
    if (value === true) {
      out += ` ${name}`;
      continue;
    }
    const lower = name.toLowerCase();
    const text = ADDRESSES.has(lower) ? safeUrl(String(value)) : String(value);
    if (text !== null) out += ` ${name}="${escape(text)}"`;
  }
  out += '>';
  if (VOID.has(tag)) return make(out);
  return make(`${out}${children(inside)}</${tag}>`);
}

/** Several pieces as one. */
export const join = (...parts: Child[]): Html => make(children(parts));
export const DOCTYPE = make('<!doctype html>');
