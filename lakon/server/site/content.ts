// `content name: Type from "folder/*.md"`: a list of the files. Fields are at the top of each, between `---`
// lines; `slug` is the file's name and `body` the rest.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseInputs, type Schema, type Shape, type Values } from '../schema.ts';
import { FrontError, readFront, type Front, type Value } from './front.ts';

export type Item<S extends Shape> = Values<S> & { slug: string; body: string };
export type Content<T = { slug: string; body: string }> = {
  /** Every item, in the order of the file names. */
  all(): readonly T[];
  /** Reads again if a file was added, removed or changed; says whether it did. */
  refresh(): boolean;
};

type Options = {
  /** Folders within folders too: the slug is then the path, such as `guides/fire`. */
  deep?: boolean;
};

const NUMBER = /^-?(\d+(\.\d+)?|\.\d+)$/;

/** Text as the type wants it: a file has no numbers or yes-or-no of its own. Lists by the type, too. */
function typed(schema: Schema<unknown>, value: Value, at: string, lines: Map<string, number>): unknown {
  const { kind, rules } = schema;
  const fail = (problem: string): never => {
    throw new FrontError(lines.get(at)!, `${at}: ${problem}`);
  };
  if (value === null) return null;
  if (Array.isArray(value)) {
    if (kind !== 'list') return fail('this field is not a list');
    return value.map((one, i) => typed(rules.item!, one, lines.has(`${at}.${i}`) ? `${at}.${i}` : at, lines));
  }
  if (kind === 'list') return fail('write a list, as [a, b] or as "- item" lines');
  if (typeof value === 'object') {
    if (kind !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, Object.hasOwn(rules.shape!, key) ? typed(rules.shape![key]!, one, `${at}.${key}`, lines) : one]));
  }
  if (kind === 'number' || kind === 'money') return NUMBER.test(value) ? Number(value) : value;
  if (kind === 'bool') return value === 'true' ? true : value === 'false' ? false : value;
  return value;
}

function parse<S extends Shape>(shape: S, text: string, slug: string, at: string): Item<S> {
  const fail = (problem: string, line?: number): never => {
    throw new Error(`${at}${line ? ` line ${line}` : ''}: ${problem}`);
  };
  if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(slug)) fail('the names of the file and its folders are part of an address: use letters, digits, - and _');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  let end = -1;
  let front: Front = { fields: new Map(), lines: new Map() };
  if (lines[0]?.trimEnd() === '---') {
    end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === '---');
    if (end < 0) fail('the fields at the top have no closing ---');
  }
  const source: [string, unknown][] = [];
  try {
    if (end > 0) front = readFront(lines.slice(1, end), 2);
    for (const [key, value] of front.fields) {
      if (!Object.hasOwn(shape, key)) throw new FrontError(front.lines.get(key)!, `${key}: not a field of the type`);
      source.push([key, typed(shape[key]!, value, key, front.lines)]);
    }
  } catch (error) {
    if (error instanceof FrontError) fail(error.message, error.line);
    throw error;
  }
  const { values, problems } = parseInputs(shape, Object.fromEntries(source), new Date().toISOString(), false);
  const [first] = problems;
  if (first) {
    // The line of the field, or of the item it is missing from.
    let path = first[0];
    while (path && !front.lines.has(path)) path = path.slice(0, Math.max(0, path.lastIndexOf('.')));
    fail(`${first[0]}: ${first[1]}`, front.lines.get(path));
  }
  const body = lines.slice(end + 1).join('\n').trim();
  return { slug, body, ...values } as Item<S>;
}

/** Whole minutes to read a text, at 200 words a minute, and at least 1. */
export function readingTime(body: string): number {
  // Words first, then those that count: one pattern for both is slow on a long run that is no word.
  const words = body.match(/\S+/g)?.filter((word) => /[\p{L}\p{N}]/u.test(word)).length ?? 0;
  return Math.max(1, Math.ceil(words / 200));
}

/** `folder` holds the `*.md` files. Read once, on first use; `shape` holds the fields but `slug` and `body`. */
export function content<S extends Shape>(folder: string, shape: S, options: Options = {}): Content<Item<S>> {
  const name = basename(folder);
  /** Paths below the folder, without what links point at. */
  const walk = (under: string): string[] =>
    readdirSync(join(folder, under), { withFileTypes: true }).flatMap((entry) => {
      if (entry.isDirectory()) return options.deep && !entry.name.startsWith('.') ? walk(`${under}${entry.name}/`) : [];
      return entry.isFile() && entry.name.endsWith('.md') ? [under + entry.name] : [];
    });
  const list = () => {
    try {
      return walk('').sort();
    } catch {
      throw new Error(`${name}: no such folder of content`);
    }
  };
  const stampOf = (files: string[]) => files.map((file) => `${file} ${statSync(join(folder, file)).mtimeMs} ${statSync(join(folder, file)).size}`).join('\n');
  let loaded: { stamp: string; items: Item<S>[] } | undefined;
  const load = () => {
    const files = list();
    const stamp = stampOf(files);
    const items = files.map((file) => parse(shape, readFileSync(join(folder, file), 'utf8'), file.slice(0, -3), `${name}/${file}`));
    return (loaded = { stamp, items });
  };
  return {
    all: () => (loaded ?? load()).items,
    refresh: () => {
      if (!loaded) return load(), true;
      if (stampOf(list()) === loaded.stamp) return false;
      load();
      return true;
    },
  };
}
