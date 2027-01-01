import { check } from './checker.ts';
import { Diagnostics, type Diagnostic } from './diagnostics.ts';
import { emitApp, emitIndex, emitLabels, emitParams, emitTypes, ScreenEmitter, screenModule } from './emit.ts';
import { hyphenatedChoices, readLines } from './lexer.ts';
import { parse } from './parser.ts';
import { emitServer } from './emit-server.ts';
import { late404 } from './walk-server.ts';
import { emitSite, type Note } from './emit-site.ts';
import { photoFiles } from './support-files.ts';
import type { Program } from './ast.ts';

export interface Source {
  file: string;
  text: string;
}

export interface Result {
  diagnostics: Diagnostic[];
  /** File name to contents; empty when there are errors. */
  files: Map<string, string>;
  /** The generated modules of the server; empty without a `table`, `api` or `flow`. */
  server: Map<string, string>;
  /** What `as money` shows, when `app` says. */
  currency?: string | undefined;
  /** The folders the server needs beside its code: each beside the source file named, copied to `to` in it. */
  folders: { file: string; from: string; to: string }[];
  /** There is a `site`, and there are screens, which make the app. */
  site: boolean;
  app: boolean;
  /** Whether people sign in, and whether sign-in uses email. */
  users: boolean;
  emailSignIn: boolean;
  /** The `site` block says its own address. */
  url: boolean;
  /** What is left out without being an error, for whoever builds. */
  notes: Note[];
}

/** A line that says who may see or do something. */
const ACCESS = /^\s*(allow|users)\b|\bpublic\b|\buser\.role\b/;

/**
 * Compiles one project: types and screens are shared across all its sources. `components` names the
 * TypeScript components beside the output, which a `view` may not share a name with.
 */
export function compile(sources: Source[], components: readonly string[] = []): Result {
  const diagnostics = new Diagnostics();
  const folders: Result['folders'] = [];
  const notes: Note[] = [];
  const program: Program = { apps: [], types: [], screens: [], views: [], tables: [], apis: [], flows: [], sites: [], contents: [], pages: [] };
  diagnostics.hyphenated = hyphenatedChoices(sources.map(({ text }) => text));
  for (const { file, text } of sources) parse(readLines(file, text, diagnostics), diagnostics, program);
  const lines = new Map(sources.map(({ file, text }) => [file, text.split(/\r?\n/)]));
  const checked = check(program, diagnostics, lines, components);
  const labels = new Map([...diagnostics.labels].map(([word, { text }]) => [word, text]));
  if (labels.size) checked.labels = labels;
  notes.push(...checked.notes);
  for (const api of program.apis) {
    for (const { span } of late404(api.body)) {
      const written = lines.get(span.file)![span.line - 1]!.trim();
      notes.push({ file: span.file, line: span.line, message: `404 is usually decided first: move this line above the 409 \`require\`: \`${written}\`` });
    }
  }

  const files = new Map<string, string>();
  let server = new Map<string, string>();
  if (diagnostics.list.length === 0) {
    files.set('types.ts', emitTypes(checked));
    files.set('params.ts', emitParams(checked));
    for (const screen of program.screens) {
      const source = screen.file.split(/[\\/]/).pop()!;
      files.set(`${screenModule(screen.name.name)}.tsx`, new ScreenEmitter(screen, checked, source).emit());
    }
    for (const view of program.views) {
      if (!checked.surfaces.get(view.name.name)!.screen) continue;
      const source = view.file.split(/[\\/]/).pop()!;
      const screen = { file: view.file, name: view.name, params: view.params, data: [], states: [], lets: view.lets, views: view.views };
      files.set(`${view.name.name}.tsx`, new ScreenEmitter(screen, checked, source, true).emit());
    }
    if ([...files.values()].some((content) => content.includes("from './_photo';"))) for (const [name, content] of photoFiles()) files.set(name, content);
    files.set('index.ts', emitIndex(program.screens));
    if (checked.labels) files.set('choice-labels.ts', emitLabels(checked.labels, '../pure'));
    if (checked.app && (checked.app.tabs || checked.app.home)) files.set('_app.tsx', emitApp(checked, program.screens));
    // A site alone has no app to write.
    if (checked.site && !program.screens.length) files.clear();
    if (program.tables.length || program.apis.length || program.flows.length || checked.site) {
      const website = checked.site && emitSite(checked, program.views, program.pages, notes);
      server = emitServer(checked, website).set('types.ts', emitTypes(checked, true));
      // A website's chips and menus make their own words, so it is told as well.
      const site = website ? "import { labels as siteLabels } from './runtime/site/index.ts';\n" : '';
      if (checked.labels) server.set('choice-labels.ts', emitLabels(checked.labels, './pure.ts', site) + (website ? 'siteLabels(shown);\n' : ''));
    }
    if (checked.site) {
      for (const [name, { decl, folder }] of checked.contents) folders.push({ file: decl.file, from: folder, to: `content/${name}` });
    }
    // Pictures and the like beside the sources: a site serves them, and so does the server of an app.
    const owner = checked.site?.decl ?? (program.screens.length ? checked.app && program.apps[0] : undefined);
    if (owner) folders.push({ file: owner.span.file, from: 'files', to: 'files' });
  }
  // Who may do what is never decided for the author, not even by a slip in the case of a role.
  for (const diagnostic of diagnostics.list) {
    if (diagnostic.safe && diagnostic.fix!.some(({ line }) => ACCESS.test(lines.get(diagnostic.file)?.[line - 1] ?? ''))) diagnostic.safe = false;
  }
  // A list of what would do never names what was just refused.
  for (const diagnostic of diagnostics.list) {
    if (!diagnostic.expected) continue;
    const refused = lines.get(diagnostic.file)?.[diagnostic.line - 1]?.slice(diagnostic.column - 1, diagnostic.column - 1 + diagnostic.length);
    const rest = diagnostic.expected.filter((entry) => entry !== refused);
    if (rest.length) diagnostic.expected = rest;
    else delete diagnostic.expected;
  }
  return { diagnostics: diagnostics.sorted(), files, server, currency: checked.app?.currency, folders, site: program.sites.length > 0, app: program.screens.length > 0, users: Boolean(checked.app?.users), emailSignIn: !!checked.app?.users && !checked.app.users.username, url: checked.site?.url !== undefined, notes };
}
