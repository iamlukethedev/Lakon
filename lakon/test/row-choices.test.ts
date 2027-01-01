import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clean, one } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const program = `type Route
  id: Id
  label: Text

type Line
  id: Id
  title: Text
  options: [Route]
  dest: Id?

type Entry
  lineId: Id
  dest: Id?

table lines: Line

api GET /schedule
  allow anyone
  return {lines: lines}

api POST /schedule
  allow anyone
  input entries: [Entry]
  return {saved: count(entries)}

screen Main
  data schedule = GET /schedule
  form "Save" -> POST /schedule
    rows entries from line in schedule.lines: line.title
      field lineId: Id = line.id
      field dest: Id? "Destination" from x in line.options: x.label = line.dest
`;

test('each fixed row offers choices from its own item and submits only its fields', () => {
  const app = clean(program);
  const source = app.files.get('Main.tsx')!;
  assert.match(source, /source: line/);
  assert.match(source, /\.options\.map\(\(x\)/);
  assert.match(source, /lineId: row\.lineId, dest:/);
  const label = clean(program.replace('x.label = line.dest', '"{line.title}: {x.label}" = line.dest'));
  const optional = clean(program.replace('options: [Route]', 'options: [Route]?'));
  const filter = clean(program.replace('x in line.options: x.label', 'x in schedule.lines where x.id != line.id: x.title'));
  typecheck(new Map([['row_choices', app.files], ['row_labels', label.files], ['row_optional', optional.files], ['row_filter', filter.files]]));
});

test('a picker over a shared list can still use its own local name', () => {
  const shared = clean(program.replace('x in line.options: x.label', 'line in schedule.lines: line.title'));
  assert.doesNotMatch(shared.files.get('Main.tsx')!, /source: line/);
});

test('the choices in a fixed row cannot read a sibling field', () => {
  one(program.replace(': x.label = line.dest', ' where x.id != lineId: x.label = line.dest #!'), 'bad-pick', /cannot read another field/);
  const form = program.replace('POST /schedule\n    rows', 'POST /schedule {entries: entries}\n    field other: Text "Other"\n    rows');
  one(form.replace(': x.label = line.dest', ' where x.label == other: x.label = line.dest #!'), 'bad-pick', /cannot read another field/);
});

test('an optional choice can be cleared after selection in forms and rows', () => {
  const form = clean(`api POST /save
  allow anyone
  input shade: amber | blue?
  input size: small | large
  return {saved: true}

screen Main
  form "Save" -> POST /save
    field shade: amber | blue? "Shade" = amber
    field size: small | large "Size"
`);
  const row = clean(program.replaceAll('dest: Id?', 'dest: amber | blue?').replace(' from x in line.options: x.label', ''));
  for (const app of [form, row]) {
    const screen = app.files.get('Main.tsx')!;
    assert.equal(screen.match(/value: '', label: 'None'/g)?.length ?? 0, 1);
    assert.match(screen, /\.\.\.choices\(\['amber', 'blue'\]\)/);
  }
  typecheck(new Map([['clear_choice', form.files], ['clear_row_choice', row.files]]));
});
