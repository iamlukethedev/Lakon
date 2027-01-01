// The built server, started as a person would start it.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { lakon } from './server-support.ts';

// Without sign-in, so that dev mode needs no code from an email.
const PROGRAM = 'type Order\n  id: Id\n  total: Money\n\ntable orders: Order\n\napi GET /orders\n  allow anyone\n  return orders\n';

test('`build` writes <out>/server, which needs a secret and starts with `--dev`', async () => {
  // `tmpdir` is reached through a symlink on macOS, which must not stop the server from starting.
  const scratch = mkdtempSync(join(tmpdir(), 'lakon-start-'));
  try {
    writeFileSync(join(scratch, 'app.lakon'), PROGRAM);
    const out = join(scratch, 'out');
    const built = spawnSync(process.execPath, [join(lakon, 'src/cli.ts'), 'build', scratch, '--out', out], { encoding: 'utf8' });
    assert.equal(built.status, 0, built.stdout + built.stderr);
    const main = join(out, 'server/main.ts');
    const env = { ...process.env, PORT: '0', DB: join(scratch, 'app.db'), LAKON_SECRET: '' };

    const refused = spawnSync(process.execPath, [main], { env, encoding: 'utf8', timeout: 10_000 });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /LAKON_SECRET/);

    const server = spawn(process.execPath, [main, '--dev'], { env });
    try {
      const url = await new Promise<string>((resolve, reject) => {
        let output = '';
        const read = (chunk: Buffer) => {
          output += String(chunk);
          const found = /Listening on (http:\/\/\S+)/.exec(output)?.[1];
          if (found) resolve(found);
        };
        server.stdout.on('data', read);
        server.stderr.on('data', read);
        server.on('exit', () => reject(new Error(`the server stopped: ${output}`)));
      });
      const reply = await fetch(`${url}/_api/orders`);
      assert.deepEqual([reply.status, await reply.json()], [200, []]);
    } finally {
      server.kill();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
