import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found, serving, scratch } from './behaviour-support.ts';
import { sharedRuntime, typecheckServers, writeServer } from './server-support.ts';

const program = (guard: string) => `type Label
  id: Id
  name: Text
table labels: Label
api POST /add
  allow anyone
  input name: Text?
  require ${guard} else "Give a name"
  add row: Label = {name: name}
  return row.name
`;

test('a length threshold that excludes an empty fallback establishes text presence', async () => {
  const source = program('length(name ?? "") >= 2 and length(name ?? "") <= 40');
  writeServer(scratch + '/named', sharedRuntime(scratch), clean(source).server);
  typecheckServers(scratch, ['named']);
  await serving('presence', source, async call => {
    assert.equal((await call('POST', '/add', {})).status, 409);
    assert.equal((await call('POST', '/add', { name: 'A' })).status, 409);
    assert.equal((await call('POST', '/add', { name: 'Jo' })).body, 'Jo');
  });
  for (const guard of ['length(name ?? "") > 0', '0 < length(name ?? "")', 'length(name ?? "") != 0', 'not (length(name ?? "") == 0)']) clean(program(guard));
  for (const guard of ['length(name ?? "") >= 0', 'length(name ?? "") <= 40', 'length(name ?? "Jo") > 0', 'length(name ?? "") > 0 or true']) {
    assert.match(found(program(guard)).join(), /maybe-none/);
  }
});

test('a positive word or character count proves the source text is present', async () => {
  const source = program('count(split(name)) > 0');
  writeServer(scratch + '/words', sharedRuntime(scratch), clean(source).server);
  typecheckServers(scratch, ['words']);
  await serving('word-count', source, async call => {
    assert.equal((await call('POST', '/add', {})).status, 409);
    assert.equal((await call('POST', '/add', { name: '   ' })).status, 409);
    assert.equal((await call('POST', '/add', { name: 'Jo Li' })).body, 'Jo Li');
  });
  for (const guard of ['1 <= count(split(name, ","))', 'not (count(codepoints(name)) == 0)']) clean(program(guard));
  for (const guard of ['count(split(name)) >= 0', 'count(split(name ?? "Jo")) > 0', 'count(split(name)) > 0 or true']) {
    assert.match(found(program(guard)).join(), /maybe-none/);
  }
});

test('successful text validation proves presence only for the value tested', async () => {
  const source = program('letters(name) and length(name) <= 20');
  writeServer(scratch + '/letters', sharedRuntime(scratch), clean(source).server);
  typecheckServers(scratch, ['letters']);
  await serving('letters-api', source, async call => {
    for (const body of [{}, { name: '' }, { name: 'Jo2' }]) {
      assert.equal((await call('POST', '/add', body)).status, 409);
    }
    assert.equal((await call('POST', '/add', { name: 'Jo' })).body, 'Jo');
  });
  for (const fn of ['letters', 'alphanumeric', 'digits', 'validEmail']) {
    clean(program(`${fn}(name)`));
    for (const guard of [`not ${fn}(name)`, `${fn}(name) or true`, `${fn}(name ?? "Jo")`]) {
      assert.match(found(program(guard)).join(), /maybe-none/);
    }
  }
});

test('matching a list proves presence only when every candidate is present', async () => {
  const source = program('name in ["Jo", "May"]');
  writeServer(scratch + '/matches', sharedRuntime(scratch), clean(source).server);
  typecheckServers(scratch, ['matches']);
  await serving('matches-api', source, async call => {
    assert.equal((await call('POST', '/add', {})).status, 409);
    assert.equal((await call('POST', '/add', { name: 'June' })).status, 409);
    assert.equal((await call('POST', '/add', { name: 'May' })).body, 'May');
  });
  clean(program('name in choices').replace('  require', '  let choices = ["Jo", "May"]\n  require'));
  for (const guard of ['name not in ["Jo"]', 'name in ["Jo", none]', 'name in [name]', 'name in ["Jo"] or true']) {
    assert.match(found(program(guard)).join(), /maybe-none/);
  }
  const optional = program('name in choices').replace('  require', '  let choices = [name]\n  require');
  assert.match(found(optional).join(), /maybe-none/);
});
