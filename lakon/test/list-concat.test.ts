import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clean, one, scratch, serving } from './behaviour-support.ts';
import { typecheckServers } from './server-support.ts';
import { typecheck } from './support.ts';

test('adding lists keeps duplicates and order without changing either input', async () => {
  const api = `api POST /combine
  allow anyone
  input before: [Text]
  input after: [Text]
  let combined = before + ["middle"] + after
  return {before: before, after: after, combined: combined, distinct: unique(combined)}
`;
  await serving('combine', api, async call => {
    const before = ['a', 'a'];
    const after = ['b', 'a'];
    assert.deepEqual(await call('POST', '/combine', { before, after }), {
      status: 200, body: { before, after, combined: ['a', 'a', 'middle', 'b', 'a'], distinct: ['a', 'middle', 'b'] },
    });
  });
  typecheckServers(scratch, ['combine']);
  const app = clean('screen Main\n  state values: [Number] = []\n  button "Add" -> set values = values + [1]\n  text count(values + [2])\n');
  typecheck(new Map([['combine_lists', app.files]]));
  one('screen Main\n  text count([1] + ["x"]) #!\n', 'type-mismatch', /list|same|numbers/);
  one('screen Main\n  text count([1] - [2]) #!\n', 'type-mismatch', /numbers/);
});

test('two text expressions join exactly and a missing operand stays missing', async () => {
  const api = `api POST /label
  allow anyone
  input left: Text exact
  input right: Text? exact
  input marked: Bool
  let suffix = "!" if marked else ""
  let combined = left + right
  return {combined: combined, marked: left + suffix, doubled: left + left}
`;
  await serving('text_join', api, async call => {
    assert.deepEqual((await call('POST', '/label', {left: ' Ab', right: 'é ', marked: true})).body,
      {combined: ' Abé ', marked: ' Ab!', doubled: ' Ab Ab'});
    assert.deepEqual((await call('POST', '/label', {left: '007', marked: false})).body,
      {combined: null, marked: '007', doubled: '007007'});
  });
  typecheckServers(scratch, ['text_join']);
  const app = clean('screen Main(left: Text, right: Text?)\n  text left + right ?? left\n');
  typecheck(new Map([['text_join', app.files]]));
  one('screen Main(left: Text)\n  text left + 2 #!\n', 'type-mismatch', /numbers/);
  one('screen Main(left: Text)\n  text left - left #!\n', 'type-mismatch', /numbers/);
});

test('combining matching rows keeps missing fields optional on both sides', async () => {
  const values = `  let assigned = [{name: "Lee", place: 2}]
  let waiting = [{name: "Sam", place: none}]
  let forward = assigned + waiting
  let reverse = waiting + assigned`;
  const api = `api GET /places
  allow anyone
${values}
  return {forward: forward, reverse: reverse}`;
  await serving('places', api, async call => {
    const assigned = {name: 'Lee', place: 2};
    const waiting = {name: 'Sam', place: null};
    assert.deepEqual((await call('GET', '/places')).body, {forward: [assigned, waiting], reverse: [waiting, assigned]});
  });
  typecheckServers(scratch, ['places']);
  const screen = `screen Main
${values}
  list entry in forward
    text entry.place ?? 0
  list row in reverse
    text row.place ?? 0
`;
  typecheck(new Map([['row_lists', clean(screen).files]]));
  one(screen.replace('text entry.place ?? 0', 'text entry.place > 1 #!'), 'maybe-none', /none/);
  for (const other of ['{name: "Sam", place: "late"}', '{name: "Sam", rank: 2}']) {
    one(`screen Main
  let left = [{name: "Lee", place: 2}]
  let right = [${other}]
  text count(left + right) #!
`, 'type-mismatch', /Join lists/);
  }
});
