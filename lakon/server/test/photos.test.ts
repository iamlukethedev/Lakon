// Pictures people upload, against a running server: what is taken, who is sent it, and that it goes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';

import { createApp, flow, HttpError, issueToken, route, seed, t, table, type Config } from '../index.ts';
import { cleanJpeg, NotAPicture } from '../jpeg.ts';
import { SECRET, start, tempDir, type Harness } from './helpers.ts';

// Fixtures, made here

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const framed = Buffer.alloc(body.length + 8);
  framed.writeUInt32BE(data.length, 0);
  body.copy(framed, 4);
  framed.writeUInt32BE(crc32(body), body.length + 4);
  return framed;
};

/** Noise, so that the coded picture is long and unlike any other. */
function png(width: number, height: number, seed = 1): Buffer {
  let state = seed;
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width * 3; x++) {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      rows[y * (width * 3 + 1) + 1 + x] = state >>> 16;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const HAS_SIPS = existsSync('/usr/bin/sips');

function sips(source: Buffer, format: 'jpeg' | 'png' | 'gif' | 'heic' = 'jpeg'): Buffer {
  const temp = tempDir();
  try {
    writeFileSync(join(temp.dir, 'in.png'), source);
    execFileSync('/usr/bin/sips', ['-s', 'format', format, join(temp.dir, 'in.png'), '--out', join(temp.dir, 'out')], { stdio: 'pipe' });
    return readFileSync(join(temp.dir, 'out'));
  } finally {
    temp.remove();
  }
}

/** What `sips` says the picture's size is; it fails where the file is no picture. */
function decoded(bytes: Buffer): string {
  const temp = tempDir();
  try {
    writeFileSync(join(temp.dir, 'x.jpg'), bytes);
    return execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', join(temp.dir, 'x.jpg')], { stdio: 'pipe' }).toString().split('\n').slice(1).join(' ').replace(/\s+/g, ' ').trim();
  } finally {
    temp.remove();
  }
}

const segment = (marker: number, data: Buffer | string) => {
  const body = Buffer.from(data as Buffer);
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
};

/** After the first marker, as a camera writes them: where the picture was taken, a comment, a thumbnail. */
const withExtras = (jpeg: Buffer) =>
  Buffer.concat([
    jpeg.subarray(0, 2),
    segment(0xe1, 'Exif\0\0MM\0*\0\0\0\x08GPSLatitude=51.5007;GPSLongitude=-0.1246'),
    segment(0xfe, 'a comment with SECRETCOMMENT'),
    segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>XMPMARK</x:xmpmeta>'),
    segment(0xed, 'Photoshop 3.0\0IPTCMARK'),
    jpeg.subarray(2),
  ]);

const MARKS = ['Exif', 'GPSLat', 'SECRETCOMMENT', 'XMPMARK', 'IPTCMARK', '<script', '<html', 'PK\u0003\u0004'];

const picture = HAS_SIPS ? sips(png(120, 80)) : Buffer.alloc(0);
const other = HAS_SIPS ? sips(png(90, 90, 7)) : Buffer.alloc(0);
const b64 = (bytes: Buffer) => bytes.toString('base64');
const needs = { skip: HAS_SIPS ? false : 'needs sips to make a JPEG' };

// The filter alone

test('what a camera adds, and what is appended, is not kept', needs, () => {
  const dirty = Buffer.concat([withExtras(picture), Buffer.from('<html><script>alert(1)</script></html>PK\u0003\u0004')]);
  const { bytes, width, height } = cleanJpeg(dirty);
  assert.deepEqual([width, height], [120, 80]);
  for (const mark of MARKS) assert.equal(bytes.includes(mark), false, mark);
  assert.equal(bytes.subarray(-2).toString('hex'), 'ffd9');
  assert.deepEqual(cleanJpeg(bytes).bytes, bytes);
  assert.equal(decoded(bytes), decoded(picture));
});

test('SVG, HTML, PNG, GIF, HEIC and nothing at all are refused', needs, () => {
  const others = [
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
    Buffer.from('<!doctype html><script>alert(1)</script>'),
    png(10, 10),
    sips(png(10, 10), 'gif'),
    sips(png(64, 64), 'heic'),
    Buffer.alloc(0),
    Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    // A polyglot: the start of a JPEG, then a page.
    Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from('<html><script>alert(1)</script>'), Buffer.from([0xff, 0xd9])]),
  ];
  for (const bytes of others) assert.throws(() => cleanJpeg(bytes), NotAPicture);
});

test('a frame the server does not keep, or too large, is refused', needs, () => {
  const frame = picture.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(frame > 0);
  const changed = (at: number, value: number) => {
    const copy = Buffer.from(picture);
    copy[frame + at] = value;
    return copy;
  };
  assert.throws(() => cleanJpeg(changed(1, 0xc9)), NotAPicture); // arithmetic coding
  assert.throws(() => cleanJpeg(changed(1, 0xc3)), NotAPicture); // lossless
  assert.throws(() => cleanJpeg(changed(4, 12)), NotAPicture); // 12 bits
  assert.throws(() => cleanJpeg(changed(9, 4)), NotAPicture); // four components
  assert.throws(() => cleanJpeg(changed(5, 0x20)), /2560 pixels/); // 8192 tall
  assert.throws(() => cleanJpeg(sips(png(2600, 4))), /2560 pixels/);
  assert.throws(() => cleanJpeg(Buffer.concat([picture, Buffer.alloc(3_000_000)])), /3 MB/);
  // A great many scans, which would take a reader for ever.
  const scan = picture.indexOf(Buffer.from([0xff, 0xda]));
  const one = picture.subarray(scan, picture.length - 2);
  const many = Buffer.concat([picture.subarray(0, scan), ...Array.from({ length: 101 }, () => one.subarray(0, 40)), Buffer.from([0xff, 0xd9])]);
  assert.throws(() => cleanJpeg(many), NotAPicture);
});

test('cut or changed anywhere, a file is refused or comes out as one the filter leaves alone', needs, () => {
  const source = withExtras(picture);
  for (let length = 0; length < source.length - 1; length += 13) assert.throws(() => cleanJpeg(source.subarray(0, length)), NotAPicture, `cut at ${length}`);
  let state = 99;
  const random = (n: number) => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) % n;
  const accepted: Buffer[] = [];
  for (let i = 0; i < 4000; i++) {
    const copy = Buffer.from(source);
    // Mostly in the head, where the lengths and tables are.
    for (let n = random(4) + 1; n > 0; n--) copy[random(i % 2 ? copy.length : 700)] = i % 3 ? random(256) : 0xff;
    let out;
    try {
      out = cleanJpeg(copy).bytes;
    } catch (error) {
      assert.ok(error instanceof NotAPicture, `${error}`);
      continue;
    }
    assert.deepEqual(cleanJpeg(out).bytes, out);
    assert.ok(out.length <= copy.length + 2);
    accepted.push(out);
  }
  assert.ok(accepted.length > 100, `only ${accepted.length}`);
});

// The server

const tools = table('tools', { name: t.text(), owner: t.id(), photo: t.photo().optional(), cover: t.photo().public().optional() });
/** The same table after the author took `public` off. */
const closed = table('tools', { name: t.text(), owner: t.id(), photo: t.photo().public().optional(), cover: t.photo().optional() });

const config = (tables = [tools]): Partial<Config> => ({
  tables,
  routes: [
    route('GET', '/tools', { allow: 'signedIn' }, (ctx) => ctx.list(tables[0]!)),
    route('GET', '/covers', { allow: 'anyone' }, (ctx) => ctx.list(tables[0]!).map(({ name, cover }) => ({ name, cover }))),
    route('GET', '/leak', { allow: 'anyone' }, (ctx) => ctx.list(tables[0]!)),
    route('POST', '/tools', { allow: 'signedIn', input: { name: t.text(), photo: t.photo().optional(), cover: t.photo().optional() } }, (ctx) =>
      ctx.add(tables[0]!, { name: ctx.inputs.name, owner: ctx.user.id, photo: ctx.inputs.photo, cover: ctx.inputs.cover }),
    ),
    route('POST', '/admin', { allow: ['admin'], input: { photo: t.photo() } }, () => ({})),
    route('POST', '/fails', { allow: 'signedIn', input: { photo: t.photo() } }, (ctx) => {
      ctx.add(tables[0]!, { name: 'no', owner: ctx.user.id, photo: ctx.inputs.photo });
      throw new HttpError(409, 'No');
    }),
    route('POST', '/tools/{id}/photo', { allow: 'signedIn', input: { photo: t.photo() } }, (ctx) => {
      ctx.set(tables[0]!, ctx.load(tables[0]!, ctx.params.id), { photo: ctx.inputs.photo });
    }),
    route('POST', '/tools/{id}/unphoto', { allow: 'signedIn' }, (ctx) => {
      ctx.set(tables[0]!, ctx.load(tables[0]!, ctx.params.id), { photo: null });
    }),
    route('POST', '/tools/{id}/copy', { allow: 'signedIn' }, (ctx) => {
      const from = ctx.load(tables[0]!, ctx.params.id);
      return ctx.add(tables[0]!, { name: 'copy', owner: ctx.user.id, photo: from.photo });
    }),
    route('POST', '/tools/{id}/remove', { allow: 'signedIn' }, (ctx) => {
      ctx.remove(tables[0]!, ctx.load(tables[0]!, ctx.params.id));
    }),
  ],
});

const rows = (h: Harness, sql: string): any[] => {
  const db = new DatabaseSync(h.db);
  try {
    return db.prepare(sql).all() as any[];
  } finally {
    db.close();
  }
};
const stored = (h: Harness) => rows(h, 'SELECT id, tbl, field, row, uploader, size FROM lk_photos');
const run = (h: Harness, sql: string, ...values: (string | number)[]) => {
  const db = new DatabaseSync(h.db);
  db.prepare(sql).run(...values);
  db.close();
};

const add = (h: Harness, more: Record<string, unknown> = { photo: b64(withExtras(picture)) }, role = 'staff') => h.call('POST', '/tools', { role, body: { name: 'Drill', ...more } });
const staffToken = (h: Harness) => issueToken({ id: 'staff-1', role: 'staff' }, { expiresIn: 3600, secret: SECRET, now: h.clock.now });
const get = (h: Harness, link: string, headers: Record<string, string> = {}, method = 'GET') =>
  fetch(h.url + link, { headers: { authorization: 'Bearer ' + staffToken(h), ...headers }, method });

test('a photo is uploaded by a signed-in person, cleaned, and served by a signed link', needs, async () => {
  const h = await start(config());
  try {
    const made = await add(h);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.match(made.body.photo, /^\/files\/_p\/[0-9a-f]{32}\?e=\d+&s=[A-Za-z0-9_-]{43}$/);
    assert.equal(made.body.cover, null);
    const [row] = stored(h);
    assert.deepEqual([row.tbl, row.field, row.row, row.uploader], ['tools', 'photo', made.body.id, 'staff-1']);

    const sent = await get(h, made.body.photo);
    assert.equal(sent.status, 200);
    assert.equal(sent.headers.get('content-type'), 'image/jpeg');
    assert.equal(sent.headers.get('cache-control'), 'private, no-store');
    assert.equal(sent.headers.get('x-content-type-options'), 'nosniff');
    assert.match(sent.headers.get('content-security-policy')!, /default-src 'none'; sandbox/);
    const bytes = Buffer.from(await sent.arrayBuffer());
    for (const mark of MARKS) assert.equal(bytes.includes(mark), false, mark);
    assert.equal(decoded(bytes), decoded(picture));

    const head = await get(h, made.body.photo, {}, 'HEAD');
    assert.deepEqual([head.status, head.headers.get('content-length')], [200, String(bytes.length)]);
    assert.equal((await get(h, made.body.photo, { 'if-none-match': sent.headers.get('etag')! })).status, 304);
    assert.equal((await get(h, made.body.photo, {}, 'DELETE')).status, 404);
  } finally {
    await h.close();
  }
});

test('a link stays the same for a window, dies with the next, and cannot be made or altered', needs, async () => {
  const h = await start(config());
  try {
    const first = (await add(h)).body.photo as string;
    const list = async () => (await h.call('GET', '/tools')).body[0].photo as string;
    assert.equal(await list(), first);
    h.clock.now += 3_000_000;
    assert.equal(await list(), first);
    h.clock.now += 4 * 3_600_000;
    assert.notEqual(await list(), first);
    assert.equal((await get(h, first)).status, 200);
    h.clock.now += 4 * 3_600_000;
    assert.equal((await get(h, first)).status, 404);

    const fresh = await list();
    const [path, query] = fresh.split('?') as [string, string];
    const expiry = Number(/e=(\d+)/.exec(query)![1]);
    for (const wrong of [path, `${path}?${query.slice(0, -1)}${query.endsWith('A') ? 'B' : 'A'}`, `${path}?${query.replace(`e=${expiry}`, `e=${expiry + 1}`)}`, `${path}?${query}&x=1`, `${path.slice(0, -1)}${path.endsWith('0') ? '1' : '0'}?${query}`, `${path}x?${query}`, '/files/_p/../_p/x', '/files/_p/']) {
      const reply = await get(h, wrong);
      assert.equal(reply.status, 404, wrong);
      assert.doesNotMatch(reply.headers.get('content-type') ?? '', /image/);
    }
    assert.equal(h.logs.some((line) => line.includes(query.split('s=')[1]!)), false);
  } finally {
    await h.close();
  }
});

test('a public picture has a lasting link; unmarking ends it, and marking gives no old link longer', needs, async () => {
  const temp = tempDir();
  const on = (tables: typeof tools[]) => start({ ...config(tables), db: temp.db });
  try {
    let h = await on([tools]);
    const made = await add(h, { cover: b64(picture), photo: b64(other) });
    const { cover, photo } = made.body;
    assert.match(cover, /^\/files\/_p\/[0-9a-f]{32}$/);
    assert.deepEqual((await h.call('GET', '/covers', { role: null })).body, [{ name: 'Drill', cover }]);
    h.clock.now += 400 * 86_400_000;
    const open = await get(h, cover);
    assert.deepEqual([open.status, open.headers.get('cache-control')], [200, 'public, no-cache']);
    await h.app.close();

    h = await on([closed as unknown as typeof tools]);
    h.clock.now += 400 * 86_400_000;
    assert.equal((await get(h, cover)).status, 404);
    // `photo` is public now, but its old signed link had its time.
    assert.equal((await get(h, photo)).status, 404);
    assert.equal((await get(h, photo.split('?')[0])).status, 200);
    await h.app.close();
  } finally {
    temp.remove();
  }
});

test('a private picture is never written into what anyone is sent', needs, async () => {
  const h = await start(config());
  try {
    await add(h);
    const leaked = await h.call('GET', '/leak', { role: null });
    assert.equal(leaked.status, 500);
    assert.doesNotMatch(JSON.stringify(leaked.body), /_p\//);
  } finally {
    await h.close();
  }
});

test('the server refuses what is not a JPEG, and what is not strict base64', needs, async () => {
  const h = await start(config());
  try {
    const good = b64(picture);
    const bad = [
      b64(png(10, 10)),
      b64(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
      b64(Buffer.from('<html></html>')),
      // Nothing is not a picture: a box left untouched sends none at all.
      '',
      `${good}\n`,
      `data:image/jpeg;base64,${good}`,
      good.replace(/=+$/, '').slice(0, -1),
      `${good.slice(0, 40)} ${good.slice(40)}`,
    ];
    for (const photo of bad) {
      const reply = await add(h, { photo });
      assert.equal(reply.status, 400, photo.slice(0, 30));
      assert.equal(typeof reply.body.fields.photo, 'string');
    }
    for (const photo of [7, {}, [good], true]) assert.equal((await add(h, { photo })).status, 400);
    assert.equal(stored(h).length, 0);
  } finally {
    await h.close();
  }
});

/** A request whose head says `length` bytes follow, and sends `sent` of them. Resolves with the status line. */
function partial(url: string, path: string, length: number, token?: string, sent = ''): { status: Promise<string>; close(): void } {
  const socket = connect(Number(new URL(url).port), '127.0.0.1');
  const status = new Promise<string>((resolve, reject) => {
    let got = '';
    socket.on('data', (data) => {
      got += data;
      if (got.includes('\r\n')) resolve(got.split('\r\n')[0]!);
    });
    socket.on('error', reject);
    socket.on('close', () => resolve(got.split('\r\n')[0]!));
  });
  socket.write(`POST /_api${path} HTTP/1.1\r\nhost: localhost\r\ncontent-type: application/json\r\ncontent-length: ${length}\r\n${token ? `authorization: Bearer ${token}\r\n` : ''}\r\n${sent}`);
  return { status, close: () => socket.destroy() };
}

const token = (h: Harness, id: string, role = 'staff') => issueToken({ id, role }, { expiresIn: 3600, secret: SECRET, now: h.clock.now });
const within = <T>(promise: Promise<T>, ms = 3000) => Promise.race([promise, new Promise<string>((resolve) => setTimeout(() => resolve('no answer'), ms).unref())]);

test('who may not upload is told so before any of the body is read', async () => {
  const h = await start(config());
  try {
    const anon = partial(h.url, '/tools', 4_000_000);
    assert.match(String(await within(anon.status)), / 401 /);
    const staff = partial(h.url, '/admin', 4_000_000, token(h, 'u1'));
    assert.match(String(await within(staff.status)), / 403 /);
    const huge = partial(h.url, '/tools', 20_000_000, token(h, 'u1'));
    assert.match(String(await within(huge.status)), / 413 /);
    for (const one of [anon, staff, huge]) one.close();
    // Elsewhere the limit is what it was.
    const plain = partial(h.url, '/tools/x/unphoto', 2_000_000, token(h, 'u1'));
    assert.match(String(await within(plain.status)), / 413 /);
    plain.close();
  } finally {
    await h.close();
  }
});

test('one slow upload to a person, and so many bytes of them in all', async () => {
  const h = await start({ ...config(), uploadMs: 1500, bodyMs: 500 });
  const open: { close(): void }[] = [];
  const begin = (user: string, length = 9_000_000) => {
    const one = partial(h.url, '/tools', length, token(h, user), '{"name":"x","photo":"');
    open.push(one);
    return one;
  };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 100));
  try {
    begin('slow');
    await pause();
    assert.match(String(await within(begin('slow').status, 500)), / 429 /);
    for (let i = 0; i < 6; i++) begin(`u${i}`);
    await pause();
    // Seven of nine million bytes are held: there is no room for an eighth.
    assert.match(String(await within(begin('late').status, 500)), / 503 /);
    // A body that never arrives is given up on, and its room is free again.
    assert.match(String(await within(open[0]!.constructor === Object ? (open[0] as ReturnType<typeof partial>).status : Promise.resolve(''), 4000)), / 408 /);
    await pause();
    const again = begin('late');
    assert.equal(await within(again.status, 500), 'no answer');
  } finally {
    for (const one of open) one.close();
    await h.close();
  }
});

test('thirty uploads an hour and 100 MB to a person, counted in the database', needs, async () => {
  const temp = tempDir();
  try {
    let h = await start({ ...config(), db: temp.db });
    for (let i = 0; i < 30; i++) assert.equal((await add(h, { photo: b64(picture) })).status, 200, `upload ${i}`);
    assert.equal((await add(h, { photo: b64(picture) })).status, 429);
    assert.equal((await add(h, {})).status, 200);
    await h.app.close();

    h = await start({ ...config(), db: temp.db });
    assert.equal((await add(h, { photo: b64(picture) })).status, 429);
    assert.equal((await add(h, { photo: b64(picture) }, 'boss')).status, 200);
    h.clock.now += 3_700_000;
    assert.equal((await add(h, { photo: b64(picture) })).status, 200);

    const before = stored(h).length;
    run(h, 'UPDATE lk_photos SET size = 99999999 WHERE id = (SELECT id FROM lk_photos WHERE uploader = ? LIMIT 1)', 'staff-1');
    const full = await add(h, { photo: b64(picture) });
    assert.equal(full.status, 409);
    assert.match(full.body.error, /no room/);
    assert.equal(stored(h).length, before);
    run(h, 'UPDATE lk_photos SET size = 999999999 WHERE id = (SELECT id FROM lk_photos WHERE uploader = ? LIMIT 1)', 'staff-1');
    assert.equal((await add(h, { photo: b64(picture) }, 'boss')).status, 507);
    await h.app.close();
  } finally {
    temp.remove();
  }
});

/** Whether `part` is anywhere in the database or the log beside it. */
const onDisk = (h: Harness, part: Buffer) => [h.db, `${h.db}-wal`].some((file) => existsSync(file) && readFileSync(file).includes(part));

test('replaced, removed with none, or gone with its row, the bytes leave the database and its log', needs, async () => {
  const h = await start(config());
  try {
    const of = (bytes: Buffer) => cleanJpeg(bytes).bytes.subarray(-600, -300);
    const made = (await add(h, { photo: b64(picture) })).body;
    assert.ok(onDisk(h, of(picture)));

    const replaced = await h.call('POST', `/tools/${made.id}/photo`, { body: { photo: b64(other) } });
    assert.equal(replaced.status, 204);
    assert.equal(stored(h).length, 1);
    assert.equal((await get(h, made.photo)).status, 404);
    assert.equal(onDisk(h, of(picture)), false, 'the replaced picture is still on disk');

    const link = (await h.call('GET', '/tools')).body[0].photo;
    assert.equal((await h.call('POST', `/tools/${made.id}/unphoto`)).status, 204);
    assert.equal((await get(h, link)).status, 404);
    assert.equal(stored(h).length, 0);
    assert.equal(onDisk(h, of(other)), false, 'the removed picture is still on disk');

    const next = (await add(h, { photo: b64(picture) })).body;
    assert.equal((await h.call('POST', `/tools/${next.id}/remove`)).status, 204);
    assert.equal((await get(h, next.photo)).status, 404);
    assert.equal(stored(h).length, 0);
    assert.equal(onDisk(h, of(picture)), false, 'the picture of a removed row is still on disk');
  } finally {
    await h.close();
  }
});

test('a copy to another row has its own bytes, and a change that is refused keeps nothing', needs, async () => {
  const h = await start(config());
  try {
    const made = (await add(h, { photo: b64(picture) })).body;
    const copy = (await h.call('POST', `/tools/${made.id}/copy`)).body;
    assert.equal(stored(h).length, 2);
    assert.notEqual(copy.photo.split('?')[0], made.photo.split('?')[0]);
    await h.call('POST', `/tools/${made.id}/remove`);
    assert.equal((await get(h, copy.photo)).status, 200);

    assert.equal((await h.call('POST', '/fails', { body: { photo: b64(other) } })).status, 409);
    assert.equal(stored(h).length, 1);
    assert.equal(rows(h, 'SELECT count(*) AS n FROM t_tools')[0].n, 1);
  } finally {
    await h.close();
  }
});

test('an app that has stored no pictures, and its database, take them when a field is added', needs, async () => {
  const temp = tempDir();
  try {
    const before = table('tools', { name: t.text(), owner: t.id() });
    let h = await start({ db: temp.db, tables: [before], routes: [route('POST', '/tools', { allow: 'signedIn', input: { name: t.text() } }, (ctx) => ctx.add(before, { name: ctx.inputs.name, owner: ctx.user.id }))] });
    assert.equal((await add(h, {})).status, 200);
    // Without a picture field there is nothing at these addresses.
    assert.equal((await get(h, `/files/_p/${'a'.repeat(32)}`)).status, 404);
    await h.app.close();

    h = await start({ ...config(), db: temp.db });
    const list = await h.call('GET', '/tools');
    assert.deepEqual([list.status, list.body[0].photo, list.body[0].cover], [200, null, null]);
    assert.equal((await add(h)).status, 200);
    await h.app.close();
  } finally {
    temp.remove();
  }
});

test('an app with pictures does not start without a key to sign with', () => {
  const temp = tempDir();
  try {
    for (const auth of [{ secret: '' }, undefined]) {
      assert.throws(() => createApp({ db: temp.db, tables: [tools], routes: [], ...(auth ? { auth } : {}), log: () => {} }), /sign|LAKON_SECRET|secret|32/i);
    }
  } finally {
    temp.remove();
  }
});

test('the server refuses on its own a picture where none belongs, without the compiler', needs, async () => {
  const temp = tempDir();
  const made = (more: Partial<Config>) => () => createApp({ db: temp.db, auth: { secret: SECRET }, tables: [tools], log: () => {}, ...more });
  const given = (method: 'GET' | 'DELETE' | 'POST', allow: 'anyone' | 'signedIn', input: Record<string, ReturnType<typeof t.text> | ReturnType<typeof t.photo>>) =>
    () => made({ routes: [route(method, '/x', { allow, input: input as never }, () => ({}))] })();
  try {
    assert.throws(given('GET', 'signedIn', { photo: t.photo() }), /takes no picture/);
    assert.throws(given('DELETE', 'signedIn', { photo: t.photo() }), /takes no picture/);
    assert.throws(given('POST', 'anyone', { photo: t.photo() }), /only signed-in people upload/);
    assert.throws(given('POST', 'signedIn', { all: t.list(t.photo()) as never }), /input of its own/);
    assert.throws(made({ routes: [], flows: [flow('send', { photo: t.photo() } as never, () => []) as never] }), /takes no picture/);
    assert.throws(() => seed({ db: temp.db, tables: [tools] }, { tools: [{ name: 'x', owner: '1', photo: b64(picture) }] }), /only be uploaded/);
  } finally {
    temp.remove();
  }
});

/** Asks for a picture until the answer has this status, for at most five seconds: a busy machine takes its time. */
async function getUntil(h: Harness, link: string, status: number): Promise<Response> {
  for (let tries = 0; ; tries++) {
    const reply = await get(h, link);
    if (reply.status === status || tries === 50) return reply;
    await reply.arrayBuffer();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test('readers who take nothing hold so many bytes of pictures and no more', needs, async () => {
  const h = await start({ ...config(), pictureWaitingBytes: 100_000 });
  let slow: ReturnType<typeof connect> | undefined;
  try {
    const large = sips(png(1600, 1600, 3));
    assert.ok(large.length > 1_000_000 && large.length < 3_000_000, `${large.length}`);
    const made = await add(h, { photo: b64(large) });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const { hostname, port } = new URL(h.url);
    slow = connect(Number(port), hostname, () => slow!.write(`GET ${made.body.photo} HTTP/1.1\r\nAuthorization: Bearer ${staffToken(h)}\r\nHost: ${hostname}:${port}\r\n\r\n`));
    slow.pause();
    const second = await getUntil(h, made.body.photo, 503);
    assert.deepEqual([second.status, second.headers.get('cache-control'), second.headers.get('etag')], [503, 'no-store', null]);
    slow.destroy();
    assert.equal((await getUntil(h, made.body.photo, 200)).status, 200);
  } finally {
    slow?.destroy();
    await h.close();
  }
});

// What an independent review found

/** A file the filter takes, of any size, needing no `sips`: each `mark` is unlike any other. */
function made(size: number, mark: string): Buffer {
  const part = (marker: number, data: number[]) => segment(marker, Buffer.from(data));
  const head = Buffer.concat([Buffer.from([0xff, 0xd8]), part(0xdb, [0, ...Array<number>(64).fill(1)]), part(0xc0, [8, 0, 50, 0, 50, 1, 1, 0x11, 0]), part(0xda, [1, 1, 0, 0, 63, 0])]);
  return Buffer.concat([head, Buffer.alloc(size - head.length - 2, mark), Buffer.from([0xff, 0xd9])]);
}

test('a refused upload leaves no byte of the picture in the database or its log', async () => {
  const h = await start(config());
  try {
    assert.equal((await h.call('POST', '/fails', { body: { photo: b64(made(2_900_000, 'R')) } })).status, 409);
    assert.equal(onDisk(h, Buffer.alloc(200, 'R')), false, 'the refused picture is still on disk');
  } finally {
    await h.close();
  }
});

test('readers of public pictures do not take the room kept for signed links', async () => {
  const h = await start({ ...config(), pictureWaitingBytes: 100_000 });
  let slow: ReturnType<typeof connect> | undefined;
  try {
    const added = await add(h, { photo: b64(made(200_000, 'p')), cover: b64(made(2_900_000, 'c')) });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const { hostname, port } = new URL(h.url);
    slow = connect(Number(port), hostname, () => slow!.write(`GET ${added.body.cover} HTTP/1.1\r\nHost: ${hostname}:${port}\r\n\r\n`));
    slow.pause();
    assert.equal((await getUntil(h, added.body.cover, 503)).status, 503);
    assert.equal((await get(h, added.body.photo)).status, 200);
  } finally {
    slow?.destroy();
    await h.close();
  }
});

test('a route that takes a picture takes no more other text than any route', async () => {
  const h = await start(config());
  try {
    const named = (length: number, more: Record<string, unknown> = {}) => h.call('POST', '/tools', { body: { name: 'n'.repeat(length), ...more } });
    assert.equal((await named(1_100_000)).status, 413);
    assert.equal((await named(4_900_000, { photo: b64(made(1000, 'a')) })).status, 413);
    // Spaces are no picture either, and a name given twice counts as text.
    assert.equal((await h.call('POST', '/tools', { body: `{"name":"a"${' '.repeat(2_000_000)}}` })).status, 413);
    assert.equal((await h.call('POST', '/tools', { body: `{"name":"a","photo":"${b64(made(2_000_000, 'a'))}","photo":null}` })).status, 413);
    assert.equal(stored(h).length, 0);
    assert.equal((await named(900_000, { photo: b64(made(2_900_000, 'b')), cover: b64(made(2_900_000, 'd')) })).status, 200);
  } finally {
    await h.close();
  }
});

test('a copy is kept for, and counted against, whoever asks for it', async () => {
  const h = await start(config());
  try {
    const first = (await add(h, { photo: b64(made(1000, 'a')) }, 'alice')).body;
    const copy = () => h.call('POST', `/tools/${first.id}/copy`, { role: 'mallory' });
    for (let i = 0; i < 30; i++) assert.equal((await copy()).status, 200, `copy ${i}`);
    assert.equal((await copy()).status, 429);
    assert.deepEqual(rows(h, 'SELECT uploader, count(*) AS n FROM lk_photos GROUP BY uploader ORDER BY uploader').map((row) => [row.uploader, row.n]), [['alice-1', 1], ['mallory-1', 30]]);
    assert.equal((await add(h, { photo: b64(made(1000, 'a')) }, 'alice')).status, 200);
  } finally {
    await h.close();
  }
});

test('a form with two pictures counts as two uploads', async () => {
  const h = await start(config());
  try {
    const both = () => add(h, { photo: b64(made(1000, 'a')), cover: b64(made(1000, 'b')) });
    for (let i = 0; i < 15; i++) assert.equal((await both()).status, 200, `form ${i}`);
    assert.equal((await add(h, { photo: b64(made(1000, 'a')) })).status, 429);
  } finally {
    await h.close();
  }
});

test('nobody unknown copies a picture, and an uploaded one is not replied before it is stored', async () => {
  const open = route('POST', '/open', { allow: 'anyone' }, (ctx) => {
    const from = ctx.list(tools)[0]!;
    ctx.add(tools, { name: 'copy', owner: 'nobody', cover: from.cover });
  });
  const echo = route('POST', '/echo', { allow: 'signedIn', input: { photo: t.photo() } }, (ctx) => ({ photo: ctx.inputs.photo }));
  const h = await start({ tables: [tools], routes: [...config().routes!, open, echo] });
  try {
    await add(h, { cover: b64(made(1000, 'a')) });
    assert.equal((await h.call('POST', '/open', { role: null })).status, 500);
    assert.equal(stored(h).length, 1);
    assert.equal((await h.call('POST', '/echo', { body: { photo: b64(made(1000, 'a')) } })).status, 500);
  } finally {
    await h.close();
  }
});

test('a flow fails, rather than keep a picture as nothing', async () => {
  const items = table('tools', { name: t.text(), owner: t.id(), photo: t.photo().optional() });
  const copies = table('copies', { from: t.text(), photo: t.photo().optional() });
  const put = (data: { add: (...args: any[]) => unknown }, from: string, photo: unknown) => data.add(copies, { from, photo });
  const viaLet = flow('viaLet', { id: t.id() }, (step) => [
    step.let('tool', ({ id }, data) => data.get(items, id), (step) => [step.do(({ tool }, data) => void put(data, 'let', tool!.photo))]),
  ]);
  const viaValues = flow('viaValues', { id: t.id() }, (step) => [
    step.values('one', ({ id }, data) => [data.get(items, id)!], (step) => [step.do(({ one }, data) => void put(data, 'values', one.photo))]),
  ]);
  const viaPost = flow('viaPost', { tool: items }, (step) => [step.post('https://example.invalid/x', ({ tool }) => ({ picture: tool.photo }))]);
  const removed = flow('removed', { tool: items }, (step) => [step.do(({ tool }, data) => void put(data, 'removed', tool.photo))]);
  // Handed on once more, it is still the picture that went.
  const handed = flow('handed', { tool: items }, (step) => [step.do(({ tool }, data) => data.run(removed, { tool }))]);
  const without = flow('without', { tool: items }, (step) => [step.do(({ tool }, data) => void put(data, `without ${tool.name}`, tool.photo))]);
  const h = await start({
    tables: [items, copies],
    flows: [viaLet, viaValues, viaPost, removed, handed, without],
    routes: [
      route('POST', '/tools', { allow: 'signedIn', input: { photo: t.photo().optional() } }, (ctx) => ctx.add(items, { name: 'saw', owner: ctx.user.id, photo: ctx.inputs.photo })),
      route('POST', '/go/{id}', { allow: 'signedIn' }, (ctx) => {
        const tool = ctx.load(items, ctx.params.id);
        ctx.run(viaLet, { id: tool.id });
        ctx.run(viaValues, { id: tool.id });
        ctx.run(viaPost, { tool });
      }),
      route('POST', '/remove/{id}', { allow: 'signedIn' }, (ctx) => {
        const tool = ctx.load(items, ctx.params.id);
        ctx.remove(items, tool);
        ctx.run(tool.photo ? handed : without, { tool });
      }),
    ],
  });
  try {
    const one = (await h.call('POST', '/tools', { body: { photo: b64(made(1000, 'a')) } })).body;
    const none = (await h.call('POST', '/tools', { body: {} })).body;
    await h.call('POST', `/go/${one.id}`);
    await h.app.tick();
    await h.call('POST', `/remove/${one.id}`);
    await h.call('POST', `/remove/${none.id}`);
    await h.app.tick();
    const runs = Object.fromEntries(rows(h, 'SELECT flow, status, error FROM lk_runs').map((run) => [run.flow, [run.status, run.error]]));
    for (const name of ['viaLet', 'viaValues', 'viaPost', 'removed']) {
      assert.equal(runs[name]?.[0], 'failed', `${name}: ${JSON.stringify(runs[name])}`);
      assert.match(String(runs[name]![1]), /picture/, name);
    }
    assert.equal(runs['without']?.[0], 'done', JSON.stringify(runs['without']));
    assert.deepEqual(rows(h, `SELECT json_extract(data, '$.from') AS "from" FROM t_copies`).map((row) => row.from), ['without saw']);
  } finally {
    await h.close();
  }
});

test('a link still works after a restart', needs, async () => {
  const temp = tempDir();
  try {
    let h = await start({ ...config(), db: temp.db });
    const added = (await add(h, { photo: b64(picture), cover: b64(other) })).body;
    await h.app.close();
    h = await start({ ...config(), db: temp.db });
    assert.equal((await get(h, added.photo)).status, 200);
    assert.equal((await get(h, added.cover)).status, 200);
    await h.app.close();
  } finally {
    temp.remove();
  }
});

test('rows removed by a condition, and a person removed, take their own pictures and no others', async () => {
  const people = table('people', { email: t.email(), role: t.text(), face: t.photo().optional() });
  const h = await start({
    tables: [tools, people],
    routes: [
      ...config().routes!,
      route('POST', '/face', { allow: 'signedIn', input: { face: t.photo() } }, (ctx) => ctx.add(people, { email: 'a@b.co', role: 'staff', face: ctx.inputs.face })),
      route('POST', '/clear', { allow: 'signedIn' }, (ctx) => {
        for (const tool of ctx.list(tools).filter((tool) => tool.name === 'old')) ctx.remove(tools, tool);
      }),
      route('POST', '/people/{id}/remove', { allow: 'signedIn' }, (ctx) => ctx.remove(people, ctx.load(people, ctx.params.id))),
    ],
  });
  try {
    for (const name of ['old', 'new', 'old']) await h.call('POST', '/tools', { body: { name, photo: b64(made(5000, name[0]!)) } });
    const person = (await h.call('POST', '/face', { body: { face: b64(made(5000, 'f')) } })).body;
    assert.equal((await h.call('POST', '/clear')).status, 204);
    assert.deepEqual(stored(h).map((row) => row.tbl).sort(), ['people', 'tools']);
    assert.equal(onDisk(h, Buffer.alloc(200, 'o')), false);
    assert.equal((await h.call('POST', `/people/${person.id}/remove`)).status, 204);
    assert.deepEqual(stored(h).map((row) => row.tbl), ['tools']);
    assert.equal(onDisk(h, Buffer.alloc(200, 'f')), false);
  } finally {
    await h.close();
  }
});

test('removing a person who signs in takes their picture too', async () => {
  const people = table('people', { email: t.email(), role: t.choice('admin', 'staff'), face: t.photo().optional() });
  const mails: { body: string }[] = [];
  const h = await start({
    tables: [people],
    sendDelayMs: 0,
    users: { table: people, email: 'email', role: 'role' },
    auth: { secret: SECRET },
    sendEmail: (mail) => void mails.push(mail),
    routes: [
      route('POST', '/face/{id}', { allow: 'signedIn', input: { face: t.photo() } }, (ctx) => {
        ctx.set(people, ctx.load(people, ctx.params.id), { face: ctx.inputs.face });
      }),
      route('POST', '/people/{id}/remove', { allow: 'signedIn' }, (ctx) => ctx.remove(people, ctx.load(people, ctx.params.id))),
    ],
  });
  try {
    const person = h.app.data((data) => data.add(people, { email: 'a@b.co', role: 'staff' }));
    const asked = await h.call('POST', '/_signin', { role: null, body: { email: 'a@b.co' } });
    await h.app.tick();
    const signed = await h.call('POST', '/_signin/verify', { role: null, body: { challenge: asked.body.challenge, code: /\b\d{8}\b/.exec(mails.at(-1)!.body)![0] } });
    const headers = { authorization: `Bearer ${signed.body.token}` };
    const call = (path: string, body?: unknown) => h.call('POST', path, { role: null, body, headers });
    const set = await call(`/face/${person.id}`, { face: b64(made(5000, 'f')) });
    assert.ok(set.status < 300, JSON.stringify(set.body));
    assert.equal(stored(h).length, 1);
    assert.equal((await call(`/people/${person.id}/remove`)).status, 204);
    assert.equal(stored(h).length, 0);
    assert.equal(onDisk(h, Buffer.alloc(200, 'f')), false);
  } finally {
    await h.close();
  }
});

test('a colour profile is kept only at the size one is: a long one would carry anything', () => {
  const profiled = (size: number) => {
    const profile = Buffer.alloc(size, 'z');
    profile.writeUInt32BE(size, 0);
    profile.write('acsp', 36);
    const plain = made(1000, 'a');
    return Buffer.concat([plain.subarray(0, 2), segment(0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0\x01\x01', 'latin1'), profile])), plain.subarray(2)]);
  };
  // As large as the sRGB profile, the largest that screens and phones write.
  assert.ok(cleanJpeg(profiled(3_200)).bytes.includes('ICC_PROFILE'));
  const long = cleanJpeg(profiled(60_000)).bytes;
  assert.ok(!long.includes('ICC_PROFILE') && !long.includes('zzzzzzzz'));
});

test('only the signed-in recipient can use a private link, even for HEAD and cache checks', async () => {
  const h = await start(config());
  try {
    const { photo, cover } = (await add(h, { photo: b64(made(400, 'a')), cover: b64(made(400, 'b')) })).body;
    assert.ok(photo && cover);
    const read = (path: string, role?: string, method = 'GET', tag?: string) => fetch(h.url + path, {
      method, headers: {
        ...(role && { authorization: 'Bearer ' + issueToken({ id: role + '-1', role }, { expiresIn: 3600, secret: SECRET, now: h.clock.now }) }),
        ...(tag && { 'if-none-match': tag }),
      },
    });
    const own = await read(photo, 'staff');
    assert.equal(own.status, 200);
    assert.equal((await read(cover)).status, 200);
    for (const role of [undefined, 'other']) {
      assert.equal((await read(photo, role)).status, 404);
      assert.equal((await read(photo, role, 'HEAD')).status, 404);
      assert.equal((await read(photo, role, 'GET', own.headers.get('etag')!)).status, 404);
    }
    const second = (await h.call('GET', '/tools', { role: 'other' })).body[0].photo;
    assert.notEqual(photo, second);
    assert.equal((await read(second, 'other')).status, 200);
    assert.equal((await read(second, 'staff')).status, 404);
  } finally { await h.close(); }
});
