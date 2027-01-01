import type { Diagnostics, Fix, Span } from './diagnostics.ts';

export type StringPart = { text: string } | { tokens: Token[]; span: Span };

export type Token = Span &
  (
    | { kind: 'word'; value: string }
    | { kind: 'number'; value: string }
    | { kind: 'punct'; value: string }
    | { kind: 'string'; value: string; parts: StringPart[] }
    | { kind: 'path'; value: string; parts: StringPart[] }
    | { kind: 'end'; value: '' }
  );

/** One source line and the lines indented under it. */
export interface Line {
  file: string;
  number: number;
  /** Characters before the statement. */
  offset: number;
  text: string;
  children: Line[];
  continuation?: Line[];
}

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

const CONTAINER = /^(app|site|screen|page|view|type|api|flow|for|row|column|card|grid|section|hero|aside|list|form)\b/;

/** Builds the indentation tree. Each badly indented block is reported once. */
/** The words with a `-` in a choice, `a | b-c`, of any of `sources`; text in quotes and comments says nothing. */
export function hyphenatedChoices(sources: readonly string[]): string[] {
  const word = '[A-Za-z_]\\w*(?:-[A-Za-z_]\\w*)*';
  const choice = new RegExp(`(?<![\\w-])${word}(?:[ \\t]*\\|(?!\\|)[ \\t]*${word})+`, 'g');
  const found = sources.flatMap((source) => source.replace(/"(?:\\.|[^"\\\n])*"|#.*/g, '').match(choice) ?? []);
  return [...new Set(found.flatMap((list) => list.split('|').map((each) => each.trim())).filter((each) => each.includes('-')))];
}

export function readLines(file: string, source: string, diagnostics: Diagnostics): Line[] {
  const root: Line = { file, number: 0, offset: -2, text: '', children: [] };
  const stack: { line: Line; indent: number; badChild?: number }[] = [{ line: root, indent: -2 }];

  const rows = source.split(/\r?\n/);
  const replies = wrappedReplies(file, rows);
  unbrace(file, rows, diagnostics, replies);
  const unit = reindent(file, rows, diagnostics);

  rows.forEach((raw, index) => {
    const leading = /^[ \t]*/.exec(raw)![0];
    const text = raw.slice(leading.length).trimEnd();
    if (text === '' || text.startsWith('#')) return;

    const span = { file, line: index + 1, column: 1, length: leading.length };
    const level = unit ? levels(leading, unit) : undefined;
    const indent = level === undefined ? leading.replaceAll('\t', '  ').length : level * 2;
    const tabbed = level === undefined && leading.includes('\t');
    if (tabbed) {
      diagnostics.report('tab-indent', span, 'Indent with spaces, not tabs: 2 spaces for each level.', {
        replace: ' '.repeat(indent),
        // Tabs and spaces together may mean more than one depth.
        safe: /^\t+$/.test(leading),
      });
    }

    while (stack.length > 1 && stack.at(-1)!.indent >= indent) stack.pop();
    // An indented line is never a new top-level declaration.
    if (stack.length === 1 && indent > 0 && root.children.length > 0) {
      stack.push({ line: root.children.at(-1)!, indent: 0 });
    }
    // A misaligned line under a statement that takes no children was meant to be its sibling.
    const top = stack.at(-1)!;
    if (stack.length > 1 && indent !== top.indent + 2 && !CONTAINER.test(top.line.text)) stack.pop();
    const parent = stack.at(-1)!;
    const wanted = parent.indent + 2;
    if (indent !== wanted) {
      if (!tabbed && parent.badChild !== indent) {
        diagnostics.report(
          'bad-indent',
          { ...span, length: Math.max(1, leading.length) },
          `Indented by ${indent} space${indent === 1 ? '' : 's'} where ${wanted} were expected. Indent each level by exactly 2 spaces.`,
        );
      }
      parent.badChild = indent;
    }

    const line: Line = { file, number: index + 1, offset: leading.length, text, children: [] };
    if (replies.has(index)) line.continuation = replies.get(index)!;
    parent.line.children.push(line);
    // An under-indented line still stands at the level it should have had.
    stack.push({ line, indent: Math.max(indent, wanted) });
  });

  return root.children;
}

/** How many whole units of indentation `leading` is, or nothing if it is not a whole number. */
function levels(leading: string, unit: string): number | undefined {
  const count = leading.length / unit.length;
  return Number.isInteger(count) && leading === unit.repeat(count) ? count : undefined;
}

/**
 * A file that consistently indents by something other than 2 spaces (3, 4, a tab) is one mistake:
 * report it once, with the edits for every line, and read the file as if they had been made.
 */
function reindent(file: string, rows: string[], diagnostics: Diagnostics): string | undefined {
  const indented = rows.flatMap((raw, index) => {
    const leading = /^[ \t]*/.exec(raw)![0];
    const text = raw.slice(leading.length);
    return leading && text.trim() ? [{ leading, line: index + 1, comment: text.startsWith('#') }] : [];
  });
  const code = indented.filter((row) => !row.comment);
  if (!code.length) return undefined;

  const smallest = code.reduce((a, b) => (b.leading.length < a.leading.length ? b : a)).leading;
  const tabs = code.every((row) => /^\t+$/.test(row.leading));
  const unit = tabs ? '\t' : /^( | {3,})$/.test(smallest) ? smallest : undefined;
  if (!unit || !code.every((row) => levels(row.leading, unit) !== undefined)) return undefined;

  const fix = indented.flatMap(({ leading, line }) => {
    const level = levels(leading, unit);
    return level === undefined ? [] : [{ line, column: 1, length: leading.length, replacement: '  '.repeat(level) }];
  });
  const first = code[0]!;
  const span = { file, line: first.line, column: 1, length: first.leading.length };
  if (tabs) diagnostics.report('tab-indent', span, 'This file indents with tabs. Use 2 spaces for each level.', { fix, safe: true });
  else diagnostics.report('bad-indent', span, `This file indents by ${unit.length} spaces. Indent each level by exactly 2 spaces.`, { fix, safe: true });
  return unit;
}

/** Keep physical positions when a reply puts each field on its own line.
 * A closing brace must line up with its opener. Never consume a sibling. */
function wrappedReplies(file: string, rows: string[]): Map<number, Line[]> {
  const replies = new Map<number, Line[]>();
  for (let i = 0; i < rows.length; i++) {
    const opener = /^( *)return +\{ *(?:#.*)?$/.exec(rows[i]!);
    if (!opener) continue;
    const lines: Line[] = [];
    let indent = opener[1]!.length + 2;
    for (let j = i + 1; j < rows.length; j++) {
      const raw = rows[j]!;
      const text = raw.trim();
      if (!text || text.startsWith('#')) continue;
      const closes = /^\},? *(?:#.*)?$/.test(text);
      if (closes) indent -= 2;
      if (!raw.startsWith(' '.repeat(indent)) || raw[indent] !== text[0]) break;
      if (!closes && !/^(?:\w+ *:|\.\.\.)/.test(text)) break;
      lines.push({ file, number: j + 1, offset: indent, text, children: [] });
      if (closes && indent === opener[1]!.length) {
        replies.set(i, lines);
        rows.fill('', i + 1, j + 1);
        i = j;
        break;
      }
      if (text.endsWith('{')) indent += 2;
    }
  }
  return replies;
}

/**
 * Blocks and request bodies written with braces. Reported once, and read as if they had been
 * indented (or left out), so the rest of the file is still checked.
 */
function unbrace(file: string, rows: string[], diagnostics: Diagnostics, replies: Map<number, Line[]>): void {
  const edits: Fix[] = [];
  let open = 0;
  let first: Span | undefined;
  // Where the indentation already says what the braces say, taking them out changes nothing.
  const depths: number[] = [];
  let agreed = true;
  for (let i = 0; i < rows.length; i++) {
    if (replies.has(i)) continue;
    // A comment after a brace is not part of it.
    const row = rows[i]!.replace(/\s+#[^"]*$/, '').trimEnd();
    const leading = /^[ \t]*/.exec(row)![0];
    const text = row.slice(leading.length);
    const brace = { file, line: i + 1, column: row.length, length: 1 };
    const closes = open > 0 && /^\}[;,]?$/.test(text);
    if (open && !closes && text && !text.startsWith('#') && leading.length <= depths.at(-1)!) agreed = false;
    if (closes && leading.length !== depths.at(-1)) agreed = false;
    const object = /^(add|return)\b/.test(text);
    if (text.endsWith('{') && !text.startsWith('api ') && (object || /\/\S*\s*\{$/.test(text))) {
      diagnostics.report('syntax', brace, object ? 'Write the fields on one line: `{name: value, other: value}`.' : 'Write the request body on one line: `POST /path {name: value}`.');
      let end = i + 1;
      while (end < rows.length && !/^\s*\}/.test(rows[end]!)) end++;
      if (end < rows.length) for (let j = i + 1; j <= end; j++) rows[j] = '';
    } else if (text.endsWith('{') && CONTAINER.test(text)) {
      first ??= brace;
      open++;
      depths.push(leading.length);
      const kept = row.slice(0, -1).trimEnd();
      edits.push({ line: i + 1, column: kept.length + 1, length: row.length - kept.length, replacement: '' });
      rows[i] = kept;
    } else if (open && /^\}[;,]?$/.test(text)) {
      open--;
      depths.pop();
      edits.push({ line: i + 1, column: leading.length + 1, length: text.length, replacement: '' });
      rows[i] = '';
    }
  }
  if (first) diagnostics.report('foreign-syntax', first, 'Lakon nests by indentation, not braces. Indent children by 2 spaces and remove `{` and `}`.', { fix: edits, safe: agreed && !open });
}

const PUNCT = ['...', '->', '??', '==', '!=', '<=', '>=', '+', '-', '*', '/', '<', '>', '=', '(', ')', '[', ']', '{', '}', ':', ',', '.', '|', '?'];

export function tokenize(line: Line, diagnostics: Diagnostics): Token[] {
  const tokens = scan(line.text, line.offset + 1, line, diagnostics);
  for (const next of line.continuation ?? []) {
    tokens.pop(); // Only the final line ends the statement.
    for (const token of scan(next.text, next.offset + 1, next, diagnostics)) tokens.push(token);
  }
  return tokens;
}

function scan(text: string, column: number, line: Line, diagnostics: Diagnostics): Token[] {
  const tokens: Token[] = [];
  const at = (start: number, end: number): Span => ({
    file: line.file,
    line: line.number,
    column: column + start,
    length: end - start,
  });

  const delimiters = new Map<number, string>();
  let i = 0;
  while (i < text.length) {
    const char = text[i]!;
    if (char === ' ' || char === '\t') {
      i++;
      continue;
    }
    if (char === '#') break;
    const start = i;
    const previous = tokens.at(-1);

    if (char === '/' && previous?.kind === 'word' && HTTP_METHODS.includes(previous.value)) {
      const parts: StringPart[] = [];
      let literal = '';
      // A `,` or `;` that ends the line is punctuation from elsewhere, not part of the address.
      while (i < text.length && text[i] !== ' ' && !/^[,;]+\s*(#|$)/.test(text.slice(i))) {
        if (text[i] === '{') {
          const close = closingBrace(text, i);
          if (close < 0) {
            diagnostics.report('unclosed-interpolation', at(i, text.length), 'This `{` in the path is never closed with `}`.');
            i = text.length;
            break;
          }
          parts.push({ text: literal }, interpolation(i, close));
          literal = '';
          i = close + 1;
        } else literal += text[i++];
      }
      parts.push({ text: literal });
      tokens.push({ kind: 'path', value: text.slice(start, i), parts, ...at(start, i) });
    } else if (char === '"') {
      tokens.push(string('"'));
    } else if (char === "'" || char === '`') {
      tokens.push(foreignString(char));
    } else if (slip()) {
      continue;
    } else if (/[A-Za-z_]/.test(char)) {
      while (i < text.length && /\w/.test(text[i]!)) i++;
      // `check-up`, where a type declares it: one word, unspaced, everywhere.
      for (const word of diagnostics.hyphenated) {
        const end = start + word.length;
        if (end > i && text.startsWith(word, start) && !/\w/.test(text[end] ?? '')) i = end;
      }
      tokens.push({ kind: 'word', value: text.slice(start, i), ...at(start, i) });
    } else if (/\d/.test(char)) {
      const number = /^\d+(\.\d+)?/.exec(text.slice(i))![0];
      i += number.length;
      tokens.push({ kind: 'number', value: number, ...at(start, i) });
    } else {
      const punct = PUNCT.find((candidate) => text.startsWith(candidate, i));
      if (!punct) {
        diagnostics.report('syntax', at(i, i + 1), `\`${char}\` is not part of the language.`);
        i++;
        continue;
      }
      i += punct.length;
      tokens.push({ kind: 'punct', value: punct, ...at(start, i) });
    }
  }

  tokens.push({ kind: 'end', value: '', ...at(i, i + 1) });
  return tokens;

  /** A text starting at `i`, closed by `quote`. */
  function string(quote: '"' | "'" | '`'): Token {
    const start = i;
    const parts: StringPart[] = [];
    let literal = '';
    let closed = false;
    i++;
    while (i < text.length) {
      const next = text[i]!;
      if (next === quote) {
        closed = true;
        i++;
        break;
      }
      // A template literal inserts with `${...}`.
      if (quote === '`' && next === '$' && text[i + 1] === '{') {
        i++;
        continue;
      }
      if (quote === '"' && next === '$' && text[i + 1] === '{') {
        diagnostics.report('foreign-syntax', at(i, i + 2), '`{value}` inserts a value: there is no `${...}`. For a dollar sign before a value, write `\\$`.');
        i++;
        continue;
      }
      if (next === '\\' && i + 1 < text.length) {
        const escaped = text[i + 1]!;
        literal += escaped === 'n' ? '\n' : escaped;
        i += 2;
      } else if (next === '{') {
        const close = closingBrace(text, i, delimiters);
        if (close < 0) {
          const end = text.indexOf(quote, i);
          diagnostics.report(
            'unclosed-interpolation',
            at(i, end < 0 ? text.length : end),
            'This `{` is never closed with `}`. Write `\\{` to show a brace.',
          );
          closed = true;
          i = text.length;
          break;
        }
        parts.push({ text: literal }, interpolation(i, close));
        literal = '';
        i = close + 1;
      } else {
        literal += next;
        i++;
      }
    }
    if (!closed) diagnostics.report('unclosed-string', at(start, text.length), `This text is missing its closing \`${quote === '"' ? '"' : quote}\`.`);
    parts.push({ text: literal });
    return { kind: 'string', value: text.slice(start, i), parts, ...at(start, i) };
  }

  /** Text in single quotes or backticks, read as if it had double ones. */
  function foreignString(quote: "'" | '`'): Token {
    const start = i;
    if (text.indexOf(quote, i + 1) < 0) {
      diagnostics.report('syntax', at(i, i + 1), 'Text is written in double quotes: `"..."`.');
      i = text.length;
      return { kind: 'string', value: '', parts: [{ text: '' }], ...at(start, i) };
    }
    const token = string(quote);
    const body = text.slice(start + 1, i - 1);
    const rewritten = quote === '`' ? body.replaceAll('${', '{') : body;
    // Braces already there would start to mean something else.
    const certain = !body.includes('"') && !body.includes('\\') && !(quote === '`' ? /(^|[^$])\{/ : /\{/).test(body);
    const what = quote === '`' ? 'There are no template literals. Write `"...{value}..."`.' : 'Text is written in double quotes: `"..."`.';
    diagnostics.report('foreign-syntax', at(start, i), what, certain ? { replace: `"${rewritten}"`, safe: true } : {});
    return token;
  }

  /** Operators of other languages at `i`. Takes them, standing in the Lakon word where there is one. */
  function slip(): boolean {
    const start = i;
    const rest = text.slice(i);
    const word = (value: string) => tokens.push({ kind: 'word', value, ...at(start, i) });
    const punct = (value: string) => tokens.push({ kind: 'punct', value, ...at(start, i) });
    /** `replacement`, kept apart from what it touches. */
    const spaced = (replacement: string) =>
      `${/\s|\(/.test(text[start - 1] ?? ' ') ? '' : ' '}${replacement}${/\s/.test(text[i] ?? ' ') ? '' : ' '}`;

    if (rest.startsWith('&&') || rest.startsWith('||')) {
      i += 2;
      const value = rest[0] === '&' ? 'and' : 'or';
      diagnostics.report('foreign-syntax', at(start, i), `Write \`${value}\`, not \`${rest.slice(0, 2)}\`.`, { replace: spaced(value), safe: true });
      word(value);
    } else if (rest.startsWith('===') || rest.startsWith('!==')) {
      i += 3;
      const value = rest.slice(0, 2);
      diagnostics.report('foreign-syntax', at(start, i), `Write \`${value}\`, not \`${value}=\`.`, { replace: value, safe: true });
      punct(value);
    } else if (rest.startsWith('??')) {
      i += 2;
      punct('??');
    } else if (rest.startsWith('?.') && /[A-Za-z_]/.test(rest[2] ?? '')) {
      // `a?.b` is what `a.b` already means.
      i += 2;
      punct('.');
    } else if (rest.startsWith('!') && !rest.startsWith('!=')) {
      i += 1;
      const before = tokens.at(-1);
      // `not` binds looser than comparisons, so it cannot follow one.
      const leads = !before || before.kind === 'word' || before.value === '(';
      if (!leads) {
        diagnostics.report('syntax', at(start, i), 'Write `not (...)`, not `!`. `not` cannot follow an operator without parentheses.');
        return true;
      }
      // The same meaning only when what `!` covers is all that `not` would.
      const certain = /^!\s*(\([^()]*\)|[A-Za-z_][\w.]*)\s*($|#|->|\)|\}|and\b|or\b|&&|\|\||if\b|else\b|\?)/.test(rest);
      diagnostics.report('foreign-syntax', at(start, i), 'Write `not`, not `!`.', certain ? { replace: spaced('not'), safe: true } : {});
      word('not');
    } else if (rest.startsWith('//') && /\s/.test(text[start - 1] ?? ' ')) {
      i = text.length;
      diagnostics.report('foreign-syntax', at(start, start + 2), 'A comment starts with `#`, not `//`.', { replace: '#', safe: true });
    } else if (rest.startsWith(';')) {
      i += 1;
      const trailing = /^\s*(#.*)?$/.test(text.slice(i));
      diagnostics.report(
        trailing ? 'foreign-syntax' : 'syntax',
        at(start, i),
        trailing ? 'Lines do not end with `;`.' : 'There is no `;`. Write one statement per line.',
        trailing ? { replace: '', safe: true } : {},
      );
    } else return false;
    return true;
  }

  function interpolation(open: number, close: number): StringPart {
    // Pad the escaped delimiters on the outside so later diagnostic columns stay exact.
    let inner = text.slice(open + 1, close);
    if (delimiters.size) {
      const chars = inner.split('');
      for (let i = open + 1; i < close; i++) {
        const pair = delimiters.get(i);
        if (pair) {
          chars[i - open - 1] = pair[0]!;
          chars[i - open] = pair[1]!;
        }
      }
      inner = chars.join('');
      delimiters.clear();
    }
    return {
      tokens: scan(inner, column + open + 1, line, diagnostics),
      span: at(open, close + 1),
    };
  }
}

function closingBrace(text: string, open: number, delimiters?: Map<number, string>): number {
  let escaped = false;
  let depth = 0;
  let quoted = false;
  for (let i = open; i < text.length; i++) {
    const char = text[i];
    if (delimiters && !quoted && char === '\\' && text[i + 1] === '"') {
      delimiters.set(i++, escaped ? '" ' : ' "');
      escaped = !escaped;
    } else if (escaped) {
      if (char === '\\') i++;
    } else if (quoted) {
      if (char === '\\') i++;
      else if (char === '"') quoted = false;
    } else if (char === '"') {
      // A quote after the last brace ends the surrounding text.
      if (text.indexOf('}', i) < 0) return -1;
      quoted = true;
    } else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return i;
  }
  return -1;
}
