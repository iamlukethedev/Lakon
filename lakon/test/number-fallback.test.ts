import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clean, one, serving } from './behaviour-support.ts';
import { typecheck } from './support.ts';

test('a displayed number with a text fallback still uses number formatting, including zero', async () => {
  const source = String.raw`api POST /show
  allow anyone
  input hardness: Number?
  input stage: onRoute | delivered?
  return {line: "Water: {hardness ?? \"Not recorded\"}", stage: stage ?? "No status", amount: hardness ?? 10}
`;
  await serving('shown', source, async (call) => {
    for (const [hardness, shown] of [[null, 'Not recorded'], [0, '0'], [0.1 + 0.2, '0.3']] as const) {
      const stage = hardness === null ? null : 'onRoute';
      assert.deepEqual(await call('POST', '/show', { hardness, stage }), {
        status: 200, body: { line: 'Water: ' + shown, stage: stage ? 'On route' : 'No status', amount: hardness ?? 10 },
      });
    }
  });
});

test('screen text can display a number or a message directly and inside a sentence', () => {
  const { files } = clean(String.raw`type Shade
  hardness: Number?

screen Sample
  data shade: Shade = GET /shade
  text shade.hardness ?? "Not recorded"
  text "Water: {shade.hardness ?? \"Not recorded\"}"
`);
  assert.equal(files.get('Sample.tsx')!.match(/lift\(shade\.hardness, number\)/g)?.length, 2);
  typecheck(new Map([['number-fallback', files]]));
});

test('number and text are still distinct outside a displayed fallback', () => {
  one('screen Main\n  state n: Number? = none\n  let mixed = n ?? "Missing" #!\n  text mixed\n', 'type-mismatch', /Both sides/);
  one('screen Main\n  state n: Number? = none\n  text (n ?? "Missing") * 2 #!\n', 'type-mismatch', /Both sides/);
  one('screen Main\n  state n: Number? = none\n  text n ?? false #!\n', 'type-mismatch', /Both sides/);
});

test('a missing day or time can show a message without changing how a present date appears', async () => {
  const source = String.raw`api POST /visit
  allow anyone
  input day: Date?
  input arrival: DateTime?
  return {normal: "{day} {arrival}", display: "{day ?? \"Unknown\"} {arrival ?? \"Pending\"}"}
`;
  await serving('dates', source, async call => {
    const empty = await call('POST', '/visit', {});
    assert.equal(empty.body.display, 'Unknown Pending');
    const full = await call('POST', '/visit', { day: '2027-01-02', arrival: '2027-01-02T09:13:00Z' });
    assert.match(full.body.normal, /2027/);
    assert.equal(full.body.display, full.body.normal);
  });
  const screen = String.raw`screen Main
  state visit: Date? = none
  state arrival: DateTime? = none
  text visit ?? "Unknown"
  text "Arrival {arrival ?? \"Pending\"}"
`;
  typecheck(new Map([['dateFallback', clean(screen).files]]));
  one('screen Main\n  state d: Date? = none\n  let mixed = d ?? "Missing" #!\n  text mixed\n', 'type-mismatch', /Both sides/);
});

test('a display can spell out a missing-value fallback in either order', async () => {
  const source = String.raw`api POST /display
  allow anyone
  input n: Number?
  input d: Date?
  return {n: "{n if n != none else \"Unknown\"}", d: "{\"Missing\" if none == d else d}", date: "{d ?? \"Missing\"}"}
`;
  await serving('conditionalDisplay', source, async call => {
    for (const n of [null, 0, 0.1 + 0.2]) {
      const result = await call('POST','/display',{n, d: n === null ? null : '2031-04-05'});
      assert.equal(result.status, 200);
      assert.equal(result.body.n, n === null ? 'Unknown' : n === 0 ? '0' : '0.3');
      assert.equal(result.body.d, result.body.date);
    }
  });
  const screen = `type Record
  value: Number?
screen Main
  data entry: Record = GET /entry
  text entry.value if entry.value != none else "Missing"
`;
  typecheck(new Map([['guardedDisplay', clean(screen).files]]));
  one('screen Main\n  state n: Number? = none\n  let mixed = n if n != none else "Unknown" #!\n  text mixed\n', 'type-mismatch', /One side/);
  one('screen Main\n  state n: Number? = none\n  text 4 if n != none else "Unknown" #!\n', 'type-mismatch', /One side/);
});

test('joining page numbers preserves order, duplicates, zero and ordinary number formatting', async () => {
  const source = `api POST /pages
  allow anyone
  input pages: [Number]?
  return {line: join(pages, " "), defaults: join([1, 2], " ")}
`;
  await serving('joinedNumbers', source, async call => {
    for (const pages of [null, [], [3, 0, 3, 0.1 + 0.2]]) {
      assert.deepEqual(await call('POST','/pages',{pages}), {
        status: 200, body: {line: pages?.length ? '3 0 3 0.3' : '', defaults: '1 2'},
      });
    }
  });
  const screen = `screen Main
  state pages: [Number] = [1, 2]
  text join(pages, " ")
  text join(p in pages: p + 1, ", ")
`;
  typecheck(new Map([['joinedNumbers', clean(screen).files]]));
});

test('joining numbers still requires an explicit decision about missing items', () => {
  one('screen Main\n  data pages: [Number?] = GET /pages\n  text join(pages, ", ") #!\n', 'type-mismatch', /A number may be missing/);
});
