import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scratch, found, serving } from './behaviour-support.ts';
import { typecheckServers } from './server-support.ts';

test('nested conditional lists keep every possible choice and preserve order', async () => {
  const source = `app "Signals"
  home Main
screen Main
  text "Signals"
api POST /lights
  allow anyone
  input light: red | amber | green
  let colors = [red, amber] if light == red else ([amber, green] if light == green else [red, amber, green])
  return {colors: colors, lit: light in colors}
`;
  await serving('signals', source, async call => {
    for (const [light, colors] of Object.entries({red: ['red', 'amber'], amber: ['red', 'amber', 'green'], green: ['amber', 'green']})) {
      assert.deepEqual((await call('POST', '/lights', {light})).body, {colors, lit: true});
    }
  });
  assert.ok(found(source.replace('[amber, green]', '[1, 2]')).some(e => e.includes('type-mismatch')));
  typecheckServers(scratch, ['signals']);
});
