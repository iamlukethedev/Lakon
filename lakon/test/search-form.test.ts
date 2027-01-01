import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const search = `api GET /search
  allow anyone
  input text: Text?
  input day: Date?
  return {label: text ?? "All"}
screen Find
  state label: Text = ""
  form "Search" -> GET /search as result then set label = result.label
    field text: Text? "Text"
    field day: Date? "Day"
  text label
`;

test('a search form sends optional filters through the query string without a GET body', () => {
  const files = clean(search).files;
  const page = files.get('Find.tsx')!;
  assert.match(page, /path`\/search\?text=\$\{[^}]+\}&day=\$\{[^}]+\}`/);
  assert.doesNotMatch(page, /body: \{/);
  const required = clean(search.replace('input day: Date?', 'input day: Date')).files;
  assert.match(required.get('Find.tsx')!, /day: \[rules.required\(\)\]/);
  assert.doesNotMatch(page, /day: \[rules.required/);
  typecheck(new Map([['search', files], ['required', required]]));
});

test('search fields must be declared scalar filters and never secrets', () => {
  for (const bad of [
    search.replace('input day: Date?', 'input day: Number?'),
    search.replace('field day: Date?', 'field day: Password'),
    search.replace('field day: Date? "Day"', 'field day: Date? "Day" when false'),
    search.replace('field day: Date? "Day"', 'field day: Text = "secret"'),
    search.replace('field day: Date?', 'field day: Photo?'),
    search.replace('input day: Date?', ''),
    search.slice(search.indexOf('screen Find')),
  ]) assert.ok(found(bad).length, bad);
});

test('fixed query text can identify a choice without accepting arbitrary Text', () => {
  const source = `app "Library"
  home Find
api GET /titles
  allow anyone
  input format: paper | audio
  return "Ready"
screen Find
  let medium = "audio"
  data label = GET /titles?format={medium}
  text label
`;
  const literal = source.replace('{medium}', '{"audio"}');
  for (const bad of [source.replace('"audio"', '"print"'), source.replace('let medium', 'state medium: Text'),
    source.replace('let medium = "audio"', 'state input: Text = "audio"\n  let medium = "{input}"')]) {
    assert.match(found(bad).join('\n'), /api-mismatch/);
  }
  typecheck(new Map([['fixedMedium', clean(source).files], ['directMedium', clean(literal).files]]));
});

test('a fixed form value can name an exact API choice but an editable default cannot', () => {
  const program = `api POST /change
  allow anyone
  input operation: save "Store" | erase "Delete"
  input note: Text?
  return operation
screen Main
  form "Save" -> POST /change
    field operation: Text = "save"
    field note: Text? "Note"
`;
  const files = clean(program).files;
  for (const bad of [
    program.replace('= "save"', '= "Store"'),
    program.replace('= "save"', '= "SAVE"'),
    program.replace('= "save"', '= " save "'),
    program.replace('Text = "save"', 'Text "Operation" = "save"'),
    program.replace('screen Main', 'screen Main(action: Text)').replace('= "save"', '= action'),
  ]) assert.match(found(bad).join(), /api-mismatch/);
  typecheck(new Map([['fixedChoice', files]]));
});

test('a form menu sends its choice key to a Text input and never its display label', () => {
  const program = `api POST /change
  allow anyone
  input place: Text?
  return place
screen Main
  form "Book" -> POST /change
    field place: northEnd "North end" | west "West"? "Place" = none
`;
  const files = clean(program).files;
  assert.match(files.get('Main.tsx')!, /place: chosen\(f\.place\)/);
  for (const kind of ['Email?', 'Id?', 'northEnd | south?']) {
    assert.match(found(program.replace('input place: Text?', 'input place: ' + kind)).join(), /api-mismatch/);
  }
  typecheck(new Map([['menuToText', files]]));
});
