import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clean, one } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const app = (body: string, result = 'return {message: "Saved", revision: 3}') => `api POST /save
  allow anyone
  ${result}

screen Main
  ${body}
`;

test('a single unnamed request gives later steps the same typed reply as an explicit name', () => {
  const text = app(`button "Save" -> POST /save then toast reply.message
  form "Create" -> POST /create then go Details(reply.revision)
    field title: Text "Title"

api POST /create
  allow anyone
  input title: Text
  return {revision: 1, title: title}

screen Details(revision: Number)
  text "Revision {revision}"`);
  const { files } = clean(text);
  assert.deepEqual(files, clean(text.replaceAll(' then ', ' as reply then ')).files);
  assert.match(files.get('Main.tsx')!, /toast\(reply.message\)/);
  typecheck(new Map([['implicit_reply', files]]));
});

test('reply remains an existing name, choice or local query item, and unused results stay unnamed', () => {
  for (const body of [
    'state reply: Text = "Local"\n  button "Save" -> POST /save then toast reply',
    'state mode: reply | draft = draft\n  button "Save" -> POST /save then set mode = reply',
    'button "Save" -> POST /save then toast "{sum(reply in [1, 2]: reply)}"',
    'button "Save" -> POST /save then toast "Saved"',
  ]) {
    assert.match(clean(app(body)).files.get('Main.tsx')!, /await api\('\/save'/);
  }
});

test('a form field called reply still supplies the next step', () => {
  const text = app(`form "Save" -> POST /save then toast reply
    field reply: Text "Message"`, 'input reply: Text\n  return {message: reply}');
  assert.match(clean(text).files.get('Main.tsx')!, /toast\(f.reply\)/);
});

test('implicit reply is unavailable before a request, outside its action or when the request is ambiguous, named or empty', () => {
  for (const action of [
    'toast reply.message then POST /save',
    'POST /save then toast "Saved"\n  button "Other" -> toast reply.message',
    'POST /save then POST /save then toast reply.message',
    'POST /save as saved then toast reply.message',
  ]) one(app(`button "Save" -> ${action} #!`), 'unknown-name', /reply/);
  one(app('button "Save" -> POST /save then toast reply.message #!', ''), 'unknown-name', /reply/);
});
