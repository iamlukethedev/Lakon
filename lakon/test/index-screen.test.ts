import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compile } from '../src/compile.ts';
import { typecheck } from './support.ts';

const build = (text: string) => compile([{ file: 'book.lakon', text }]);

test('Index as the only screen has its own module beside the screen list', () => {
  const result = build('screen Index\n  text "Contents"\n');
  assert.deepEqual(result.diagnostics, []);
  const list = result.files.get('index.ts')!;
  assert.match(list, /import IndexScreen from '\.\/Index\.screen';/);
  assert.match(list, /name: 'Index', component: IndexScreen.*title: 'Index'/);
  assert.match(result.files.get('Index.screen.tsx')!, /export default function IndexScreen/);
});

test('Index keeps its screen name for home, parameters and callers regardless of filename case', () => {
  const projects = new Map<string, Map<string, string>>();
  for (const name of ['Index', 'index', 'INDEX']) {
    const result = build(`app "Book"
  home ${name}
screen ${name}(page: Number?)
  text "Contents"
screen _index
  button "Read" -> go ${name}(4)
screen IndexScreen
  button "Return" -> go ${name}
`);
    assert.deepEqual(result.diagnostics, []);
    const files = result.files;
    const modules = [...files.keys()].map(file => file.replace(/\.tsx?$/, '').toLowerCase());
    assert.equal(new Set(modules).size, modules.length);
    assert.ok(files.get('_app.tsx')!.includes(`home={'${name}'}`));
    assert.ok(files.get('params.ts')!.includes(`${name}: { page?: number`));
    assert.ok(files.get('_index.tsx')!.includes(`navigation.navigate('${name}', { page: 4 })`));
    assert.ok(files.get('IndexScreen.tsx')!.includes(`navigation.navigate('${name}'`));
    projects.set('case' + projects.size, files);
  }
  typecheck(projects);
});

test('case-only duplicates and unrelated generated filenames remain unavailable', () => {
  for (const other of ['screen INDEX', 'view index()']) {
    const result = build(`screen Index\n  text "One"\n${other}\n  text "Two"\n`);
    assert.ok(result.diagnostics.some(issue => issue.code === 'duplicate-name'));
    assert.equal(result.files.size, 0);
  }
  for (const decl of ['view Index()', 'screen Params', 'screen Types', 'screen _app']) {
    const result = build(`${decl}\n  text "Reserved"\n`);
    assert.ok(result.diagnostics.some(issue => issue.code === 'reserved-name'));
  }
});

test('screen names cannot replace internal navigation routes', () => {
  for (const name of ['_tabs', '_signin', '_questions']) {
    const result = build(`screen ${name}\n  text "One"\n`);
    assert.ok(result.diagnostics.some(d => d.code === 'reserved-name' && d.message.includes('screen Details')));
  }
});
