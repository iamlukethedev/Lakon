export interface Span {
  file: string;
  line: number;
  /** 1-based */
  column: number;
  length: number;
}

export interface Fix {
  line: number;
  column: number;
  length: number;
  replacement: string;
}

export interface Diagnostic extends Span {
  code: string;
  message: string;
  /** Valid options at this point. */
  expected?: string[];
  /** Closest match. */
  suggestion?: string;
  /**
   * Edits that are certainly what the author meant, to apply together. Columns refer to the file as
   * checked, so apply the last edit first. This is the shape in `--json` output too.
   */
  fix?: Fix[];
  /**
   * With a `fix`: whether `check --fix` applies it. A safe one has one reading and means what was written: it
   * drops no rule, widens no access and decides nothing about rounding money, removing or sending. One that
   * is not safe is a choice for the author.
   */
  safe?: boolean;
}

/** Whoever makes a fix says whether it is safe: `replace` for the span reported, `fix` for edits elsewhere or several. */
export type Extra = { expected?: readonly string[]; suggestion?: string } & (
  | { replace?: never; fix?: never; safe?: never }
  | { replace: string | undefined; fix?: never; safe: boolean }
  | { replace?: never; fix: Fix[] | undefined; safe: boolean }
);

/** Errors about the language's own closed set of words. */
const VOCABULARY = new Set(['unknown-view', 'unknown-keyword', 'unknown-style', 'unknown-format']);

/** Errors that make the rest of their line unreliable. */
const SYNTAX = new Set(['syntax', 'unclosed-string', 'unclosed-interpolation']);

export class Diagnostics {
  readonly list: Diagnostic[] = [];
  private broken = new Set<string>();
  private seen = new Set<string>();
  /** The choice words with a `-` that the types of the project declare: the lexer reads each as one word. */
  hyphenated: readonly string[] = [];
  /** The labels types give choice words, by word: a word shows one way in the whole project. */
  readonly labels = new Map<string, { text: string; span: Span }>();

  /** True the first time it is asked about `key`, for a mistake that spreads over several lines. */
  once(key: string): boolean {
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    return true;
  }

  /** What `work` gives, and whether it was wrong; nothing of what it reports is kept, or counted as said. */
  aside<T>(work: () => T): { result: T; wrong: boolean } {
    const [said, broken, seen] = [this.list.length, this.broken, this.seen];
    [this.broken, this.seen] = [new Set(broken), new Set(seen)];
    const result = work();
    const wrong = this.list.length > said;
    this.list.length = said;
    [this.broken, this.seen] = [broken, seen];
    return { result, wrong };
  }

  asked(key: string): boolean {
    return this.seen.has(key);
  }

  report(code: string, span: Span, message: string, extra: Extra = {}): void {
    const line = `${span.file}:${span.line}`;
    if (this.broken.has(line)) return;
    const key = `${line}:${span.column}:${code}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (SYNTAX.has(code)) this.broken.add(line);

    const { file, column, length } = span;
    const diagnostic: Diagnostic = { code, file, line: span.line, column, length: Math.max(1, length), message };
    if (extra.expected?.length) diagnostic.expected = [...extra.expected];
    if (extra.suggestion !== undefined) diagnostic.suggestion = extra.suggestion;
    if (extra.fix) diagnostic.fix = extra.fix;
    else if (extra.replace !== undefined) {
      diagnostic.fix = [{ line: span.line, column, length, replacement: extra.replace }];
    }
    if (diagnostic.fix) diagnostic.safe = extra.safe === true;
    this.list.push(diagnostic);
  }

  /**
   * Reports a misspelling and suggests the closest option. A fix is offered only when exactly one
   * option matches ignoring case, or for a near miss of one of the language's own words.
   */
  unknown(code: string, span: Span, message: string, word: string, options: readonly string[]): void {
    const { suggestion, sameCase, near } = closest(word, options);
    const certain = sameCase || (near && VOCABULARY.has(code));
    this.report(code, span, suggestion ? `${message} Did you mean \`${suggestion}\`?` : message, {
      expected: options,
      suggestion,
      replace: certain ? suggestion : undefined,
      safe: true,
    });
  }

  sorted(): Diagnostic[] {
    return [...this.list].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column);
  }
}

/** Edit distance counting a swap of neighbours as one. */
function distance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      }
      rows[i]![j] = best;
    }
  }
  return rows[a.length]![b.length]!;
}

export function closest(word: string, options: readonly string[]): { suggestion?: string; sameCase: boolean; near: boolean } {
  const scored = options
    .filter((option) => option !== word)
    .map((option) => ({
      option,
      score: option.toLowerCase() === word.toLowerCase() ? 0 : distance(word.toLowerCase(), option.toLowerCase()),
    }))
    .filter(({ option, score }) => score <= 2 && score < Math.max(2, Math.min(word.length, option.length)))
    .sort((a, b) => a.score - b.score);
  const best = scored[0];
  if (!best) return { sameCase: false, near: false };
  const unique = scored[1]?.score !== best.score;
  return { suggestion: best.option, sameCase: best.score === 0 && unique, near: best.score === 1 && word.length > 2 && unique };
}

export function render(diagnostic: Diagnostic, source: string): string {
  const { file, line, column, length, code, message, expected } = diagnostic;
  const text = (source.split(/\r?\n/)[line - 1] ?? '').replaceAll('\t', ' ');
  const gutter = String(line).length;
  const out = [
    `${file}:${line}:${column} error[${code}]: ${message}`,
    `  ${line} | ${text}`,
    `  ${' '.repeat(gutter)} | ${' '.repeat(column - 1)}${'^'.repeat(Math.max(1, Math.min(length, text.length - column + 2)))}`,
  ];
  if (expected) out.push(`  expected one of: ${expected.join(', ')}`);
  return out.join('\n');
}
