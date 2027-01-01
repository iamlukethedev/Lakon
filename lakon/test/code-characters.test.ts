import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found, scratch, serving } from './behaviour-support.ts';
import { typecheck } from './support.ts';
import { typecheckServers } from './server-support.ts';

const source = `app "Identifiers"
  home Main
screen Main
  state onlyDigits: Text = ""
  text "Only letters" when letters(onlyDigits)
  text "Only digits" when digits(onlyDigits)
api GET /check
  allow anyone
  input code: Text = ""
  let onlyLetters = code
  return {alpha: letters(onlyLetters), numeric: digits(code), mixed: alphanumeric(code), lowercase: letters(code) and lower(code) == code}
`;

test('codes can require only ASCII letters or only digits, with leading zeroes preserved', async () => {
  await serving('identifiers', source, async call => {
    const check = async (code: string) => (await call('GET','/check?code=' + encodeURIComponent(code))).body;
    assert.deepEqual(await check('marta'), {alpha:true, numeric:false, mixed:true, lowercase:true});
    assert.deepEqual(await check('Tove'), {alpha:true, numeric:false, mixed:true, lowercase:false});
    assert.deepEqual(await check('002'), {alpha:false, numeric:true, mixed:true, lowercase:false});
    assert.deepEqual(await check('T7'), {alpha:false, numeric:false, mixed:true, lowercase:false});
    for (const code of ['', 'M-3', 'a b', 'é', '１２']) {
      assert.deepEqual(await check(code), {alpha:false, numeric:false, mixed:false, lowercase:false});
    }
  });
  assert.match(found(source.replace('digits(onlyDigits)', 'digits(7)')).join('\n'), /digits.*text/);
  typecheckServers(scratch,['identifiers']);
  typecheck(new Map([['identifiers',clean(source).files]]));
});
