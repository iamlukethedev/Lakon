// Choice words in untyped objects, the days between two dates, a form field in the address, a new item named as its table.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { datesOf, RangeTooLong } from '../../app/src/lakon/pure.ts';
import { compile } from '../src/compile.ts';
import { sharedRuntime, typecheckServers, withUsers, writeServer } from './server-support.ts';
import { typecheck } from './support.ts';

const built = (text: string) => compile(withUsers([{ file: 'a.lakon', text }]));
const errors = (text: string) => built(text).diagnostics.map((found) => found.message).join('\n');
const clean = (text: string) => {
  const result = built(text);
  assert.deepEqual(result.diagnostics.map((found) => `${found.line} ${found.message}`), []);
  return result;
};
const has = (text: string, ...parts: string[]) => {
  const said = errors(text);
  for (const part of parts) assert.ok(said.includes(part), `${part}\n--- said:\n${said}`);
};
const servers = (result: ReturnType<typeof clean>) => {
  const folder = mkdtempSync(join(tmpdir(), 'lakon-last-'));
  try {
    writeServer(join(folder, 'it'), sharedRuntime(folder), result.server);
    typecheckServers(folder, ['it']);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

const ITEMS = `type Item
  id: Id
  units: Number
  title: Text
  state: returned | open

table items: Item

`;

describe('choice words in an object with no declared type', () => {
  const api = (value: string) => `type Item
  id: Id
  units: Number
  title: Text
  state: returned | gone

table items: Item

api GET /x
  allow anyone
  return i in items: {id: i.id, state: ${value}}
`;
  for (const value of ['returned if i.units == 0 else open', 'open if i.units == 0 else returned', 'returned if i.units == 0 else overdue if i.units > 3 else open', 'returned if i.units == 0 else (overdue if i.units > 3 else open)']) {
    test(value, () => servers(clean(api(value))));
  }
  test('in an object returned alone, and with `none` among them', () => {
    clean(`${ITEMS}api GET /x/{id}\n  allow anyone\n  load i: Item = id\n  return {state: returned if i.units == 0 else shut if i.units > 1 else none}\n`);
  });
  test('a likely misspelling says how to declare it', () => {
    has(api('returned if i.units == 0 else retuned'), 'retuned', '`returned`', ' as Row', 'type Row');
  });
  test('a word that is a name says the same', () => {
    has(api('returned if i.units == 0 else i'), ' as Row', 'type Row');
    has(`${ITEMS}api GET /x\n  allow anyone\n  let open2 = count(items)\n  return i in items: {state: returned if i.units == 0 else open2}\n`, '`open2` is a name', ' as Row');
  });
  test('words that no choice has are still unknown', () => {
    has(api('opne if i.units == 0 else shut'), 'There is nothing called');
  });
});

describe('`dates(from, to)`', () => {
  test('lists both ends, and nothing backwards', () => {
    assert.deepEqual(datesOf('2026-02-27', '2026-03-01'), ['2026-02-27', '2026-02-28', '2026-03-01']);
    assert.deepEqual(datesOf('2026-03-01', '2026-03-01'), ['2026-03-01']);
    assert.deepEqual(datesOf('2026-03-02', '2026-03-01'), []);
    assert.throws(() => datesOf('1900-01-01', '2100-01-01'), (error) => error instanceof RangeTooLong && error.message.startsWith('dates(1900-01-01'));
  });
  test('on a server and a screen', () => {
    const result = clean(`api GET /x
  allow anyone
  input from: Date
  input to: Date
  return {working: count(d in dates(from, to) where weekday(d) <= 5), all: dates(from, to)}

screen Home
  state a: Date = today
  date a "From"
  list d in dates(a, a + 7d)
    text d as date
  stat "Working" count(d in dates(a, today) where weekday(d) <= 5)
`);
    typecheck(new Map([['dates', result.files]]));
    servers(result);
  });
  test('on a page', () => {
    const result = compile([{ file: 's.lakon', text: 'site "S"\npage Home at "/"\n  list d in dates(today, today + 3d)\n    text d as date\n' }]);
    assert.deepEqual(result.diagnostics, []);
    assert.match(result.server.get('site.ts')!, /datesOf\(/);
    servers(result);
  });
  test('wants two dates', () => has('screen Home\n  text count(dates(1, 2))\n', '`dates` takes two dates'));
});

describe('a `range` from 0 that was meant to end before its end', () => {
  const notes = (value: string) => clean(`screen Home\n  state a: Date = today\n  let all = [1, 2]\n  list n in ${value}\n    text n\n`).notes.map((note) => note.message).join('\n');
  test('is warned of, with the code', () => {
    assert.match(notes('range(0, days(a, today) + 1)'), /`range` includes both ends.*`range\(0, days\(a, today\)\)`.*`dates\(a, today\)`/);
    assert.match(notes('range(0, 4 + 1)'), /`range\(0, 4\)`/);
    assert.match(notes('range(0, count(all))'), /`range\(0, count\(all\) - 1\)`/);
  });
  test('and no other', () => {
    for (const value of ['range(1, 4 + 1)', 'range(0, 4)', 'range(1, count(all))']) assert.equal(notes(value), '');
  });
});

describe('a form field in the address', () => {
  const program = (path: string, api = '/events/{event}/book') => `type Ev
  id: Id
  name: Text

table events: Ev

api GET /events
  allow anyone
  return events

api POST ${api}
  allow anyone
  input email: Email
  load e: Ev = ${api.includes('{id}') ? 'id' : 'event'}

screen Home
  data events: [Ev] = GET /events
  form "Book" -> POST ${path}
    field event: Id "Event" from e in events: e.name required
    field email: Email "Email" required
`;
  test('is not sent in the body as well', () => {
    for (const source of [program('/events/{event}/book'), program('/events/{event}/book', '/events/{id}/book')]) {
      const result = clean(source);
      const screen = result.files.get('Home.tsx')!;
      assert.match(screen, /body: \{\s*email: [^}]*\}/);
      assert.doesNotMatch(screen, /body: \{[^}]*event:/);
      typecheck(new Map([['form', result.files]]));
    }
  });
  test('one that is not in the address is refused with the line that puts it there', () => {
    has(program('/events/1/book'), 'takes no `event`', '`POST /events/{event}/book`');
    has(program('/events/1/book', '/events/{id}/book'), '`POST /events/{event}/book`');
  });
  test('a body written out does not send it either', () => {
    has(program('/events/{event}/book {event: event, email: email}'), 'takes no `event`', 'It takes `input email: Email`', 'take `event` out of the body');
    clean(program('/events/{event}/book {email: email}'));
  });
  test('a field the address has no use for is only said to be unknown', () => {
    for (const path of ['/events/{events.length}/book', '/events/{first(events).id}/book']) {
      const said = errors(`${program(path.replace('{events.length}', '{first(events).id}')).replace('field event: Id "Event" from e in events: e.name required', 'field phone: Text "Phone" required')}`.replace('POST /events/{first(events).id}/book\n    field', 'POST /events/{first(events).id}/book when count(events) > 0\n    field'));
      assert.match(said, /takes no `phone`\. It takes `input email: Email`/);
      assert.doesNotMatch(said, /\{phone\}/);
    }
    has(program('/events/1/book').replace('field event: Id "Event" from e in events: e.name required', 'field phone: Text "Phone" required'), 'takes no `phone`. It takes `input email: Email`.');
    assert.doesNotMatch(errors(program('/events/1/book').replace('field event: Id "Event" from e in events: e.name required', 'field phone: Text "Phone" required')), /\{phone\}/);
  });
  test('a page cannot: it says to send it in the body', () => {
    const result = compile([{ file: 's.lakon', text: 'site "S"\napi POST /events/{event}/book\n  allow anyone\n  input note: Text\npage Home at "/"\n  form "Book" -> POST /events/{event}/book\n    field event: Text "Event" required\n    field note: Text "Note" required\n' }]);
    assert.match(result.diagnostics.map((found) => found.message).join('\n'), /`input event: Text`/);
  });
});

describe('a new item named as its table', () => {
  test('is shown the line with a free name', () => {
    const source = (name: string) => `type ClaimItem\n  id: Id\n  n: Number\n\ntable claimItems: ClaimItem\n\napi POST /c\n  allow anyone\n  add ${name}: ClaimItem = {n: 1}\n`;
    has(source('claimItems'), '`add item: ClaimItem = {n: 1}`');
    assert.equal(built(source('claimItems')).diagnostics.length, 1);
    clean(source('item'));
  });
});
