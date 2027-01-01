import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scratch, serving } from './behaviour-support.ts';
import { typecheckServers } from './server-support.ts';

const program = `type Entry
  id: Id
  note: Text? max 4

table entries: Entry

api GET /entries
  allow anyone
  return entries

api POST /entries/{action}
  allow anyone
  input note: Text? exact
  input ready: Bool
  require ready else "Wait for approval."
  require length(note ?? "") <= 4 else "Shorten the note." when action == "save"
  add row: Entry = {note: note} when ready and action == "save"
  return true
`;

test('a matching operation checks text length with its own message in the written order', async () => {
  await serving('conditional_text', program, async call => {
    const save = (note: string, ready = true) => call('POST', '/entries/save', { note, ready });
    assert.match(JSON.stringify((await save('abcde', false)).body), /Wait for approval/);
    const refused = await save('abcde');
    assert.equal(refused.status, 409);
    assert.match(JSON.stringify(refused.body), /Shorten the note/);
    assert.deepEqual((await call('GET', '/entries')).body, []);
    assert.equal((await save('abcd')).status, 200);
  });
});

test('a limit for one operation cannot excuse an unguarded or differently guarded write', async () => {
  for (const [index, condition] of ['', ' when action == "other"', ' when ready or action == "save"'].entries()) {
    await serving('other_text_' + index, program.replace(' when ready and action == "save"', condition), async call => {
      assert.equal((await call('POST', '/entries/other', { ready: true, note: 'abcde' })).status, 400);
      assert.deepEqual((await call('GET', '/entries')).body, []);
    });
  }
});

test('a matching update keeps earlier values intact if the operation refuses it', async () => {
  const edit = program.replace('  require ready', '  let existing = first(entries)\n  require ready')
    .replace('  add row: Entry = {note: note} when ready and action == "save"',
      '  set existing.note = note when existing != none and action == "save"\n  add row: Entry = {note: "seed"} when action == "new"');
  await serving('edit_text', edit, async call => {
    await call('POST', '/entries/new', { ready: true });
    const refused = await call('POST', '/entries/save', { ready: true, note: 'abcde' });
    assert.equal(refused.status, 409);
    assert.match(JSON.stringify(refused.body), /Shorten the note/);
    assert.equal((await call('GET', '/entries')).body[0].note, 'seed');
  });
});

test('a custom message for visible length keeps the separate storage limit', async () => {
  const long = ('x' + '\u0338'.repeat(32)).repeat(4);
  for (const [name, source] of [['conditional_units', program], ['unconditional_units', program.replace(' when action == "save"', '')]] as const) {
    await serving(name, source, async call => {
      const refused = await call('POST', '/entries/save', { ready: true, note: long });
      assert.equal(refused.status, 400);
      assert.deepEqual((await call('GET', '/entries')).body, []);
    });
  }
  typecheckServers(scratch, ['conditional_units', 'unconditional_units']);
});
