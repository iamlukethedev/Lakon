// The secret `serve` makes when LAKON_SECRET is not set.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { route, serve, t, table, type Config } from '../index.ts';
import { keptSecret } from '../secret.ts';
import { site, page, view as v } from '../site/index.ts';
import { tempDir } from './helpers.ts';

const who = route('GET', '/who', { allow: 'anyone' }, (ctx) => ({ v: ctx.visitor }));
const people = table('people', { email: t.email(), role: t.text() });

/** `serve`, with LAKON_SECRET as given, its lines kept, and stopped again. */
async function served(config: Partial<Config> & { db: string }, env: string | undefined, work?: (url: string, lines: string[]) => Promise<void>) {
  const before = { env: process.env.LAKON_SECRET, web: process.env.LAKON_WEB, log: console.log };
  if (env === undefined) delete process.env.LAKON_SECRET;
  else process.env.LAKON_SECRET = env;
  process.env.LAKON_WEB = '';
  let url = '';
  console.log = (line: string) => void (url ||= /http:\/\/[^\s,]+/.exec(line)?.[0] ?? '');
  const lines: string[] = [];
  try {
    const app = await serve({ tables: [], routes: [who], port: 0, log: (line) => lines.push(line), ...config });
    try {
      await work?.(url, lines);
    } finally {
      await app.close();
    }
    return lines;
  } finally {
    console.log = before.log;
    for (const [name, value] of [['LAKON_SECRET', before.env], ['LAKON_WEB', before.web]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const visitor = async (url: string) => ((await (await fetch(`${url}/_api/who`, { headers: { 'user-agent': 'a' } })).json()) as { v: string }).v;
const inTemp = async (work: (db: string, file: string, dir: string) => Promise<void>) => {
  const temp = tempDir();
  try {
    await work(temp.db, `${temp.db}.secret`, temp.dir);
  } finally {
    temp.remove();
  }
};

describe('the secret serve keeps', () => {
  it('is made when a visitor is first read, mode 600, said once without its value, and kept', () =>
    inTemp(async (db, file) => {
      let first = '';
      const lines = await served({ db }, undefined, async (url) => {
        assert.ok(!existsSync(file));
        first = await visitor(url);
        assert.equal(statSync(file).mode & 0o777, 0o600);
      });
      const value = readFileSync(file, 'utf8');
      assert.match(value, /^[0-9a-f]{64}$/);
      const said = lines.filter((line) => line.includes(file));
      assert.equal(said.length, 1);
      assert.match(said[0]!, /LAKON_SECRET/);
      assert.ok(!lines.join('\n').includes(value));
      const again = await served({ db }, undefined, async (url) => assert.equal(await visitor(url), first));
      assert.ok(!again.some((line) => line.includes(file)));
    }));

  it('is made at the start for sign-in, and keeps people signed in across one', () =>
    inTemp(async (db, file) => {
      await served({ db, tables: [people], routes: [], users: { table: people, email: 'email', role: 'role' }, sendEmail: async () => {} }, undefined, async () => assert.ok(existsSync(file)));
    }));

  it('is not made when nothing needs it, or in dev mode, or for a database in memory', () =>
    inTemp(async (db, file) => {
      await served({ db, routes: [] }, undefined);
      await served({ db, auth: { dev: true } }, undefined, async (url) => void (await visitor(url)));
      assert.ok(!existsSync(file));
      await served({ db: ':memory:' }, undefined, async (url) => assert.ok(await visitor(url)));
      assert.ok(!existsSync(':memory:.secret'));
    }));

  it('is not made for a form anyone may send, where nothing reads the visitor', () =>
    inTemp(async (db, file) => {
      const signup = route('POST', '/join', { allow: 'anyone', input: { name: t.text() } }, () => true);
      await served({ db, routes: [signup] }, undefined, async (url) => {
        assert.equal((await fetch(`${url}/_api/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"a"}' })).status, 200);
      });
      assert.ok(!existsSync(file));
    }));

  it('takes posts as it does with a secret, where it looks for no token', () =>
    inTemp(async (db) => {
      const open = route('POST', '/tap', { allow: 'anyone' }, () => true);
      for (const env of [undefined, 's'.repeat(32)]) {
        await served({ db, routes: [open] }, env, async (url) => assert.equal((await fetch(`${url}/_api/tap`, { method: 'POST' })).status, 200, String(env)));
      }
    }));

  it('still wants LAKON_SECRET for apis that only a token opens, with no sign-in', () =>
    inTemp(async (db, file) => {
      await assert.rejects(served({ db, routes: [route('GET', '/admin', { allow: ['admin'] }, () => 1)] }, undefined), /LAKON_SECRET/);
      assert.ok(!existsSync(file));
    }));

  it('gives way to LAKON_SECRET, and never stands in for a short one', () =>
    inTemp(async (db, file) => {
      writeFileSync(file, 'f'.repeat(64), { mode: 0o600 });
      let kept = '';
      await served({ db }, undefined, async (url) => void (kept = await visitor(url)));
      await served({ db }, 's'.repeat(32), async (url) => assert.notEqual(await visitor(url), kept));
      for (const short of ['short', '']) await assert.rejects(served({ db }, short), /LAKON_SECRET must be set to at least 32/);
    }));

  it('stops the start for a file it cannot trust, saying how to fix it', () =>
    inTemp(async (db, file, dir) => {
      for (const bad of ['', 'abc']) {
        writeFileSync(file, bad, { mode: 0o600 });
        await assert.rejects(served({ db }, undefined), /empty or too short.*LAKON_SECRET/);
      }
      writeFileSync(file, 'f'.repeat(64));
      chmodSync(file, 0o640);
      await assert.rejects(served({ db }, undefined), /read by others.*chmod 600/);
      chmodSync(file, 0o604);
      await assert.rejects(served({ db }, undefined), /read by others/);
      const other = join(dir, 'other');
      writeFileSync(join(dir, 'real'), 'f'.repeat(64), { mode: 0o600 });
      symlinkSync(join(dir, 'real'), `${other}.secret`);
      await assert.rejects(served({ db: other }, undefined), /link or a folder/);
      symlinkSync(join(dir, 'gone'), `${other}2.secret`);
      await assert.rejects(served({ db: `${other}2` }, undefined), /link or a folder/);
      assert.ok(!existsSync(join(dir, 'gone')));
    }));

  it('is one secret for processes that start together', () =>
    inTemp(async (db) => {
      const code = `import { keptSecret } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, '..', 'secret.ts')).href)};
        await new Promise((r) => setTimeout(r, ${Date.now() + 1500} - Date.now()));
        process.stdout.write(keptSecret(${JSON.stringify(db)}, () => {}).get());`;
      const run = () => promisify(execFile)(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module-typescript', '-e', code]);
      const all = await Promise.all(Array.from({ length: 6 }, run));
      assert.equal(new Set(all.map((one) => one.stdout)).size, 1);
      assert.equal(all[0]!.stdout, keptSecret(db, () => {}).get());
    }));

  it('cannot be had as a file, even from a folder that is served', () =>
    inTemp(async (_db, _file, dir) => {
      const db = join(dir, 'app.db');
      writeFileSync(join(dir, 'index.html'), 'app');
      writeFileSync(join(dir, 'ok.txt'), 'ok');
      const pages = [page({ path: '/', title: 'x', render: () => v.text('x') })];
      await served({ db, web: dir, site: site({ name: 'S', pages, public: dir }) }, undefined, async (url) => {
        await visitor(url);
        assert.equal(await (await fetch(`${url}/files/ok.txt`)).text(), 'ok');
      });
      // A second start, when the files are there to be read.
      await served({ db, web: dir, site: site({ name: 'S', pages, public: dir }) }, undefined, async (url) => {
        for (const name of ['app.db.secret', 'app.db', 'app.db-wal', 'app%2Edb%2Esecret']) {
          assert.equal((await fetch(`${url}/files/${name}`)).status, 404, name);
          assert.equal(await (await fetch(`${url}/app/${name}`)).text(), 'app', name);
        }
      });
    }));
});
