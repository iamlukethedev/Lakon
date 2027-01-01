// 0.7.0: whole money, progress, confirm buttons, messages of one's own, days a `date` takes, typed formats
// and what the buttons of `rows` say.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import * as pure from '../../app/src/lakon/pure.ts';
import { compile } from '../src/compile.ts';
import { clean, serving } from './behaviour-support.ts';
import { typecheckServers, writeServer, sharedRuntime } from './server-support.ts';
import { typecheck } from './support.ts';

const HEAD = `app "A"
  home S

type Song
  id: Id
  title: Text
  seconds: Number
  price: Money
  day: Date
  at: DateTime

table songs: Song

api GET /songs
  allow anyone
  return songs

api POST /songs
  allow anyone
  input title: Text
  input seconds: Number min 1
  input price: Money?
  input day: Date?
  add s: Song = {title: title, seconds: seconds, price: price ?? 0, day: day ?? today, at: now}
  return s

screen S
  data songs = GET /songs
  state d: Date? = none
`;
const build = (screen: string) => compile([{ file: 'a.lakon', text: HEAD + screen }]);
const said = (screen: string) => build(screen).diagnostics.map((one) => one.message);
const made = (screen: string) => {
  const built = build(screen);
  assert.deepEqual(built.diagnostics.map((one) => one.message), []);
  typecheck(new Map([['v24', built.files]]));
  return built.files.get('S.tsx')!;
};
/** One form with `field` lines; the api takes a title and seconds. */
const form = (...fields: string[]) => `  form "Add" -> POST /songs\n${fields.map((line) => `    ${line}\n`).join('')}`;
const TITLE = 'field title: Text "Title"';
const LENGTH = 'field seconds: Number "Length"';
const refused = (screen: string, ...wanted: RegExp[]) => {
  const all = said(screen);
  assert.ok(all.length > 0, `nothing refused:\n${screen}`);
  for (const pattern of wanted) assert.match(all.join('\n'), pattern);
};

test('`else` after `if` belongs to the `if`, and after a value to the message', () => {
  const file = made(form(TITLE, `${LENGTH} min 1 if d != none else 2 else "Longer"`));
  assert.match(file, /sayInstead\('Longer', minNumber\(\(d !== null && d !== undefined\) \? 1 : 2\)\)|sayInstead\('Longer', minNumber\(.* \? 1 : 2\)\)/);
  // A conditional default is as it was.
  made(form('field title: Text "Title" = "a" if d == none else "b"', LENGTH));
  // Nested, then the message.
  made(form(TITLE, `${LENGTH} max 1 if d == none else 2 if d == today else 3 else "Shorter"`));
});

test('a message that would be read as the other value of `if` is refused with the line to write', () => {
  refused(form(TITLE, `${LENGTH} min 1 if d != none else "Too short"`), /Here `else` belongs to `if`.*`min 1 if d != none else other else "Too short"`/);
  refused(form(TITLE, `${LENGTH} = 1 if d != none else "x"`), /`= 1 if d != none else other`.*`"Label" else "x"`/);
});

test('messages go after the label or a rule, and nowhere else', () => {
  const file = made(form('field title: Text "Title" required else "Name it." max 20 else "Shorter."', `${LENGTH} else "Like 3:45." typed "m:ss" min 1`));
  assert.match(file, /sayInstead\('Name it\.', rules\.required\(\)\)/);
  assert.match(file, /sayInstead\('Shorter\.', rules\.maxLength\(20\)\)/);
  assert.match(file, /sayInstead\('Like 3:45\.', isClock\('m:ss'\)\)/);
  assert.match(file, /sayInstead\('Like 3:45\.', minClock\('m:ss', 1\)\)/);
  assert.match(file, /messages=\{\{ seconds: 'Like 3:45\.' \}\}/);
  // Rules before the label, as 0.6.2 allowed, and `else` on either side of it.
  made(form(TITLE, 'field seconds: Number min 1 else "At least one." "Length" else "A number."', 'field day: Date? "Day" when d == none'));
  made(form(TITLE, 'field seconds: Number whole "Length" else "A number."'));
  refused(form('field title: Text "Title" = "x" else "No"', LENGTH), /Move `else "No"` to follow the label/);
  refused(form('field title: Text "Title" lines 3 else "No"', LENGTH), /Move `else "No"`/);
  refused(form(TITLE, `${LENGTH} when d == none else "No"`), /`when` goes last/);
  refused(form('field title: Text "Title" else 403', LENGTH), /followed by the message in quotes/);
  refused(form('field title: Text "Title" else "a {d}"', LENGTH), /plain text/);
  refused(form('field title: Text "Title" else ""', LENGTH), /empty message/);
  refused(form('field title: Text "Title" else "a" else "b"', LENGTH), /already has a message/);
  refused(`${form(TITLE, LENGTH)}\napi POST /x\n  allow anyone\n  input n: Number min 1 else "no"\n  return {a: n}\n`, /An `input` has no message of its own/);
});

test('`require ... else 403` is as it was', () => {
  clean(`type T\n  id: Id\n  n: Number\ntable ts: T\napi POST /ts/{id}\n  allow anyone\n  load t: T = id\n  require t.n > 0 else 403\n  require t.n > 1 else "Too few" if t.n > 0 else "None"\n  return t\n`);
});

test('a typed format fills a Date or a Number, in forms, rows and a `date`', () => {
  const file = made(`${form(TITLE, `${LENGTH} typed "m:ss" min 1 max 600`, 'field day: Date? "Day" typed "DD/MM/YYYY" min today', 'field price: Money? "Price"')}  list s in songs
    text "{s.seconds as "m:ss"} {s.day as "MM/YYYY"} {s.seconds as "HH:mm"}"
  date d "Day" typed "DD/MM/YYYY"
  text d as "DD/MM/YYYY"
`);
  assert.match(file, /seconds: typedClock\(f\.seconds, 'm:ss'\)/);
  assert.match(file, /day: typedDay\(f\.day, 'DD\/MM\/YYYY'\)/);
  assert.match(file, /onDay\(rules\.notInPast\(\), 'DD\/MM\/YYYY'\)/);
  assert.match(file, /\{\.\.\.typedBox\('m:ss'\)\}/);
  assert.match(file, /format="DD\/MM\/YYYY"/);
  assert.match(file, /clockAs\(s\.seconds, 'm:ss'\)/);
  assert.match(file, /dayAs\(s\.day, 'MM\/YYYY'\)/);
  // A stored value shows in the same format when edited.
  const edit = made(`  form "Save" -> POST /songs\n    ${TITLE} = first(songs)?.title ?? ""\n    ${LENGTH} = first(songs)?.seconds ?? 60 typed "m:ss"\n    field day: Date "Day" = today typed "MM/YYYY"\n`);
  assert.match(edit, /clockAs\(.*, 'm:ss'\)/);
  assert.match(edit, /dayAs\(\$opened\.today, 'MM\/YYYY'\)/);
  made(`  form "Add" -> POST /marks {all: parts}\n    rows parts "Part"\n      field n: Number "Length" typed "m:ss" else "m:ss, please"\n      field on: Date "On" typed "DD/MM/YYYY"\n\napi POST /marks\n  allow anyone\n  input all: [Part]\n  return {n: count(all)}\n\ntype Part\n  n: Number\n  on: Date\n`);
});

test('spelling out the default ISO day format keeps the same validation and storage', () => {
  const screen = form(TITLE, LENGTH, 'field day: Date? "Day" typed min today') + '  date d "Start" typed\n  text d\n';
  const standard = clean(HEAD + screen).files.get('S.tsx')!;
  const explicit = clean(HEAD + screen.replaceAll('typed', 'typed "YYYY-MM-DD"')).files.get('S.tsx')!;
  assert.equal(explicit, standard);
  refused(form(TITLE, LENGTH + ' typed "YYYY-MM-DD"'), /Date/);
});

test('a section can colour its heading without changing its children', () => {
  const code = clean(HEAD + '  section "Unconfirmed" warning\n    text "One item"\n').files.get('S.tsx')!;
  assert.match(code, /<Section title="Unconfirmed" tone="warning">/);
  assert.match(code, /<Label value="One item" \/>/);
  refused('  section "A" bold\n    text "One item"\n', /does not apply/);
});

test('a way to type that does not fit is refused with what to write', () => {
  refused(form(TITLE, `${LENGTH} typed "h:mm:ss"`), /not one of the formats.*"m:ss"/);
  refused(form(TITLE, `${LENGTH} typed`), /`typed "m:ss"`/);
  refused(form(TITLE, `${LENGTH} typed "DD/MM/YYYY"`), /goes on a `Date`/);
  refused(form(TITLE, LENGTH, 'field day: Date? "Day" typed "m:ss"'), /fills a `Number` with seconds/);
  refused(form(TITLE, LENGTH, 'field day: Date? "Day" typed "DD/MM"'), /needs its year/);
  refused(form(TITLE, LENGTH, 'field day: Date? "Day" typed "YYYY-DD-MM"'), /not one of the formats/);
  refused(form(TITLE, LENGTH, 'field day: DateTime? "Day" typed "DD/MM/YYYY"'), /keeps its picker/);
  refused(form(TITLE, 'field price: Money "Price" typed "m:ss"', LENGTH), /fills a `Number`/);
  refused(`  list s in songs\n    text s.at as "HH:mm"\n`, /`s\.at as time`/);
  refused(`  list s in songs\n    text s.title as "m:ss"\n`, /`Number` of seconds/);
  refused('  state n: Number = 1\n  date n "N" typed "m:ss"\n', /needs a Date state|`date` changes a day/);
});

test('days and lengths are read as they are written, and no other way', () => {
  const day = (text: string) => pure.typedDay(text, 'DD/MM/YYYY');
  assert.deepEqual([day('07/03/2027'), day('7/3/2027'), day('29/02/2028'), day('29/02/2027'), day('31/02/2027'), day('2027-03-07'), day('07/13/2027'), day('00/01/2027')], ['2027-03-07', '2027-03-07', '2028-02-29', null, null, null, null, null]);
  assert.deepEqual([pure.typedDay('02/2028', 'MM/YYYY'), pure.typedDay('02/2027', 'MM/YYYY'), pure.typedDay('12/2027', 'MM/YYYY'), pure.typedDay('13/2027', 'MM/YYYY')], ['2028-02-29', '2027-02-28', '2027-12-31', null]);
  assert.equal(pure.dayProblem('31/02/2027', 'DD/MM/YYYY'), 'There is no such day');
  assert.equal(pure.dayProblem('soon', 'DD/MM/YYYY'), 'Use DD/MM/YYYY, for example 07/03/2027');
  assert.equal(pure.dayProblem('', 'DD/MM/YYYY'), undefined);
  assert.deepEqual([pure.typedClock('3:45', 'm:ss'), pure.typedClock('100:00', 'm:ss'), pure.typedClock('3:60', 'm:ss'), pure.typedClock('3.45', 'm:ss'), pure.typedClock('09:30', 'HH:mm'), pure.typedClock('24:00', 'HH:mm'), pure.typedClock('30:00', 'H:mm')], [225, 6000, null, null, 570, null, 1800]);
  assert.deepEqual([pure.clockAs(225, 'm:ss'), pure.clockAs(570, 'HH:mm'), pure.clockAs(90, 'H:mm'), pure.clockAs(null, 'm:ss'), pure.dayAs('2027-03-07', 'DD/MM/YYYY'), pure.dayAs(null, 'MM/YYYY')], ['3:45', '09:30', '1:30', '', '07/03/2027', '']);
  assert.equal(pure.minClock('m:ss', 60)('0:30'), 'Must be at least 1:00');
  assert.equal(pure.sayInstead('Words', pure.isClock('m:ss'))('x'), 'Words');
  assert.equal(pure.sayInstead('Words', pure.isClock('m:ss'))('1:00'), undefined);
});

test('whole money, in an app and in what a server says', async () => {
  const file = made('  list s in songs\n    text s.price as money whole\n    text "Costs {s.price as money whole}." muted\n');
  assert.match(file, /moneyWhole\(s\.price\)/);
  refused('  list s in songs\n    text s.title as money whole\n', /cannot format a Text/);
  refused('  list s in songs\n    text "£{s.price as money whole}"\n', /£/);
  await serving('whole', 'api GET /a\n  allow anyone\n  input n: Number\n  return {m: "{n as money whole}", t: "{n as "m:ss"}"}\n', async (call) => {
    assert.deepEqual((await call('GET', '/a?n=40')).body, { m: '£40', t: '0:40' });
    assert.deepEqual((await call('GET', '/a?n=40.5')).body, { m: '£40.50', t: '0:41' });
  });
});

test('`progress` takes two numbers, and the style words', () => {
  const file = made('  progress count(songs), 10 danger if count(songs) > 10 else success\n  progress sum(s in songs: s.price), first(songs)?.price\n');
  assert.match(file, /<Progress value=\{/);
  assert.match(file, /tone=\{/);
  refused('  progress count(songs)\n', /`progress value, goal`/);
  refused('  progress "a", 10\n', /two numbers/);
  refused('  progress 1, 10 bold\n', /`bold` does not apply to `progress`/);
});

test('`confirm` has the two labels it is given, both or neither', () => {
  const file = made('  button "Drop" -> confirm "Sure?" "Yes, cancel" "Keep it" then POST /songs {title: "a", seconds: 1}\n  button "Other" danger -> confirm "Sure?" then refresh\n');
  assert.match(file, /confirm\('Sure\?', 'Yes, cancel', false, 'Keep it'\)/);
  assert.match(file, /confirm\('Sure\?', 'Other', true\)/);
  refused('  button "Drop" -> confirm "Sure?" "Yes" then refresh\n', /`confirm "Sure\?" "Yes" "Cancel"`/);
});

test('a `date` view takes `min` and `max`', () => {
  const file = made('  date d "Day" min today max today + 14d\n  button "Go" -> POST /songs {title: "a", seconds: 1, day: d}\n');
  assert.match(file, /const dBox = useRef<DateBox>\(null\);/);
  assert.match(file, /minimumDate=\{toDate\(today\(\)\)\}/);
  assert.match(file, /maximumDate=\{toDate\(shiftDays\(today\(\), 14\)\)\}/);
  assert.match(file, /if \(dBox\.current && !dBox\.current\.ok\(\)\) return;/);
  refused('  date d "Day" min 1\n', /`min` of `date` holds Date/);
});

test('a press that would send a day from a typed box asks the box first', () => {
  const file = made('  date d "Day" typed\n  let chosen = d\n  button "Go" -> POST /songs {title: "a", seconds: 1, day: chosen}\n  button "Again" -> refresh\n');
  assert.equal(file.match(/dBox\.current\.ok\(\)/g)!.length, 1);
  // So does one whose form starts a field from the state, shown or not.
  for (const field of ['field day: Date? = d', 'field day: Date? "Again" = d']) {
    const seeded = made(`  date d "Day" typed\n  form "Go" -> POST /songs\n    field title: Text "T"\n    field seconds: Number "S"\n    ${field}\n`);
    assert.match(seeded, /ref=\{dBox\}/);
    assert.match(seeded, /if \(dBox\.current && !dBox\.current\.ok\(\)\) return;/);
  }
  refused('  date d "Day" typed\n  use Send(day: d)\n\nview Send(day: Date?)\n  button "Go" -> POST /songs {title: "a", seconds: 1, day: day}\n', /Put that button in the screen/);
  // A view that only shows it is given it.
  made('  date d "Day" typed\n  use Show(day: d)\n\nview Show(day: Date?)\n  text day\n');
});

test('the buttons of `rows` say what they are told to', () => {
  const rows = (rule: string) => `  form "Add" -> POST /marks\n    rows marks "Mark" ${rule}\n      field n: Number "N"\n\napi POST /marks\n  allow anyone\n  input marks: [Mark]\n  return {n: count(marks)}\n\ntype Mark\n  n: Number\n`;
  const file = made(rows('max 3 add "Add another" remove "✕"'));
  assert.match(file, /addLabel=\{'Add another'\}/);
  assert.match(file, /removeLabel=\{'✕'\}/);
  refused(rows('add ""'), /A button says what it does/);
  refused(rows('else "No"'), /put it on the `field` lines/);
  refused('  form "Add" -> POST /marks\n    rows marks from s in songs: s.title add "x"\n      field n: Number "N"\n\napi POST /marks\n  allow anyone\n  input marks: [Mark]\n  return {n: count(marks)}\n\ntype Mark\n  n: Number\n', /take `add "\.\.\."` out/);
});

test('a page has `progress` and whole money, and none of what only an app does', async () => {
  const site = (body: string) => compile([{ file: 'a.lakon', text: `site "S"\napi POST /a\n  allow anyone\n  input n: Number\n  return {n: n}\n\npage Home at "/"\n  title "T"\n${body}` }]);
  const errors = (body: string) => site(body).diagnostics.map((one) => one.message).join('\n');
  const good = site('  progress 40, 100 danger\n  progress 1, 0\n  progress 9, 3\n  text 40.5 as money whole\n');
  assert.deepEqual(good.diagnostics, []);
  assert.match(errors('  form "Go" -> POST /a\n    field n: Number "N" else "x"\n'), /take `else "\.\.\."` off `n`/);
  assert.match(errors('  form "Go" -> POST /a\n    field n: Number "N" typed "m:ss"\n'), /no formats/);
  assert.match(errors('  button "Go" -> confirm "Q?" "Y" "N" then POST /a {n: 1}\n'), /take `"Y" "N"` out/);

  const folder = mkdtempSync(join(tmpdir(), 'lakon-v24-'));
  after(() => rmSync(folder, { recursive: true, force: true }));
  const at = join(folder, 's');
  writeServer(at, sharedRuntime(folder), good.server);
  typecheckServers(folder, ['s']);
});

test('English month abbreviations round-trip through a typed date field and date state', () => {
  const file = made(form(TITLE, LENGTH, 'field day: Date? "Day" typed "DD MMM YYYY"') +
    '  date d "Start" typed "DD MMM YYYY"\n  text d as "DD MMM YYYY"\n');
  assert.match(file, /typedDay\(f.day, 'DD MMM YYYY'/);
  assert.match(file, /format="DD MMM YYYY"/);
  assert.match(file, /typedBox\('DD MMM YYYY'\)/);
});

test('typed English months handle leap days and reject malformed dates', () => {
  const format = 'DD MMM YYYY';
  for (let month = 1; month <= 12; month++) {
    const iso = '2028-' + String(month).padStart(2, '0') + '-03';
    assert.equal(pure.typedDay(pure.dayAs(iso, format), format), iso);
  }
  assert.equal(pure.typedDay('29 Feb 2028', format), '2028-02-29');
  for (const value of ['29 Feb 2027', '30 Feb 2028', '00 Jan 2028', '02 Xxx 2028', '01 Jan 99', '2027-02-01']) {
    assert.equal(pure.typedDay(value, format), null);
    assert.ok(pure.dayProblem(value, format));
  }
  assert.match(pure.dayProblem('01 Xxx 2027', format)!, /07 Mar 2027/);
});
