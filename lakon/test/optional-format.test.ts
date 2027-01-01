import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../src/compile.ts';
import { serving } from './behaviour-support.ts';
import { typecheck } from './support.ts';

test('missing formatted values stay missing until displayed, and midnight is present', async () => {
  const source = `app "Times"
  home Main
screen Main
  data details = GET /times
  text details.day as "DD MMM YYYY"
  text details.start ?? "To be announced"
  text "{details.minutes as "HH:mm"}"
  text (details.minutes as "HH:mm") ?? "Unknown"
api GET /times
  allow anyone
  input minutes: Number?
  input day: Date?
  input status: open | closed?
  let start = minutes as "HH:mm"
  return {day: day, padded: day as "DD MMM YYYY", minutes: minutes, start: start, fallback: start ?? "Unknown", shown: "At {minutes as "HH:mm"}", date: day as "DD/MM/YYYY", stored: day as iso, word: status as word}
`;
  const made = compile([{file: 'app.lakon', text: source}]);
  assert.deepEqual(made.diagnostics, []);
  await serving('missing-format', source, async call => {
    assert.deepEqual((await call('GET', '/times')).body, {
      day: null, padded: null, minutes: null, start: null, fallback: 'Unknown', shown: 'At ', date: null, stored: null, word: null,
    });
    assert.deepEqual((await call('GET', '/times?minutes=0&day=2027-01-02&status=open')).body, {
      day: '2027-01-02', padded: '02 Jan 2027', minutes: 0, start: '00:00', fallback: '00:00', shown: 'At 00:00', date: '02/01/2027', stored: '2027-01-02', word: 'open',
    });
  });
  typecheck(new Map([['times', made.files]]));
});

test('displaying a timestamp uses its local calendar day and keeps an absent timestamp missing', async () => {
  const source = `app "History"
  home Main
screen Main
  data entry = GET /stamp
  text entry.saved as "DD MMM YYYY"
  text now as "MM/YYYY"
api GET /stamp
  allow anyone
  input saved: DateTime?
  return {saved: saved, label: saved as "DD MMM YYYY"}
`;
  const made = compile([{file: 'history.lakon', text: source}]);
  assert.deepEqual(made.diagnostics, []);
  assert.match(made.files.get('Main.tsx')!, /dayAs\(/);
  const saved = new Date(2027, 0, 3, 0, 5).toISOString();
  await serving('timestamp-day', source, async call => {
    assert.deepEqual((await call('GET', '/stamp')).body, { saved: null, label: null });
    assert.deepEqual((await call('GET', '/stamp?saved=' + encodeURIComponent(saved))).body, { saved, label: '03 Jan 2027' });
  });
});

test('a fallback after a format applies to the formatted value including inside a sentence', async () => {
  const source = `app "Departure"
  home Main
screen Main
  data stop = GET /stop
  text stop.minutes as "HH:mm" ?? "--:--"
  text "Leaves {stop.minutes as "HH:mm" ?? "--:--"}"
api GET /stop
  allow anyone
  input minutes: Number?
  input alternative: Number?
  let time = minutes as "HH:mm" ?? alternative as "HH:mm" ?? "--:--"
  return {minutes: minutes, time: time, label: "Leaves {minutes as "HH:mm" ?? "--:--"}", existing: minutes ?? 60 as "HH:mm"}
`;
  await serving('departure', source, async call => {
    assert.deepEqual((await call('GET', '/stop')).body, {minutes: null, time: '--:--', label: 'Leaves --:--', existing: '01:00'});
    assert.equal((await call('GET', '/stop?alternative=75')).body.time, '01:15');
    assert.deepEqual((await call('GET', '/stop?minutes=0&alternative=75')).body, {minutes: 0, time: '00:00', label: 'Leaves 00:00', existing: '00:00'});
  });
  typecheck(new Map([['departure', compile([{file: 'main.lakon', text: source}]).files]]));
});
