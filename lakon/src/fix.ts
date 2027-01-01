// `lakon check --fix`: applies the fixes the compiler is sure of, and keeps the result only if it is better.
import type { Source } from './compile.ts';
import type { Diagnostic, Fix } from './diagnostics.ts';

/** A line as it was, `''` for one that is new, and as it is now. */
export interface Change {
  file: string;
  line: number;
  old: string;
  new: string;
}

export interface Fixed {
  /** Every source, changed or not. */
  sources: Source[];
  changes: Change[];
  /** What is still wrong. */
  diagnostics: Diagnostic[];
}

const ROUNDS = 5;

/** The lines of a file, each with its line ending, and the line of the file it was before any fix. */
interface Line {
  text: string;
  end: string;
  from: number | undefined;
}

interface File {
  file: string;
  lines: Line[];
}

interface State {
  files: File[];
  diagnostics: Diagnostic[];
}

function read({ file, text }: Source): File {
  const parts = text.split(/(\r?\n)/);
  const lines: Line[] = [];
  for (let i = 0; i < parts.length; i += 2) lines.push({ text: parts[i]!, end: parts[i + 1] ?? '', from: lines.length + 1 });
  return { file, lines };
}

const written = ({ file, lines }: File): Source => ({ file, text: lines.map((line) => line.text + line.end).join('') });

const overlaps = (a: Fix, b: Fix) =>
  a.line === b.line && (a.column === b.column ? true : a.column < b.column ? a.column + a.length > b.column : b.column + b.length > a.column);

/** `file` with the edits made, the last first. A new line in a replacement ends as the file's lines do. */
function edit(file: File, edits: Fix[]): File {
  const eol = file.lines.find((line) => line.end)?.end ?? '\n';
  const texts = file.lines.map((line) => line.text);
  /** The lines that have whole lines put before them: what they were is still after those. */
  const after = new Set<number>();
  for (const fix of [...edits].sort((a, b) => b.line - a.line || b.column - a.column)) {
    const at = fix.line - 1;
    const text = texts[at];
    if (text === undefined) continue;
    texts[at] = text.slice(0, fix.column - 1) + fix.replacement + text.slice(fix.column - 1 + fix.length);
    if (fix.column === 1 && !fix.length && fix.replacement.endsWith('\n')) after.add(at);
  }
  const lines = file.lines.flatMap((line, at) => {
    const parts = texts[at]!.split('\n');
    const kept = after.has(at) ? parts.length - 1 : 0;
    return parts.map((text, i): Line => ({ text, end: i === parts.length - 1 ? line.end : eol, from: i === kept ? line.from : undefined }));
  });
  return { ...file, lines };
}

/** `state` with the fixes of `chosen`: one that would edit where an earlier one does is left for the next round. */
function apply(state: State, chosen: Diagnostic[]): File[] | undefined {
  const edits = new Map<string, Fix[]>();
  for (const { file, fix } of chosen) {
    const had = edits.get(file) ?? [];
    if (fix!.some((one) => had.some((other) => overlaps(one, other)))) continue;
    edits.set(file, [...had, ...fix!]);
  }
  return edits.size ? state.files.map((file) => (edits.has(file.file) ? edit(file, edits.get(file.file)!) : file)) : undefined;
}

/** What an error is, wherever in its file it has moved to. */
const sort = ({ file, code, message }: Diagnostic) => `${file} ${code} ${message.replace(/(:|\bline )\d+/g, '$1')}`;

/** Fewer errors, and none that was not there. */
function better(after: Diagnostic[], before: Diagnostic[]): boolean {
  if (after.length >= before.length) return false;
  const had = new Map<string, number>();
  for (const one of before) had.set(sort(one), (had.get(sort(one)) ?? 0) + 1);
  return after.every((one) => {
    const left = had.get(sort(one)) ?? 0;
    had.set(sort(one), left - 1);
    return left > 0;
  });
}

const safe = (diagnostics: Diagnostic[]) => diagnostics.filter((one) => one.fix && one.safe);

export function fix(sources: Source[], check: (sources: Source[]) => Diagnostic[]): Fixed {
  const checked = (files: File[]): State => ({ files, diagnostics: check(files.map(written)) });
  const start = checked(sources.map(read));

  // All of them together first: one can uncover what another mends.
  let state = start;
  for (let round = 0; round < ROUNDS; round++) {
    const files = apply(state, safe(state.diagnostics));
    if (!files) break;
    state = checked(files);
  }
  if (!better(state.diagnostics, start.diagnostics)) {
    // Then one at a time, keeping those that help.
    state = start;
    for (let round = 0, helped = true; helped && round < ROUNDS; round++) {
      helped = false;
      const tried = new Set<string>();
      for (;;) {
        const next = safe(state.diagnostics).find((one) => !tried.has(sort(one) + one.line));
        if (!next) break;
        tried.add(sort(next) + next.line);
        const files = apply(state, [next]);
        if (!files) continue;
        const after = checked(files);
        if (!better(after.diagnostics, state.diagnostics)) continue;
        state = after;
        helped = true;
      }
    }
  }

  const changes: Change[] = [];
  state.files.forEach((file, index) => {
    const was = start.files[index]!.lines;
    file.lines.forEach((line, at) => {
      const old = line.from === undefined ? '' : was[line.from - 1]!.text;
      if (old === line.text && line.from !== undefined) return;
      changes.push({ file: file.file, line: line.from ?? at + 1, old, new: line.text });
    });
  });
  return { sources: state.files.map(written), changes, diagnostics: state.diagnostics };
}
