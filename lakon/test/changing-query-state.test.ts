import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const source = `app "Pages"
  home Home
type Page
  id: Id
  title: Text
  revision: Number
screen Home
  state pageNumber: Number = 1
  data page: Page = GET /page?n={pageNumber}
  state opened: Number = page.revision
  text "{opened}"
  button "Next" -> set pageNumber = pageNumber + 1
`;

test('a snapshot may read a required reply from a changing path and still use a fallback for a skipped one', () => {
  const moving = clean(source).files;
  const mixed = clean(source.replace('  state opened', '  data other: Page = GET /other/{page.id} when false\n  state opened')
    .replace('= page.revision', '= other.revision ?? page.revision')).files;
  assert.match(moving.get('Home.tsx')!, /screenData.data !== undefined && pageQuery.data !== undefined/);
  assert.doesNotMatch(mixed.get('Home.tsx')!, /&& otherQuery.data !== undefined/);

  // With no items the first pick has no value, and the snapshot must wait too.
  const picked = clean(source
    .replace('state pageNumber: Number = 1', 'state chosen: Id\n  data pages: [Page] = GET /pages')
    .replace('/page?n={pageNumber}', '/page/{chosen}\n  pick chosen "Page" from p in pages: p.title')
    .replace('  button "Next" -> set pageNumber = pageNumber + 1\n', '')).files;
  typecheck(new Map([['moving', moving], ['mixed', mixed], ['picked', picked]]));
  assert.match(picked.get('Home.tsx')!, /opened !== undefined/);
});
