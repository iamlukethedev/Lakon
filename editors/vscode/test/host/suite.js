'use strict';
// Runs inside a real editor's extension host, on a throwaway workspace. See run.sh.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

async function until(what, fn) {
  for (let i = 0; i < 100; i++) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

exports.run = async () => {
  const report = (text) => fs.appendFileSync(process.env.LAKON_HOST_LOG, `${text}\n`);
  try {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    // Set in the user settings by run.sh: a workspace may not choose the command when untrusted.
    const file = vscode.Uri.file(path.join(root, 'a.lakon'));
    const document = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(document);
    assert.equal(document.languageId, 'lakon');
    report('ok language registered');

    if (process.env.LAKON_UNTRUSTED) {
      assert.equal(vscode.workspace.isTrusted, false);
      await vscode.commands.executeCommand('lakon.check');
      await new Promise((resolve) => setTimeout(resolve, 3000));
      assert.equal(vscode.languages.getDiagnostics(file).filter((d) => d.source === 'lakon').length, 0);
      report('ok untrusted workspace: lakon not run');
      return;
    }

    const problems = () => vscode.languages.getDiagnostics(file).filter((d) => d.source === 'lakon');
    const found = await until('problems on open', () => problems().length && problems());
    assert.equal(document.getText(found[0].range), '&&');
    report(`ok problem on open: ${found[0].message}`);
    assert.equal(editor.options.tabSize, 2);
    report('ok tab size 2');

    const actions = await vscode.commands.executeCommand('vscode.executeCodeActionProvider', file, found[0].range);
    const fix = actions.find((a) => a.title.startsWith('Fix: '));
    assert.ok(fix, 'no quick fix offered');
    assert.ok(await vscode.workspace.applyEdit(fix.edit));
    assert.match(document.getText(), /when on and off/);
    report(`ok quick fix applied: ${fix.title}`);
    const stale = await vscode.commands.executeCommand('vscode.executeCodeActionProvider', file, found[0].range);
    assert.equal(stale.filter((a) => a.title.startsWith('Fix: ')).length, 0);
    report('ok no fix offered on changed text');

    await document.save();
    await until('problems to clear after save', () => problems().length === 0);
    report('ok save re-checked and cleared');

    await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'nonsense\n'));
    await document.save();
    await until('a problem after a bad save', () => problems().length);
    report('ok save re-checked and reported');
  } catch (error) {
    report(`FAIL ${error.stack}`);
    throw error;
  }
};
