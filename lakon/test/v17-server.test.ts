// What a built server does for app screens: the project's files, and made-up rows for development.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { lakon } from './server-support.ts';

const PROGRAM = `type Spot
  id: Id
  name: Text max 20
  level: easy | hard
  seen: Date?
  at: DateTime?

type Note
  id: Id
  spot: Id
  body: Text

table spots: Spot
table notes: Note

api GET /spots
  allow anyone
  return spots

api GET /notes
  allow anyone
  return notes
`;

function built(scratch: string): string {
  writeFileSync(join(scratch, 'app.lakon'), PROGRAM);
  const done = spawnSync(process.execPath, [join(lakon, 'src/cli.ts'), 'build', scratch, '--out', join(scratch, 'out')], { encoding: 'utf8' });
  assert.equal(done.status, 0, done.stdout + done.stderr);
  return join(scratch, 'out/server');
}

async function up(main: string, env: NodeJS.ProcessEnv, args: string[]) {
  const server = spawn(process.execPath, [main, ...args], { env });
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
  const stop = async () => {
    const gone = new Promise((done) => server.once('exit', done));
    server.kill();
    await gone;
  };
  return { url, stop };
}

test('a server gives out the files beside it, and nothing else under /files/', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'lakon-files-'));
  try {
    const server = built(scratch);
    mkdirSync(join(server, 'files/deep'), { recursive: true });
    writeFileSync(join(server, 'files/gull cove.png'), 'png bytes');
    writeFileSync(join(server, 'files/deep/mark.svg'), '<svg/>');
    writeFileSync(join(server, 'files/.env'), 'no');
    const env = { ...process.env, PORT: '0', DB: join(scratch, 'app.db'), LAKON_SECRET: '' };
    const { url, stop } = await up(join(server, 'main.ts'), env, ['--dev']);
    try {
      const png = await fetch(`${url}/files/gull%20cove.png`);
      assert.deepEqual([png.status, png.headers.get('content-type'), await png.text()], [200, 'image/png', 'png bytes']);
      const svg = await fetch(`${url}/files/deep/mark.svg`);
      assert.match(svg.headers.get('content-security-policy') ?? '', /sandbox/);
      for (const path of ['/files/none.png', '/files/.env', '/files/%2e%2e/main.ts', '/files/..%2Fmain.ts']) assert.equal((await fetch(url + path)).status, 404, path);
    } finally {
      await stop();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('`--seed` writes rows checked against the types, all or nothing, and not into a database that has served', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'lakon-seed-'));
  try {
    const main = join(built(scratch), 'main.ts');
    const env = { ...process.env, PORT: '0', DB: join(scratch, 'app.db'), LAKON_SECRET: '', NODE_ENV: '' };
    const file = join(scratch, 'seed.json');
    const seed = (rows: unknown, ...more: string[]) => {
      writeFileSync(file, JSON.stringify(rows));
      return spawnSync(process.execPath, [main, '--seed', file, ...more], { env, encoding: 'utf8', timeout: 20_000 });
    };

    const wrong = seed({ spots: [{ name: 'Gull Cove', level: 'easy' }, { name: 'x'.repeat(21), level: 'soft', depth: 3 }], tides: [] });
    assert.equal(wrong.status, 1);
    for (const said of [/Nothing was written/, /spots\[1\] name/, /spots\[1\] level: Choose one of/, /spots\[1\] depth: Unknown field/, /tides: there is no such table/]) {
      assert.match(wrong.stderr, said);
    }

    const rows = {
      spots: [{ id: 'gull', name: 'Gull Cove', level: 'easy', seen: 'today-3d', at: 'today+2d 07:30' }],
      notes: [{ spot: 'gull', body: 'Parking is free' }],
    };
    const done = seed(rows);
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /Seeded 1 in spots, 1 in notes/);
    // Again: the row with an id is replaced, the other is added.
    assert.equal(seed({ spots: [{ id: 'gull', name: 'Gull Cove', level: 'hard' }] }).status, 0);

    const { url, stop } = await up(main, env, ['--dev']);
    try {
      const spots = (await (await fetch(`${url}/_api/spots`)).json()) as { id: string; level: string }[];
      assert.deepEqual(spots.map((spot) => [spot.id, spot.level]), [['gull', 'hard']]);
    } finally {
      await stop();
    }
    assert.equal(seed(rows).status, 0, 'served to this machine only, it is still one to try things in');

    const live = await up(main, { ...env, LAKON_SECRET: 's'.repeat(40) }, []);
    await live.stop();
    const refused = seed(rows);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /has served people.*--anyway/);
    assert.equal(seed(rows, '--anyway').status, 0);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('relative dates are days of this machine’s calendar', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'lakon-dates-'));
  try {
    const main = join(built(scratch), 'main.ts');
    const env = { ...process.env, PORT: '0', DB: join(scratch, 'app.db'), LAKON_SECRET: '', NODE_ENV: '' };
    const file = join(scratch, 'seed.json');
    writeFileSync(file, JSON.stringify({ spots: [{ name: 'A', level: 'easy', seen: 'today-1d', at: 'today 07:30' }, { name: 'B', level: 'easy', at: 'today-2d 10:00Z' }, { name: 'C', level: 'easy', at: 'now' }, { name: 'D', level: 'easy', at: 'now' }] }));
    const start = Date.now();
    assert.equal(spawnSync(process.execPath, [main, '--seed', file], { env, encoding: 'utf8' }).status, 0);
    const { url, stop } = await up(main, env, ['--dev']);
    try {
      const [spot, utc, instant, same] = (await (await fetch(`${url}/_api/spots`)).json()) as { seen: string; at: string }[];
      assert.equal(same!.at, instant!.at);
      assert.ok(Date.parse(instant!.at) >= start && Date.parse(instant!.at) <= Date.now());
      const before = new Date(instant!.at);
      before.setDate(before.getDate() - 1);
      assert.equal(spot!.seen, [before.getFullYear(), String(before.getMonth() + 1).padStart(2, '0'), String(before.getDate()).padStart(2, '0')].join('-'));
      assert.equal(new Date(spot!.at).getHours(), 7);
      assert.equal(new Date(spot!.at).getMinutes(), 30);
      const expected = new Date(instant!.at);
      expected.setUTCDate(expected.getUTCDate() - 2);
      expected.setUTCHours(10, 0, 0, 0);
      assert.equal(utc!.at, expected.toISOString());
    } finally {
      await stop();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
