'use strict';
// Turns `lakon check --json` output into problems. Knows nothing of VS Code, so it can be tested with Node.
const path = require('node:path');

/** The diagnostics of a finished run, or `error` saying why there are none to show. */
function parseOutput({ code, stdout, stderr }) {
  let list;
  try {
    list = JSON.parse(stdout);
  } catch {
    // Exit 1 is both "problems found" and a usage error or crash; only the former prints JSON.
    return { error: (stderr || stdout || `lakon exited with code ${code} and no output.`).trim() };
  }
  if (!Array.isArray(list) || !list.every(isDiagnostic)) return { error: 'lakon printed JSON that is not a list of diagnostics.' };
  return { diagnostics: list };
}

const count = (value) => Number.isInteger(value) && value >= 0;
const isDiagnostic = (d) =>
  !!d && typeof d.file === 'string' && typeof d.message === 'string' && count(d.line) && count(d.column) && count(d.length);

/** A 1-based line, column and length as a 0-based range on one line. */
function range(at) {
  const line = Math.max(0, at.line - 1);
  const start = Math.max(0, at.column - 1);
  return { startLine: line, startCharacter: start, endLine: line, endCharacter: start + at.length };
}

/** Problems by absolute file path. `cwd` must be the folder the check ran in. */
function toProblems(diagnostics, cwd) {
  const files = new Map();
  for (const d of diagnostics) {
    const file = path.resolve(cwd, d.file);
    if (!files.has(file)) files.set(file, []);
    const expected = Array.isArray(d.expected) && d.expected.length ? `\nExpected one of: ${d.expected.join(', ')}` : '';
    const fix = Array.isArray(d.fix) ? d.fix : [];
    files.get(file).push({
      range: range(d),
      message: d.message + expected,
      code: String(d.code ?? ''),
      edits: fix.map((edit) => ({ range: range(edit), text: String(edit.replacement) })),
    });
  }
  return files;
}

/** Identifies a problem by what the editor hands back when asking for quick fixes. */
const problemKey = (r, code, message) => `${r.startLine}:${r.startCharacter}:${r.endCharacter}:${code}:${message}`;

module.exports = { parseOutput, toProblems, problemKey };
