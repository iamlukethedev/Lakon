import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found, serving } from './behaviour-support.ts';

const app = `app "A"
  home Main
screen Main
  form "Apply" -> POST /apply
    field code: Text "Code" required
    field name: Text "Name" required
api POST /apply
  allow anyone
  input code: Text exact
  input name: Text
  return {code: code, name: name}
`;

test('only an exact input keeps surrounding spaces in the form and the request', async () => {
  assert.match([...clean(app).files.values()].join('\n'), /exact=\{\[['"]code['"]\]\}/);
  await serving('exact', app, async call => {
    assert.deepEqual((await call('POST', '/apply', { code: ' pad ', name: ' trim ' })).body, { code: ' pad ', name: 'trim' });
    assert.equal((await call('POST', '/apply', { code: '  ', name: 'a' })).status, 400);
  });
  assert.match(found(app.replace('Text exact', 'Number exact')).join('\n'), /input code: Text exact/);
});

test('unlabelled fields and alternate actions also follow exact inputs', () => {
  const hidden = app.replace('Text "Code"', 'Text = " pad "');
  const alt = app.replace('POST /apply\n', 'POST /other\n    button "Alt" -> POST /apply {code: code, name: name}\n') +
    'api POST /other\n  allow anyone\n  input code: Text\n  input name: Text\n  return {}\n';
  for (const source of [hidden, alt]) assert.match(clean(source).files.get('Main.tsx')!, /exact=\{\[['"]code['"]\]\}/);
});

test('a Text field may repeat exact when its server input preserves spaces', () => {
  const expected = clean(app).files;
  for (const rule of ['exact "Code"', '"Code" exact']) {
    const source = app.replace('"Code"',rule);
    assert.deepEqual(clean(source).files, expected);
    assert.match(found(source.replace('input code: Text exact','input code: Text')).join('\n'), /input code: Text exact/);
  }
  for (const rule of ['Number "Code" exact','Text exact "Code" exact']) {
    assert.match(found(app.replace('Text "Code"',rule)).join('\n'), /field code: Text "Code" exact/);
  }
});

test('an alternate exact action cannot hide a main action that would trim an explicitly exact field', () => {
  const source = app.replace('"Code" required','"Code" exact required')
    .replace('POST /apply\n','POST /other\n    button "Alt" -> POST /apply {code: code, name: name}\n') +
    'api POST /other\n  allow anyone\n  input code: Text\n  input name: Text\n  return {}\n';
  assert.match(found(source).join('\n'), /input code: Text exact/);
});

test('a fixed nonblank hidden text field satisfies a required input', () => {
  const fixed = app.replace('Text "Name" required', 'Text = "save"');
  assert.match(clean(fixed).files.get('Main.tsx')!, /save/);
  for (const empty of ['""', '"   "', '"{code}"']) {
    assert.match(found(fixed.replace('"save"', empty)).join(), /api-mismatch/);
  }
});
