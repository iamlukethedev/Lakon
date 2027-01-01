import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { clean } from './behaviour-support.ts';

test('standalone screens supply their own navigation, with or without parameters', () => {
  const { files } = clean(`app "Gallery"
  home Lobby

screen Lobby
  button "Enter" -> go Show

screen Show standalone
  button "Open" -> go Art("Sun")
  button "Leave" -> go Lobby

screen Art(name: Text) standalone
  text name
  button "Close" -> go Show
`);
  const index = [...files.values()].find(code => code.includes('interface LakonScreen'))!;
  assert.match(index, /name: 'Show'.*standalone: true/);
  assert.match(index, /name: 'Art'.*standalone: true/);
  assert.doesNotMatch(index, /name: 'Lobby'.*standalone/);
});

test('standalone screens render explicit titles in their own content without adding a default heading', () => {
  const { files } = clean(`app "Desk"
  home Lobby
screen Lobby standalone
  button "Open" -> go Detail("Blue")
screen Detail(name: Text) standalone
  title "Detail {name}"
  button "Home" -> go Lobby
screen Restricted standalone
  title "Access denied."
  button "Home" -> go Lobby
screen Silent standalone
  title ""
  button "Home" -> go Lobby
`);
  assert.match(files.get('Restricted.tsx')!, /<Label[^>]*Access denied\./);
  assert.match(files.get('Detail.tsx')!, /<Label[^>]*Detail /);
  for (const screen of ['Lobby', 'Silent']) assert.doesNotMatch(files.get(screen + '.tsx')!, /<Label/);
});

test('a guarded screen title uses the same condition as its content', () => {
  const page = `app "Notes"
  home Home
screen Home
  button "Open" -> go Detail("Blue")
screen Detail(name: Text?)
  title "About {name}" when name != none
  button "Home" -> go Home
`;
  for (const suffix of ['', ' standalone']) {
    const source = page.replace('Detail(name: Text?)', 'Detail(name: Text?)' + suffix);
    const output = clean(source).files.get('Detail.tsx')!;
    const written = clean(source.replace('when name != none', 'if name != none else ""')).files.get('Detail.tsx')!;
    assert.equal(output, written);
    assert.match(output, /About /);
  }
});

test('the standalone example explains that the declared title is visible', () => {
  const book = readFileSync(new URL('../APP.md', import.meta.url), 'utf8');
  const example = book.match(/`(screen Detail standalone)` shows titles without navigation/);
  assert.ok(example);
  const { files } = clean(`${example[1]}
  title "Unavailable"
  button "Return" -> back
`);
  assert.equal(files.get('Detail.tsx')!.match(/Unavailable/g)?.length, 1);
});

test('an empty screen title suppresses the heading without erasing navigation labels', () => {
  const {files} = clean(`app "Library"
  home Shelf
  tabs Shelf, NewBooks
screen Shelf
  text "Books"
screen NewBooks
  title ""
  text "Latest"
screen About
  title "About us"
  button "Close" -> back
`);
  const index = [...files.values()].find(code => code.includes('interface LakonScreen'))!;
  assert.match(index, /name: 'NewBooks'.*title: 'New books'.*hideTitle: true/);
  assert.doesNotMatch(index, /name: '(Shelf|About)'.*hideTitle/);
});
