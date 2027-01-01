'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const { parseOutput, toProblems, problemKey } = require('./lib/diagnostics.js');
const { resolveCli, projectRoot, declaresApp, run } = require('./lib/runner.js');

function activate(context) {
  const output = vscode.window.createOutputChannel('Lakon');
  /** Per project folder (see `projectRoot`): its problems, its quick fixes and the run in flight. */
  const projects = new Map();
  const warned = new Set();

  const isLakon = (uri) => uri.scheme === 'file' && uri.fsPath.endsWith('.lakon');

  function project(cwd, base) {
    if (!projects.has(cwd)) {
      projects.set(cwd, { base, collection: vscode.languages.createDiagnosticCollection('lakon'), fixes: new Map(), running: undefined });
    }
    return projects.get(cwd);
  }

  function drop(cwd) {
    const state = projects.get(cwd);
    if (!state) return;
    state.running?.abort();
    state.collection.dispose();
    projects.delete(cwd);
  }

  /** Where `uri` belongs: the folder settings start from and the folder to check. */
  function locate(uri) {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder || folder.uri.scheme !== 'file') return undefined;
    const config = vscode.workspace.getConfiguration('lakon', folder.uri);
    const base = path.resolve(folder.uri.fsPath, config.get('projectPath', ''));
    const inside = path.relative(base, uri.fsPath);
    const outside = uri.fsPath !== folder.uri.fsPath && (inside.startsWith('..') || path.isAbsolute(inside));
    return { folder, config, base, outside, cwd: outside ? base : projectRoot(uri.fsPath, base) };
  }

  function fail(message, asked) {
    output.appendLine(message);
    if (!asked && warned.has(message)) return;
    warned.add(message);
    vscode.window.showWarningMessage(`Lakon: ${message.split('\n')[0]}`);
  }

  /** Checks the project that holds `uri`. `asked` is true when the user ran the command. */
  async function check(uri, asked = false) {
    const where = locate(uri);
    if (!where) {
      if (asked) fail('Open the project folder to check it.', asked);
      return;
    }
    if (!vscode.workspace.isTrusted) {
      if (asked) fail('This workspace is not trusted, so lakon is not run.', asked);
      return;
    }
    const { folder, config, base, cwd } = where;
    if (!asked && where.outside) return;

    // A project that lost its `app` is part of the folder above it again.
    for (const [root, other] of projects) if (other.base === base && root !== base && !declaresApp(root)) drop(root);

    const state = project(cwd, base);
    state.running?.abort();
    const running = (state.running = new AbortController());
    let result;
    try {
      const cli = resolveCli({ setting: config.get('cliPath', ''), folder: folder.uri.fsPath });
      const finished = await run({
        command: cli.command,
        args: [...cli.args, 'check', '.', '--json'],
        cwd,
        // Zero would mean no limit at all.
        timeout: Math.max(1000, Number(config.get('timeout')) || 15000),
        signal: running.signal,
      });
      result = parseOutput(finished);
    } catch (error) {
      result = { error: error.message };
    }
    // A newer run has taken over.
    if (state.running !== running || running.signal.aborted) return;
    state.running = undefined;
    if (result.error) return fail(result.error, asked);

    state.collection.clear();
    state.fixes.clear();
    for (const [file, problems] of toProblems(result.diagnostics, cwd)) {
      const target = vscode.Uri.file(file);
      // Left over from a check made before this folder became a project of its own.
      for (const other of projects.values()) if (other !== state) other.collection.delete(target);
      const byKey = new Map();
      const diagnostics = problems.map((problem) => {
        const r = problem.range;
        const diagnostic = new vscode.Diagnostic(
          new vscode.Range(r.startLine, r.startCharacter, r.endLine, r.endCharacter),
          problem.message,
          vscode.DiagnosticSeverity.Error,
        );
        diagnostic.source = 'lakon';
        diagnostic.code = problem.code;
        if (problem.edits.length) byKey.set(problemKey(r, problem.code, problem.message), problem.edits);
        return diagnostic;
      });
      state.collection.set(target, diagnostics);
      if (!byKey.size) continue;
      try {
        // The text the positions refer to; a fix is only offered while the document still reads like this.
        const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
        state.fixes.set(target.toString(), { text, byKey });
      } catch (error) {
        output.appendLine(error.message);
      }
    }
  }

  const fixes = {
    provideCodeActions(document, _range, actionContext) {
      const where = locate(document.uri);
      const known = where && projects.get(where.cwd)?.fixes.get(document.uri.toString());
      if (!known || known.text !== document.getText()) return [];
      return actionContext.diagnostics.flatMap((diagnostic) => {
        if (diagnostic.source !== 'lakon') return [];
        const { start, end } = diagnostic.range;
        const range = { startLine: start.line, startCharacter: start.character, endCharacter: end.character };
        const edits = known.byKey.get(problemKey(range, diagnostic.code, diagnostic.message));
        if (!edits) return [];
        const action = new vscode.CodeAction(`Fix: ${diagnostic.message.split('\n')[0]}`, vscode.CodeActionKind.QuickFix);
        action.diagnostics = [diagnostic];
        action.edit = new vscode.WorkspaceEdit();
        for (const edit of edits) {
          const r = edit.range;
          action.edit.replace(document.uri, new vscode.Range(r.startLine, r.startCharacter, r.endLine, r.endCharacter), edit.text);
        }
        return [action];
      });
    },
  };

  const checkOpen = () => {
    const seen = new Set();
    for (const document of vscode.workspace.textDocuments) {
      const where = isLakon(document.uri) && locate(document.uri);
      if (!where || seen.has(where.cwd)) continue;
      seen.add(where.cwd);
      check(document.uri);
    }
  };

  context.subscriptions.push(
    output,
    { dispose: () => [...projects.keys()].forEach(drop) },
    vscode.languages.registerCodeActionsProvider({ language: 'lakon', scheme: 'file' }, fixes, {
      providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
    }),
    vscode.commands.registerCommand('lakon.check', () => {
      const uri = vscode.window.activeTextEditor?.document.uri ?? vscode.workspace.workspaceFolders?.[0]?.uri;
      return uri && check(uri, true);
    }),
    vscode.workspace.onDidSaveTextDocument((document) => isLakon(document.uri) && check(document.uri)),
    vscode.workspace.onDidOpenTextDocument((document) => {
      const where = isLakon(document.uri) && locate(document.uri);
      if (where && !projects.has(where.cwd)) check(document.uri);
    }),
    vscode.workspace.onDidDeleteFiles((event) => event.files.forEach((uri) => isLakon(uri) && check(uri))),
    vscode.workspace.onDidRenameFiles((event) => event.files.forEach(({ newUri }) => isLakon(newUri) && check(newUri))),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('lakon')) return;
      // What was found under the old settings may be about other folders.
      [...projects.keys()].forEach(drop);
      checkOpen();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders((event) => event.removed.forEach((folder) => {
      for (const [root, state] of projects) {
        const inside = path.relative(folder.uri.fsPath, state.base);
        if (!inside.startsWith('..') && !path.isAbsolute(inside)) drop(root);
      }
    })),
    vscode.workspace.onDidGrantWorkspaceTrust(checkOpen),
  );
  checkOpen();
}

function deactivate() {}

module.exports = { activate, deactivate };
