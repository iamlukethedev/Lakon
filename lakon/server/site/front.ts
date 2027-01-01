// The fields at the top of a content file: the part of YAML that people write there, read strictly. Scalars
// (plain or quoted), `[a, b]`, `- item` lines and `- key: value` blocks. Anything else is refused with its line;
// nothing is guessed at.

/** A plain word, which the field's type decides about, or one in quotes. */
export type Scalar = string | null;
export type Value = Scalar | Scalar[] | { [key: string]: Value } | { [key: string]: Value }[];
export type Front = {
  fields: Map<string, Value>;
  /** The line of each field, list item and field of an item, by its path: `links.0.url`. */
  lines: Map<string, number>;
};

export class FrontError extends Error {
  line: number;
  constructor(line: number, problem: string) {
    super(problem);
    this.line = line;
  }
}

const KEY = /^[A-Za-z][A-Za-z0-9_]*$/;
const ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', n: '\n', t: '\t', '/': '/' };
/** How a plain value may not start: YAML would read something else there. */
const MARKS = /^([{}&*!|>%@`\]#,]|[-?:]( |$))/;

/** A quoted text from `from`, and where it ends. */
function quoted(text: string, from: number, line: number): [string, number] {
  const quote = text[from]!;
  let out = '';
  for (let i = from + 1; i < text.length; i++) {
    const c = text[i]!;
    if (quote === '"' && c === '\\') {
      const next = text[++i] ?? '';
      if (!Object.hasOwn(ESCAPES, next)) throw new FrontError(line, `\\${next} is not an escape that is read here: \\" \\\\ \\n \\t`);
      out += ESCAPES[next];
    } else if (c !== quote) out += c;
    else if (quote === "'" && text[i + 1] === "'") (out += "'"), i++;
    else return [out, i + 1];
  }
  throw new FrontError(line, 'the quote is not closed');
}

/** Only a comment may follow a quoted value or a list. */
function nothingAfter(text: string, at: number, line: number): void {
  const rest = text.slice(at);
  if (rest.trim() && !/^\s+#/.test(rest)) throw new FrontError(line, 'there is something after the closing mark');
}

function plain(text: string, line: number, inList: boolean): Scalar {
  if (MARKS.test(text)) throw new FrontError(line, `quote a value that starts with ${text[0]}${/^[|>]/.test(text) ? ' (a value over several lines is not read)' : ''}`);
  if (text.includes(': ') || text.endsWith(':')) throw new FrontError(line, 'quote a value that holds ": "');
  if (text.includes(' #') || text.includes('\t#')) throw new FrontError(line, 'quote a value that holds " #", which otherwise starts a comment');
  if (inList && /[[\]{}]/.test(text)) throw new FrontError(line, 'a list in a list is not read');
  return text === '~' || text === 'null' ? null : text;
}

function flow(text: string, line: number): Scalar[] {
  const out: Scalar[] = [];
  let i = 1;
  for (;;) {
    while (text[i] === ' ') i++;
    if (i >= text.length) throw new FrontError(line, 'the list is not closed with ]');
    if (text[i] === ']') break;
    if (text[i] === ',') throw new FrontError(line, 'the list has an empty place');
    if (text[i] === '"' || text[i] === "'") {
      const [value, end] = quoted(text, i, line);
      out.push(value);
      i = end;
    } else {
      let end = i;
      while (end < text.length && text[end] !== ',' && text[end] !== ']') end++;
      out.push(plain(text.slice(i, end).trimEnd(), line, true));
      i = end;
    }
    while (text[i] === ' ') i++;
    if (text[i] === ',') i++;
    else if (text[i] !== ']') throw new FrontError(line, i >= text.length ? 'the list is not closed with ]' : 'write , between the items of a list');
  }
  nothingAfter(text, i + 1, line);
  return out;
}

/** What follows `key:` or `- ` on its line; `undefined` when nothing does. */
function value(text: string, line: number): Scalar | Scalar[] | undefined {
  if (!text || text.startsWith('# ') || text === '#') {
    if (text) throw new FrontError(line, 'quote a value that starts with #, or leave the comment on its own line');
    return undefined;
  }
  if (text[0] === '"' || text[0] === "'") {
    const [out, end] = quoted(text, 0, line);
    nothingAfter(text, end, line);
    return out;
  }
  if (text[0] === '[') return flow(text, line);
  return plain(text, line, false);
}

/** `key: value`, or null if the text is not one. */
function pair(text: string): [string, string] | null {
  const colon = text.indexOf(':');
  if (colon < 1 || (colon + 1 < text.length && text[colon + 1] !== ' ')) return null;
  const key = text.slice(0, colon);
  return KEY.test(key) ? [key, text.slice(colon + 1).trim()] : null;
}

/** `lines` are those between the `---` marks; `first` is the file's number of the first of them. */
export function readFront(lines: readonly string[], first: number): Front {
  const rows = lines
    .map((raw, i) => ({ raw, line: first + i }))
    .filter(({ raw }) => raw.trim() && !raw.trimStart().startsWith('#'))
    .map(({ raw, line }) => {
      const indent = raw.length - raw.trimStart().length;
      if (raw.slice(0, indent).includes('\t')) throw new FrontError(line, 'indent with spaces, not a tab');
      return { indent, text: raw.slice(indent).trimEnd(), line };
    });
  const fields = new Map<string, Value>();
  const at = new Map<string, number>();
  const dash = (text: string) => text === '-' || text.startsWith('- ');
  let i = 0;

  function items(path: string): Value {
    const indent = rows[i]!.indent;
    const list: Value[] = [];
    while (i < rows.length && rows[i]!.indent >= indent && (rows[i]!.indent > indent || dash(rows[i]!.text))) {
      const row = rows[i]!;
      if (row.indent !== indent) throw new FrontError(row.line, 'this line is set in further than the list it is in');
      const rest = row.text.slice(1).trimStart();
      const under = `${path}.${list.length}`;
      at.set(under, row.line);
      if (!rest) throw new FrontError(row.line, 'write the item on the same line, after "-"');
      const head = pair(rest);
      if (!head) {
        const one = value(rest, row.line);
        if (Array.isArray(one) || one === undefined) throw new FrontError(row.line, 'a list in a list is not read');
        list.push(one);
        i++;
        continue;
      }
      // An object: its other fields are lined up under the first.
      const column = row.indent + row.text.length - rest.length;
      const object: Record<string, Value> = {};
      let entry: [string, string] | null = head;
      let line = row.line;
      i++;
      for (;;) {
        const [key, text] = entry!;
        if (Object.hasOwn(object, key)) throw new FrontError(line, `${key}: given twice`);
        at.set(`${under}.${key}`, line);
        const found = value(text, line);
        if (found !== undefined) object[key] = found;
        else if (i < rows.length && rows[i]!.indent >= column && dash(rows[i]!.text)) throw new FrontError(rows[i]!.line, 'a list inside an item is written [a, b]');
        const next = rows[i];
        if (!next || next.indent <= indent) break;
        entry = pair(next.text);
        if (next.indent !== column || !entry) throw new FrontError(next.line, next.indent !== column ? 'this line is not set in like the field above it' : 'write "field: value"');
        line = next.line;
        i++;
      }
      list.push(object);
    }
    const objects = list.filter((one) => typeof one === 'object' && one !== null).length;
    if (objects && objects !== list.length) throw new FrontError(at.get(`${path}.0`)!, 'a list is of values or of "field: value" items, not both');
    return list as Value;
  }

  while (i < rows.length) {
    const row = rows[i]!;
    if (row.indent) throw new FrontError(row.line, 'this line is set in, and nothing above takes it');
    const found = pair(row.text);
    if (!found) throw new FrontError(row.line, 'write "field: value"');
    const [key, text] = found;
    if (fields.has(key)) throw new FrontError(row.line, `${key}: given twice`);
    at.set(key, row.line);
    i++;
    const one = value(text, row.line);
    if (one !== undefined) fields.set(key, one);
    else if (i < rows.length && dash(rows[i]!.text)) fields.set(key, items(key));
    else fields.set(key, null);
  }
  return { fields, lines: at };
}
