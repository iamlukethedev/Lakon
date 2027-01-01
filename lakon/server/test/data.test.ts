import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApp, t, table } from '../index.ts';
import { SECRET, tempDir } from './helpers.ts';

describe('tables', () => {
  it('list, get, add, change, remove; unknown fields survive; new optional fields are null', async () => {
    const temp = tempDir();
    const open = <T extends ReturnType<typeof table>>(items: T) =>
      createApp({ db: temp.db, tables: [items], auth: { secret: SECRET }, pollMs: 0 });

    const old = table('items', { name: t.text(), legacy: t.text().optional() });
    const first = open(old);
    const id = first.data((d) => d.add(old, { name: 'a', legacy: 'keep me' }).id);
    await first.close();

    const next = table('items', { name: t.text(), note: t.text().optional(), count: t.number().default(7) });
    const second = open(next);
    second.data((d) => {
      const item = d.get(next, id)!;
      assert.deepEqual(item, { id, name: 'a', note: null, count: 7 });
      const changed = d.set(next, item, { name: 'b' });
      assert.equal(changed, item);
      assert.equal(item.name, 'b');
      assert.deepEqual(d.list(next).map((i) => i.name), ['b']);
      assert.equal(d.get(next, 'nope'), null);
      assert.throws(() => d.load(next, 'nope'), /Not found/);
      assert.throws(() => d.set(next, item, { ghost: 1 } as never), /no field/);
    });
    await second.close();

    const third = open(old);
    third.data((d) => {
      assert.equal(d.get(old, id)!.legacy, 'keep me');
      d.remove(old, id);
      assert.deepEqual(d.list(old), []);
      assert.throws(() => d.set(old, { id, name: 'b', legacy: null }, { name: 'c' }), /Not found/);
      assert.throws(() => d.list(next), /not registered/);
    });
    let escaped!: () => void;
    third.data((d) => (escaped = () => void d.add(old, { name: 'late' })));
    assert.throws(escaped, /inside a request/);
    await third.close();
    temp.remove();
  });
});
