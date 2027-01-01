'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { parseOutput, toProblems, problemKey } = require('../lib/diagnostics.js');
const { resolveCli, projectRoot, run } = require('../lib/runner.js');

const fake = [
  { code: 'foreign-syntax', file: 'a/b.lakon', line: 3, column: 5, length: 2, message: 'Write `and`, not `&&`.', fix: [{ line: 3, column: 5, length: 2, replacement: 'and' }] },
  { code: 'unknown-view', file: 'c.lakon', line: 1, column: 1, length: 4, message: 'No.', expected: ['text', 'badge'] },
];

test('maps fake CLI output to 0-based ranges by absolute file', () => {
  const { diagnostics } = parseOutput({ code: 1, stdout: JSON.stringify(fake), stderr: '' });
  const files = toProblems(diagnostics, '/w');
  assert.deepEqual([...files.keys()], [path.resolve('/w', 'a/b.lakon'), path.resolve('/w', 'c.lakon')]);
  const [first, second] = [...files.values()].map((list) => list[0]);
  assert.deepEqual(first.range, { startLine: 2, startCharacter: 4, endLine: 2, endCharacter: 6 });
  assert.deepEqual(first.edits, [{ range: first.range, text: 'and' }]);
  assert.equal(second.message, 'No.\nExpected one of: text, badge');
  assert.deepEqual(second.edits, []);
  assert.notEqual(problemKey(first.range, first.code, first.message), problemKey(second.range, second.code, second.message));
});

test('an empty list is a clean run; anything that is not diagnostics is an error', () => {
  assert.deepEqual(parseOutput({ code: 0, stdout: '[]\n', stderr: '' }), { diagnostics: [] });
  assert.equal(parseOutput({ code: 1, stdout: '', stderr: 'No .lakon files in .\n' }).error, 'No .lakon files in .');
  assert.match(parseOutput({ code: 1, stdout: '{"a":1}', stderr: '' }).error, /not a list/);
  assert.match(parseOutput({ code: 1, stdout: '[{"file":1}]', stderr: '' }).error, /not a list/);
  assert.match(parseOutput({ code: 3, stdout: '', stderr: '' }).error, /exited with code 3/);
});

test('finds the CLI: setting, then the workspace, then PATH', () => {
  const folder = path.resolve('/w');
  const local = path.join(folder, 'node_modules', '.bin', 'lakon');
  assert.deepEqual(resolveCli({ setting: '', folder, platform: 'linux', exists: () => true }), { command: local, args: [] });
  assert.deepEqual(resolveCli({ setting: '', folder, platform: 'linux', exists: () => false }), { command: 'lakon', args: [] });
  assert.deepEqual(resolveCli({ setting: '', folder, platform: 'win32', exists: () => true }), { command: 'lakon', args: [] });
  assert.deepEqual(resolveCli({ setting: 'tools/lakon', folder }), { command: path.join(folder, 'tools/lakon'), args: [] });
  assert.deepEqual(resolveCli({ setting: 'x/cli.ts', folder }), { command: 'node', args: [path.join(folder, 'x/cli.ts')] });
});

test('a folder with its own app is checked by itself, as the CLI does', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'lakon-vscode-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.mkdirSync(path.join(base, 'one/screens'), { recursive: true });
  fs.mkdirSync(path.join(base, 'plain'));
  fs.writeFileSync(path.join(base, 'one/app.lakon'), 'app "One"\n  home A\n');
  assert.equal(projectRoot(path.join(base, 'one/screens/a.lakon'), base), path.join(base, 'one'));
  assert.equal(projectRoot(path.join(base, 'one/app.lakon'), base), path.join(base, 'one'));
  assert.equal(projectRoot(path.join(base, 'plain/b.lakon'), base), base);
  assert.equal(projectRoot(base, base), base);
});

test('running: exit codes, missing command, timeout and no shell', async () => {
  const node = (script, extra = {}) => run({ command: process.execPath, args: ['-e', script], cwd: os.tmpdir(), timeout: 5000, ...extra });
  assert.deepEqual(await node('console.log("[]"); process.exitCode = 1'), { code: 1, stdout: '[]\n', stderr: '' });
  await assert.rejects(run({ command: 'lakon-does-not-exist', args: [], cwd: os.tmpdir(), timeout: 5000 }), /not found/);
  await assert.rejects(node('setInterval(() => {}, 1000)', { timeout: 300 }), /stopped after 300 ms/);
  const echoed = await run({ command: process.execPath, args: ['-p', 'process.argv[1]', '$HOME; echo x'], cwd: os.tmpdir(), timeout: 5000 });
  assert.equal(echoed.stdout, '$HOME; echo x\n');
});

const cli = path.join(__dirname, '../../../lakon/src/cli.ts');

async function check(folder) {
  const found = resolveCli({ setting: cli, folder });
  return parseOutput(await run({ ...found, args: [...found.args, 'check', '.', '--json'], cwd: folder, timeout: 20000 }));
}

/** Applies edits the way an editor does: all positions refer to the original text. */
function apply(text, edits) {
  const lines = text.split('\n');
  for (const { range, text: replacement } of [...edits].sort((a, b) => b.range.startLine - a.range.startLine || b.range.startCharacter - a.range.startCharacter)) {
    const line = lines[range.startLine];
    lines[range.startLine] = line.slice(0, range.startCharacter) + replacement + line.slice(range.endCharacter);
  }
  return lines.join('\n');
}

test('real CLI: problems land on the right text and their fixes make the file clean', { skip: !fs.existsSync(cli) }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lakon-vscode-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'sub', 'a.lakon');
  fs.mkdirSync(path.dirname(file));
  const broken = 'screen A\n  state on: Bool = false\n  state off: Bool = false\n  toggle on "On"\n  text "x" when on && off\n';
  fs.writeFileSync(file, broken);

  const first = await check(folder);
  assert.ok(first.diagnostics, first.error);
  const files = toProblems(first.diagnostics, folder);
  assert.deepEqual([...files.keys()].map((f) => fs.realpathSync(f)), [fs.realpathSync(file)]);
  const [problem] = [...files.values()][0];
  const { startLine, startCharacter, endCharacter } = problem.range;
  assert.equal(broken.split('\n')[startLine].slice(startCharacter, endCharacter), '&&');
  fs.writeFileSync(file, apply(broken, problem.edits));
  assert.deepEqual(await check(folder), { diagnostics: [] });
});

test('real CLI: fixes made of several edits apply together', { skip: !fs.existsSync(cli) }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lakon-vscode-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'a.lakon');
  const cases = {
    'every line indented by 4': 'screen A\n    row\n        text "a"\n    text "b"\n',
    'two edits on one line': 'screen A\n  state b: Text = ""\n  text {b}\n',
  };
  for (const [name, broken] of Object.entries(cases)) {
    fs.writeFileSync(file, broken);
    const { diagnostics } = await check(folder);
    const [problem] = [...toProblems(diagnostics, folder).values()][0];
    assert.ok(problem.edits.length > 1, name);
    fs.writeFileSync(file, apply(broken, problem.edits));
    assert.deepEqual(await check(folder), { diagnostics: [] }, name);
  }
});

test('real CLI: found in node_modules/.bin with no setting', { skip: !fs.existsSync(cli) || process.platform === 'win32' }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lakon-vscode-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const bin = path.join(folder, 'node_modules', '.bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'lakon'), `#!/bin/sh\nexec node '${cli}' "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(folder, 'a.lakon'), 'screen A\n  text "a"\n');
  const found = resolveCli({ setting: '', folder });
  assert.equal(found.command, path.join(bin, 'lakon'));
  const finished = await run({ ...found, args: ['check', '.', '--json'], cwd: folder, timeout: 20000 });
  assert.deepEqual(parseOutput(finished), { diagnostics: [] });
});

/** A snippet's body with each placeholder replaced by its default. */
const expand = (body) => body.join('\n').replace(/\$\{\d+\|([^,|]+)[^}]*\|\}/g, '$1').replace(/\$\{\d+:([^}]*)\}/g, '$1').replace(/\$\d+/g, '');

test('real CLI: the snippets, filled with their defaults, check clean', { skip: !fs.existsSync(cli) }, async (t) => {
  const snippets = require('../snippets/lakon.json');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lakon-vscode-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const inScreen = `screen FormHost\n${expand(snippets.Form.body).replace(/^(?=.)/gm, '  ')}`;
  const source = [
    expand(snippets.Table.body),
    expand(snippets.Screen.body),
    inScreen,
    expand(snippets.API.body),
    'api POST /items\n  allow signedIn\n  input name: Text\n  add item: Item = {name: name, email: "a@b.co"}',
    expand(snippets.Flow.body),
    'type Person\n  id: Id\n  email: Email\n  role: staff | admin\n\ntable people: Person\nscreen Home\n  text "h"\nscreen Account\n  text "a"',
    expand(snippets.App.body),
  ].join('\n');
  // The flow snippet sends to a field the table snippet does not declare.
  fs.writeFileSync(path.join(folder, 'a.lakon'), source.replace('  name: Text\n', '  name: Text\n  email: Email\n'));
  const result = await check(folder);
  assert.ok(result.diagnostics, result.error);
  assert.deepEqual(result.diagnostics, []);
});
