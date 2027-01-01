'use strict';
// Finds and runs the lakon command. Never through a shell.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

/** The command and leading arguments to run for this workspace folder. */
function resolveCli({ setting, folder, platform = process.platform, exists = fs.existsSync }) {
  let command = (setting || '').trim();
  if (!command) {
    const local = path.join(folder, 'node_modules', '.bin', 'lakon');
    // On Windows the shim is a .cmd file, which cannot be started without a shell.
    command = platform !== 'win32' && exists(local) ? local : 'lakon';
  } else if (/[\\/]/.test(command)) command = path.resolve(folder, command);
  if (/\.(c|m)?[jt]s$/i.test(command)) return { command: 'node', args: [command] };
  return { command, args: [] };
}

const declaresApp = (folder) => {
  try {
    return fs
      .readdirSync(folder, { withFileTypes: true })
      .some((entry) => entry.isFile() && entry.name.endsWith('.lakon') && /^app\b/m.test(fs.readFileSync(path.join(folder, entry.name), 'utf8')));
  } catch {
    return false;
  }
};

/**
 * The folder to check for a path under `base`. As in the CLI, a folder with its own `app` is a
 * project by itself and is left out of the check of the folders above it.
 */
function projectRoot(file, base) {
  for (let folder = path.dirname(file); ; folder = path.dirname(folder)) {
    const inside = path.relative(base, folder);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return base;
    if (declaresApp(folder)) return folder;
  }
}

/** Resolves with the exit code and output; rejects if the command could not run to the end. */
function run({ command, args, cwd, timeout, signal }) {
  return new Promise((resolve, reject) => {
    const options = { cwd, timeout, signal, shell: false, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024, windowsHide: true };
    execFile(command, args, options, (error, stdout, stderr) => {
      if (!error) return resolve({ code: 0, stdout, stderr });
      if (error.name === 'AbortError') return reject(error);
      if (error.code === 'ENOENT') {
        return reject(new Error(`Could not run \`${command}\`: not found. Set lakon.cliPath to the lakon command.`));
      }
      if (error.killed || error.signal) return reject(new Error(`\`${command}\` was stopped after ${timeout} ms or produced too much output.`));
      if (typeof error.code !== 'number') return reject(new Error(`Could not run \`${command}\`: ${error.message}`));
      resolve({ code: error.code, stdout, stderr });
    });
  });
}

module.exports = { resolveCli, projectRoot, declaresApp, run };
