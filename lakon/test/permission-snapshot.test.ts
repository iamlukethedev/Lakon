import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const page = `app "Review"
  home Home
type Access
  allowed: Bool
type Report
  version: Number
screen Home
  data access: Access = GET /access
  data report: Report = GET /report when access.allowed
  state opened: Number = report.version
  column when access.allowed
    button "Show" -> go Detail(opened)
screen Detail(n: Number)
  text n
`;

test('a version guarded by a server decision waits for the first actual reply', () => {
  const alias = page.replace('  data report', '  let ready = access.allowed\n  data report').replaceAll('when access.allowed', 'when ready');
  const cases = [page, alias].map(source => clean(source).files);
  for (const files of cases) {
    const screen = files.get('Home.tsx')!;
    assert.match(screen, /useLoadedState.*screenData.data !== undefined && .*\.data !== undefined/);
    assert.match(screen, /const opened = .*\.data !== undefined \? openedLoaded : undefined/);
  }
  typecheck(new Map([['directAccess', cases[0]!], ['namedAccess', cases[1]!]]));
  for (const invalid of [
    page.replace('column when access.allowed', 'column'),
    page.replace('version: Number', 'version: Number?'),
    page.replace('report: Report', 'report: Report?'),
    page.replace('allowed: Bool', 'allowed: Bool\n  id: Id').replace('GET /report', 'GET /report/{access.id}'),
    page.replace('-> go Detail', '-> set opened = none then go Detail'),
  ]) assert.match(found(invalid).join(), /maybe-none|type-mismatch/);
});

test('a complete record can wait for permission at a fixed address', () => {
  const record = page.replace('opened: Number = report.version', 'opened: Report = report')
    .replace('Detail(opened)', 'Detail(opened.version)');
  const files = clean(record).files;
  assert.match(files.get('Home.tsx')!, /const opened = reportQuery.data !== undefined \? openedLoaded : undefined/);
  typecheck(new Map([['recordAccess', files]]));
  for (const invalid of [
    record.replace('column when access.allowed', 'column'),
    record.replace('report: Report', 'report: Report?'),
    record.replace('allowed: Bool', 'allowed: Bool\n  id: Id').replace('GET /report', 'GET /report/{access.id}'),
    record.replace('-> go Detail', '-> set opened = none then go Detail'),
  ]) assert.match(found(invalid).join(), /maybe-none|type-mismatch/);
});

test('choosing between two guarded records needs both load conditions', () => {
  const source = page.replace('allowed: Bool', 'allowed: Bool\n  live: Bool')
    .replace('opened: Number = report.version', 'opened: Report = report\n  let shown = report if access.live else opened')
    .replace('Detail(opened)', 'Detail(shown.version)');
  const two = source.replace('allowed: Bool', 'allowed: Bool\n  archived: Bool')
    .replace('  state opened: Report = report', '  data other: Report = GET /other when access.archived')
    .replace('if access.live else opened', 'if access.live else other')
    .replace('column when access.allowed', 'column when access.allowed and access.archived');
  typecheck(new Map([['savedToggle', clean(source).files], ['twoReplies', clean(two).files]]));
  for (const invalid of [
    source.replace('column when access.allowed', 'column'),
    two.replace(' and access.archived', ''),
    two.replace('other: Report', 'other: Report?'),
  ]) assert.match(found(invalid).join(), /maybe-none/);
});

test('an explicit else none on a skipped request keeps the guard and required checks', () => {
  const explicit = page.replace('GET /report when access.allowed', 'GET /report when access.allowed else none');
  assert.equal(clean(explicit).files.get('Home.tsx'), clean(page).files.get('Home.tsx'));
  assert.match(found(explicit.replace('column when access.allowed', 'column')).join(), /maybe-none/);
  assert.ok(found(explicit.replace('else none', 'else true')).length);
  assert.ok(found(explicit.replace('when access.allowed else none', 'else none')).length);
});

test('an editable list taken from an opening record waits for the same permission', () => {
  const source = page.replace('version: Number', 'version: Number\n  picks: [Id]')
    .replace('opened: Number = report.version', 'opened: Report = report\n  state selected: [Id] = opened.picks')
    .replace('  column when access.allowed', '  text "Waiting" when opened == none\n  column when access.allowed')
    .replace('Detail(opened)', 'Detail(opened.version)\n    text count(selected)\n    button "Clear" -> set selected = []');
  const files = clean(source).files;
  const screen = files.get('Home.tsx')!;
  assert.equal(screen.match(/useLoadedState.*screenData.data !== undefined && reportQuery.data !== undefined/g)?.length, 2);
  assert.match(screen, /reportQuery\.skipped \|\| opened !== undefined/);
  assert.match(screen, /\{opened !== undefined && \(/);
  assert.match(screen, /const selected = reportQuery.data !== undefined \? selectedLoaded \?\? \[\] : \[\]/);
  typecheck(new Map([['listAccess', files]]));
});
