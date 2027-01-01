import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `screen Main
  form "Save" -> POST /save
    field due: Date? "Date" = today
    button "Clear" -> set due = none
`;

test('an optional field can be cleared locally without resetting or sending the form', () => {
  const apps = new Map<string, Map<string, string>>();
  for (const [name, declaration, empty] of [
    ['picker', 'Date? "Due" = today', 'undefined'],
    ['typed', 'Date? "Due" typed', "''"],
    ['amount', 'Number? "Amount" = 5', "''"],
    ['note', 'Text? "Note"', "''"],
  ] as const) {
    const result = clean(source.replace('Date? "Date" = today', declaration));
    apps.set('clear_' + name, result.files);
    const made = result.files.get('Main.tsx')!;
    assert.ok(made.includes(`form.field('due').onChange(${empty});`), made);
    assert.equal(made.match(/await api/g)?.length, 1);
  }
  typecheck(apps);
});

test('a clear button cannot change required, unseen or conditional fields, or submit stale values', () => {
  for (const declaration of ['Date "Date"', 'Date? "Date" required', 'Date? = today', 'Date? "Date" when true']) {
    assert.match(found(source.replace('Date? "Date" = today', declaration)).join(), /bad-assign/);
  }
  assert.match(found(source.replace('set due = none', 'set due = today')).join(), /bad-assign/);
  assert.match(found(source.replace('set due = none', 'set due = none then toast "Done"')).join(), /bad-assign/);
  const shadow = clean(source.replace('  form', '  state due: Date? = today\n  form'));
  assert.doesNotMatch(shadow.files.get('Main.tsx')!, /form\.field\('due'\)\.onChange/);
});
