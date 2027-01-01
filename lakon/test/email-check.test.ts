import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validEmail } from '../../app/src/lakon/pure.ts';
import { isEmail, parseInputs, t } from '../server/schema.ts';
import { clean, serving } from './behaviour-support.ts';
import { typecheck } from './support.ts';

test('a text email can be checked in order after an invitation and before a write', async () => {
  const text = `app "Visitors"
  home Home
screen Home
  state address: Text = ""
  search address "Address"
  text "Check address" when not validEmail(address)
api POST /check
  allow anyone
  input code: Text
  input address: Text
  require code == "OPEN" else "Invitation unavailable"
  require validEmail(address) else "Invalid address"
  return true
`;
  const { files } = clean(text);
  await serving('emailOrder', text, async call => {
    const first = await call('POST', '/check', { code: 'USED', address: 'wrong' });
    assert.match(JSON.stringify(first.body), /Invitation unavailable/);
    for (const address of ['reader@club.example', 'reader+tag@club.example', 'no-domain', 'a<@b.example', 'a b@club.example', 'a@b', 'a@b..c', 'x'.repeat(250) + '@b.example']) {
      const reply = await call('POST', '/check', { code: 'OPEN', address });
      assert.equal(reply.status === 200, isEmail(address), address);
      if (!isEmail(address)) assert.match(JSON.stringify(reply.body), /Invalid address/);
    }
  });
  typecheck(new Map([['emailOrder', files]]));
});

test('validEmail follows Email trimming, Unicode spelling and length limits', () => {
  for (const address of [
    '  Reader@Club.example  ', 'İ'.repeat(130) + '@a.b', 'e\u0301'.repeat(130) + '@a.b',
    'a' + '\u0301'.repeat(33) + '@a.b', '\ud800@a.b', 'a'.repeat(250) + '@a.b', 'a'.repeat(251) + '@a.b',
  ]) {
    const { problems } = parseInputs({ address: t.email() }, { address }, '2026-12-31T12:00:00Z', false);
    assert.equal(validEmail(address), problems.size === 0, address);
  }
});
