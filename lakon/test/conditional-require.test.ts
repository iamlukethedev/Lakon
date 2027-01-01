import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found, serving } from './behaviour-support.ts';

const source = `app "Drafts"
  home Main
screen Main
  text "Drafts"
api POST /save
  allow anyone
  input draft: Bool
  input complete: Bool
  require complete when not draft else 403
  return true
`;

test('a require condition before else has exactly the same effect as one at the end', async () => {
  const usual = source.replace('when not draft else 403', 'else 403 when not draft');
  assert.deepEqual(clean(source).server, clean(usual).server);
  await serving('conditional', source, async call => {
    for (const draft of [true, false]) for (const complete of [true, false]) {
      assert.equal((await call('POST', '/save', {draft, complete})).status, draft || complete ? 200 : 403);
    }
  });
  assert.deepEqual(clean(source.replace('403', '"Incomplete"')).server, clean(usual.replace('403', '"Incomplete"')).server);
  assert.ok(found(source.replace('403', '403 when draft')).length);
});

test('explicit input and conflict statuses have defaults without changing the guard or its order', async () => {
  for (const [status, message] of [[400, 'Invalid input'], [409, 'Conflict']] as const) {
    const short = source.replace('403', String(status));
    const full = short.replace(String(status), status + ' "' + message + '"');
    assert.deepEqual(clean(short).server, clean(full).server);
    assert.deepEqual(clean(short).server, clean(source.replace('when not draft else 403', 'else ' + status + ' when not draft')).server);
    await serving('default' + status, short, async call => {
      const failed = await call('POST', '/save', { draft: false, complete: false });
      assert.equal(failed.status, status);
      assert.equal((failed.body as { error: string }).error, message);
      assert.equal((await call('POST', '/save', { draft: true, complete: false })).status, 200);
      assert.equal((await call('POST', '/save', { draft: false })).status, 400);
    });
  }
  for (const tail of ['', '401', '409 unquoted', '400 409']) assert.ok(found(source.replace('403', tail)).length);
});
