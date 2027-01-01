// Count only supplied text. This check never contacts a model.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { encode } from '../../tools/node_modules/gpt-tokenizer/esm/encoding/o200k_base.js';

test('the short guide changes only the Lakon reference and reduces both prompts', t => {
  const dir = mkdtempSync(join(tmpdir(), 'guide-counts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const guides = [];
  for (const mode of ['full', 'feature']) {
    const flags = mode === 'feature' ? ['--feature'] : [];
    const run = (...args) => execFileSync(process.execPath, [...args, ...flags], { cwd: import.meta.dirname, encoding: 'utf8' });
    run('prompts.mjs', join(dir, mode));
    const guide = run('../../lakon/bin/lakon.js', 'spec');
    guides.push(guide);
    t.diagnostic(`${mode} guide: ${encode(guide).length} tokens`);
  }
  const [full, short] = guides;
  // Keep the figures quoted in the study in sync when the reference changes.
  assert.deepEqual(guides.map(text => encode(text).length), [5600, 903]);
  for (const task of ['reading', 'lockers']) {
    const read = (mode, side) => readFileSync(join(dir, mode, task + '-' + side + '.md'), 'utf8');
    assert.equal(read('full', 'ts'), read('feature', 'ts'));
    const original = read('full', 'lakon');
    const revised = read('feature', 'lakon');
    assert.ok(original.endsWith(full));
    assert.equal(revised, original.slice(0, -full.length) + short);
    assert.deepEqual([encode(original).length, encode(revised).length], task === 'reading' ? [5905, 1208] : [5921, 1224]);
    t.diagnostic(`${task} prompt: ${encode(original).length} → ${encode(revised).length} tokens`);
  }
});
