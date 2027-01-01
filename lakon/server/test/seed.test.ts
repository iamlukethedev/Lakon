import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seed, t, table } from '../index.ts';
import { tempDir } from './helpers.ts';

test('seed timestamps share one clock inside records and lists without bypassing validation', () => {
  const temp = tempDir();
  try {
    const event = t.object({ at: t.dateTime(), label: t.text() });
    const batches = table('batches', { first: event, events: t.list(event) });
    let reads = 0;
    const config = { db: temp.db, tables: [batches], clock: () => Date.UTC(2027, 2, 1) + reads++ };
    const item = { at: 'now', label: 'now' };
    const rows = (first: unknown) => ({ batches: [{ first, events: [item, { ...item, at: 'today 07:30' }] }] });
    assert.equal(seed(config, rows(item)).get('batches'), 1);
    assert.equal(reads, 1);
    assert.throws(() => seed(config, rows({ ...item, extra: 'now' })), /Unknown field/);
    assert.throws(() => seed(config, rows({ ...item, at: 'bad' })), /date|time/i);
  } finally {
    temp.remove();
  }
});
