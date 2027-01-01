// The secret `serve` keeps beside the database when LAKON_SECRET is not set: it signs sign-in tokens and
// makes visitor values. Never served: nothing here hands out a file by the database's side.
import { randomBytes } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, writeSync } from 'node:fs';

export type KeptSecret = {
  /** Stops the start if a file is there and cannot be trusted. Makes nothing. */
  check(): void;
  /** Reads the secret, or makes it the first time. */
  get(): string;
};

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function keptSecret(db: string, log: (line: string) => void): KeptSecret {
  // A database in memory keeps its secret there too.
  const file = db === ':memory:' || db === '' ? '' : `${db}.secret`;
  let secret = '';

  const refuse = (what: string, fix: string): Error =>
    new Error(`${file} ${what}. ${fix}, or delete it so that a new one is made (which signs everybody out), or set LAKON_SECRET.`);

  /** `undefined` when there is none. */
  function read(): string | undefined {
    for (let tries = 0; ; tries++) {
      let found;
      try {
        found = lstatSync(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
      if (!found.isFile()) throw refuse('is a link or a folder, not a file', 'Put a plain file there');
      // Windows has no such bits to look at.
      if (process.platform !== 'win32' && found.mode & 0o077) throw refuse('can be read by others', `Run: chmod 600 "${file}"`);
      const value = readFileSync(file, 'utf8').trim();
      if (value.length >= 32) return value;
      // Another process may have made it this instant and not yet written it.
      if (tries === 20) throw refuse('is empty or too short', 'Write at least 32 random characters in it');
      pause(25);
    }
  }

  function make(): string {
    const value = randomBytes(32).toString('hex');
    let handle: number;
    try {
      handle = openSync(file, 'wx', 0o600);
    } catch (error) {
      // Another process made it first: its secret is the one.
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return read()!;
      throw error;
    }
    try {
      writeSync(handle, value);
    } finally {
      closeSync(handle);
    }
    log(`Made a secret for sign-ins and visitors in ${file}. Keep it private. LAKON_SECRET, when set, is used instead.`);
    return value;
  }

  return {
    check() {
      if (file) secret ||= read() ?? '';
    },
    get: () => (secret ||= file ? (read() ?? make()) : randomBytes(32).toString('hex')),
  };
}
