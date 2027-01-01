import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `app "Queue"
  home Main
type Job
  id: Id
  done: Bool
  title: Text
table jobs: Job
api GET /next
  allow anyone
  return first(jobs)
screen Main
  state ready: Bool = false
  toggle ready "Ready"
  data job = GET /next when ready
  text job.title when job.done
  badge "Open" when not job.done
  text "New" when not job.done and job.title == "New"
`;

test('a missing boolean in a display condition shows neither yes nor no', () => {
  const explicit = source.replaceAll('not job.done','job.done == false').replace('when job.done\n','when job.done == true\n');
  const expected = clean(explicit).files;
  const files = clean(source).files;
  assert.deepEqual(files,expected);
  typecheck(new Map([['displayFlag',files]]));
});

test('missing flags still need explicit handling in writes, buttons and server guards', () => {
  const plain = source.slice(0,source.indexOf('  text job.title'))+'  text "Ready"\n';
  for (const extra of [
    '  button "Close" -> refresh when not job.done',
    '  button "Close" -> refresh when job.done',
    'api GET /guard\n  allow anyone\n  let job = first(jobs)\n  require not job.done else 404\n  return "ok"',
  ]) assert.match(found(plain+extra+'\n').join('\n'), /maybe-none/);
});
