// What Lakon copies into a project, and how a later Lakon renews it without losing what the owner changed.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { RELEASED } from './releases.ts';
import { writeNew } from './site-files.ts';

/** What was written here, by the hash of each file, so that an edited one is told from one that is only old. */
const RECORD = '.lakon-files.json';

interface Record_ {
  version: string;
  files: Record<string, string>;
}

export interface Plan {
  /** Written by Lakon, not edited, and no longer what this one writes. */
  renew: string[];
  add: string[];
  /** Edited by the owner, removed by them, or reached through a link: each is left alone. */
  edited: string[];
  removed: string[];
  linked: string[];
}

const hash = (text: string) => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');

const stat = (path: string) => {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
};

/** Whether `file` of the project can be read and written without going through a link. */
function plain(root: string, file: string): boolean {
  const parts = file.split('/');
  return parts.every((_, index) => {
    const found = stat(join(root, ...parts.slice(0, index + 1)));
    return !found || (index === parts.length - 1 ? found.isFile() : found.isDirectory());
  });
}

export function readRecord(root: string): Record_ | undefined {
  if (!stat(join(root, RECORD))?.isFile()) return undefined;
  try {
    const found = JSON.parse(readFileSync(join(root, RECORD), 'utf8')) as Partial<Record_>;
    return typeof found.version === 'string' && found.files && typeof found.files === 'object' ? (found as Record_) : undefined;
  } catch {
    return undefined;
  }
}

function put(root: string, file: string, text: string): void {
  const target = join(root, file);
  mkdirSync(dirname(target), { recursive: true });
  // Through a new file, so that a half-written one is never left and no link is written through.
  writeNew(`${target}.lakon-tmp`, text);
  renameSync(`${target}.lakon-tmp`, target);
}

/** Records what `shipped` holds as what Lakon wrote; of an edited file, what it would have written. */
export function record(root: string, version: string, shipped: ReadonlyMap<string, string>): void {
  const files = { ...readRecord(root)?.files };
  for (const [file, text] of shipped) files[file] = hash(text);
  put(root, RECORD, `${JSON.stringify({ '//': 'Written by lakon: `lakon upgrade` reads it to tell which files you have changed.', version, files }, null, 2)}\n`);
}

/** Whether `version` is after `other`. */
export function newer(version: string, other: string): boolean {
  const [a, b] = [version, other].map((entry) => entry.split(/[.-]/).map(Number));
  for (let index = 0; index < 3; index++) if ((a![index] ?? 0) !== (b![index] ?? 0)) return (a![index] ?? 0) > (b![index] ?? 0);
  return false;
}

export function plan(root: string, shipped: ReadonlyMap<string, string>): Plan {
  const written = readRecord(root)?.files;
  const result: Plan = { renew: [], add: [], edited: [], removed: [], linked: [] };
  for (const [file, text] of shipped) {
    const recorded = written && Object.hasOwn(written, file) ? written[file] : undefined;
    if (!plain(root, file)) result.linked.push(file);
    else if (!existsSync(join(root, file))) {
      // With a record, what is in it was here once. Without one, so was what an earlier release wrote.
      (recorded !== undefined || (!written && RELEASED[file]) ? result.removed : result.add).push(file);
    } else {
      const have = hash(readFileSync(join(root, file), 'utf8'));
      if (have === hash(text)) continue;
      (have === recorded || RELEASED[file]?.includes(have) ? result.renew : result.edited).push(file);
    }
  }
  return result;
}

/** Renews and adds, and records it. Edited, removed and linked files stay as they are. */
export function apply(root: string, version: string, shipped: ReadonlyMap<string, string>, { renew, add, linked }: Plan): void {
  for (const file of [...renew, ...add]) put(root, file, shipped.get(file)!);
  record(root, version, new Map([...shipped].filter(([file]) => !linked.includes(file))));
}
