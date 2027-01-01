import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found, serving } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `screen Read(raw: Text?)
  text integer(raw) ?? 0
api POST /read
  allow anyone
  input raw: Text? exact
  return {value: integer(raw), next: integer(raw) + 1}
`;

test('integer reads only complete, safe ASCII digit strings on the client and server', async () => {
  typecheck(new Map([['readNumber', clean(source).files]]));
  await serving('read-number', source, async call => {
    for (const raw of ['0', '00060', '9007199254740991']) {
      assert.deepEqual((await call('POST', '/read', { raw })).body, { value: Number(raw), next: Number(raw) + 1 });
    }
    for (const raw of [undefined, '', ' 1', '1 ', '-1', '+1', '1.0', '1e2', '2,000', '1a', '６', '9007199254740992', '9'.repeat(400)]) {
      assert.deepEqual((await call('POST', '/read', { raw })).body, { value: null, next: null }, String(raw));
    }
  });
});

test('integer requires text and a missing-value check before ordering', () => {
  assert.match(found(source.replace('integer(raw)', 'raw as Number')).join(), /integer\(raw\).*none/);
  assert.match(found(source.replace('integer(raw)', 'integer(4)')).join(), /integer.*text/);
  assert.match(found(source.replace('value: integer(raw)', 'value: integer(raw) > 0')).join(), /maybe-none/);
  clean(source.replace('  return {value: integer(raw), next: integer(raw) + 1}', `  let n = integer(raw)
  require n != none else "Invalid number."
  return {value: n + 1}`));
});

test('integer with a scale reads exact decimal text without rounding or losing trailing digits', async () => {
  const scaled = source.replaceAll('integer(raw)', 'integer(raw, 3)');
  typecheck(new Map([['scaledNumber', clean(scaled).files]]));
  await serving('read-scaled', scaled, async call => {
    for (const [raw, value] of [['0', 0], ['2', 2000], ['002.5', 2500], ['2.52', 2520], ['2.520', 2520], ['0.001', 1], ['1.005', 1005], ['9007199254740.991', Number.MAX_SAFE_INTEGER]] as const) {
      assert.equal((await call('POST', '/read', { raw })).body.value, value, raw);
    }
    for (const raw of [undefined, '', ' 1', '1 ', '-1', '+1', '.', '1.', '.5', '2.5200', '1.2345', '1..2', '1e2', '1,25', '６.5', '9007199254740.992']) {
      assert.deepEqual((await call('POST', '/read', { raw })).body, { value: null, next: null }, String(raw));
    }
  });
});

test('decimal places must be a bounded integer literal', () => {
  for (const places of ['0', '1.5', '16', '-1', 'raw']) {
    assert.match(found(source.replace('integer(raw)', `integer(raw, ${places})`)).join(), /integer\(text, 3\).*1.*15/);
  }
});
