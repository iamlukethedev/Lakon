// What a site needs beside its code: the Markdown of its content and its pictures, copied into the server.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Result } from './compile.ts';
import type { Diagnostic } from './diagnostics.ts';

type Folders = Result['folders'];

/** Which files were copied, so that the next build takes away those that are gone, and nothing else. */
const LIST = '.lakon-copied.json';

/** Never published from `files/`: the names the server also refuses to serve. A test keeps it as `server/web.ts` has it. */
export const PRIVATE_FILE = /~$|\.(secret|bak|pem|key|p12|pfx|sql|(db|sqlite3?)(-wal|-shm|-journal)?)$|^id_/i;

const stat = (path: string) => {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
};

/** Whether `path`, with its links followed, is `root` or inside it. */
function within(root: string, path: string): boolean {
  const from = relative(realpathSync(root), realpathSync(path));
  return from !== '..' && !from.startsWith(`..${sep}`) && !isAbsolute(from);
}

/** What is wrong with a link in the source, if anything: it may only lead to a file of the same source. */
function badLink(root: string, path: string, folder: boolean): string | undefined {
  if (!stat(path)?.isSymbolicLink()) return undefined;
  if (!existsSync(path)) return 'is a link to a file that is not there. Remove it, or put the file in its place.';
  if (!within(root, path)) return `is a link that leaves ${relative(process.cwd(), root) || '.'}, so what it names would be published. Put a copy of the file in its place.`;
  if (!folder && statSync(path).isDirectory()) return 'is a link to a folder, which is not followed. Put the folder itself here.';
  return undefined;
}

function walk(folder: string, at = ''): string[] {
  const here = join(folder, at);
  if (!stat(here) || !statSync(here).isDirectory()) return [];
  return readdirSync(here, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith('.'))
    .flatMap((entry) => (entry.isDirectory() ? walk(folder, join(at, entry.name)) : [join(at, entry.name)]));
}

/** The files to copy, by the name they get in the server, and those of `files/` that are left out as private. */
function wantedFrom(folders: Folders): { wanted: Map<string, string>; left: string[] } {
  const wanted = new Map<string, string>();
  const left: string[] = [];
  for (const { file, from, to } of folders) {
    const source = join(dirname(file), from);
    for (const name of walk(source)) {
      if (to.startsWith('content/') && !name.endsWith('.md')) continue;
      if (PRIVATE_FILE.test(basename(name))) left.push(join(source, name));
      else wanted.set(join(to, name), join(source, name));
    }
  }
  return { wanted, left };
}

/** A link among the sources that may not be followed. Asked before anything reads or copies them. */
export function linkProblem(folders: Folders): Diagnostic | undefined {
  for (const { file, from, to } of folders) {
    const root = dirname(file) || '.';
    const source = join(root, from);
    const whole = badLink(root, source, true);
    const found = whole ? { path: source, why: whole } : undefined;
    const inside = () => {
      for (const name of walk(source)) {
        const path = join(source, name);
        const why = (to.startsWith('content/') && !name.endsWith('.md') && !stat(path)?.isSymbolicLink()) ? undefined : badLink(root, path, false);
        if (why) return { path, why };
      }
      return undefined;
    };
    const bad = found ?? inside();
    if (bad) return { code: 'bad-content', file: relative(process.cwd(), bad.path), line: 1, column: 1, length: 1, message: `${relative(process.cwd(), bad.path)} ${bad.why}` };
  }
  return undefined;
}

/** What a last build copied, as far as the list can be trusted: names under `content/` and `files/` only. */
function copied(server: string): string[] {
  let names: unknown;
  try {
    names = JSON.parse(readFileSync(join(server, LIST), 'utf8'));
  } catch {
    return [];
  }
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string' && !isAbsolute(name) && /^(content|files)[\\/]/.test(name) && !name.split(/[\\/]/).includes('..')) : [];
}

/** The nearest folder above `name` that is there is in the server, and not led elsewhere by a link. */
function stays(server: string, name: string): boolean {
  let folder = dirname(join(server, name));
  while (!stat(folder)) folder = dirname(folder);
  return existsSync(folder) && statSync(folder).isDirectory() && within(server, folder);
}

/** A file in the server that a copy would write over, and that no build put there. */
export function inTheWay(folders: Folders, server: string): string | undefined {
  if (!existsSync(server)) return undefined;
  const ours = new Set(copied(server));
  for (const [name, source] of wantedFrom(folders).wanted) {
    const target = join(server, name);
    if (!stays(server, name)) return `${target} is reached through a link that leaves ${server}, so nothing was written.`;
    const found = stat(target);
    if (found && !ours.has(name) && !(found.isFile() && readFileSync(source).equals(readFileSync(target)))) {
      return `${target} exists and was not copied by lakon, so nothing was written. Move it, or give your file in ${dirname(relative(process.cwd(), source))} another name.`;
    }
  }
  return undefined;
}

/** Writes a new file, never through a link that is already there. */
export function writeNew(path: string, bytes: string | Uint8Array): void {
  rmSync(path, { force: true });
  writeFileSync(path, bytes, { flag: 'wx' });
}

/** Copies what changed and removes what a last build copied and this one does not. Returns what was left out as private. */
export function copyFolders(folders: Folders, server: string): string[] {
  for (const { file, from, to } of folders) {
    // A folder of content with nothing in it yet is there all the same.
    if (to.startsWith('content/') && existsSync(join(dirname(file), from))) mkdirSync(join(server, to), { recursive: true });
  }
  const { wanted, left } = wantedFrom(folders);
  const before = copied(server);
  if (!wanted.size && !before.length) return left;
  mkdirSync(server, { recursive: true });
  for (const name of before) if (!wanted.has(name) && stat(join(server, name)) && stays(server, name)) rmSync(join(server, name), { force: true });
  const ours = new Set(before);
  // A file that was there already, the same, is not taken as ours: it is never removed.
  const names = [...wanted.keys()].filter((name) => ours.has(name) || !stat(join(server, name)));
  // Listed before they are written, so that a build that stops half way can still be followed by another.
  writeNew(join(server, LIST), `${JSON.stringify(names, null, 2)}\n`);
  for (const [name, source] of wanted) {
    const target = join(server, name);
    const bytes = readFileSync(source);
    if (stat(target)?.isFile() && bytes.equals(readFileSync(target))) continue;
    mkdirSync(dirname(target), { recursive: true });
    writeNew(target, bytes);
  }
  return left;
}

/** The engine says `guides/fire.md line 3: ...`; this is that file where its author has it, as `check` reports one. */
function located(message: string, folders: Folders): Diagnostic {
  const found = /^([^/:\s]+)(?:\/([^:]+?\.md))?(?: line (\d+))?: /.exec(message);
  const folder = folders.find(({ to }) => to === `content/${found?.[1]}`) ?? folders[0]!;
  const source = join(dirname(folder.file), folder.from);
  const file = found?.[2] ? relative(process.cwd(), join(source, found[2])) : folder.file;
  const text = found ? message.slice(found[0].length) : message;
  return { code: 'bad-content', file, line: Number(found?.[3] ?? 1), column: 1, length: 1, message: found?.[2] ? text : message };
}

/** Reads the content as the server would, so that a wrong front matter is found now and not at start. */
export function contentProblem(server: Map<string, string>, folders: Folders): Diagnostic | undefined {
  const link = linkProblem(folders);
  if (link || !folders.some(({ to }) => to.startsWith('content/'))) return link;
  const at = mkdtempSync(join(tmpdir(), 'lakon-content-'));
  try {
    for (const [name, text] of server) {
      mkdirSync(dirname(join(at, name)), { recursive: true });
      writeFileSync(join(at, name), text);
    }
    copyFolders(folders, at);
    const script = `const site = await import(${JSON.stringify(pathToFileURL(join(at, 'site.ts')).href)});
try {
  for (const value of Object.values(site)) if (typeof value?.refresh === 'function') value.all();
} catch (error) {
  console.log(error.message);
  process.exitCode = 1;
}`;
    const done = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script], {
      encoding: 'utf8',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });
    if (done.status === 0) return undefined;
    return located((done.stdout.trim() || done.stderr.trim()).replaceAll(`${at}/content/`, '').replaceAll(`${at}/`, ''), folders);
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}
