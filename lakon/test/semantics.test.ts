// Runs the TypeScript the compiler writes for expressions, with the runtime's real helpers.
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';

import * as pure from '../../app/src/lakon/pure.ts';
import { formatDate, formatMoney, formatPercent } from '../../app/src/ui/format.ts';
import { compile } from '../src/compile.ts';

const helpers = {
  ...pure,
  money: pure.blankable(formatMoney),
  percent: pure.blankable(formatPercent),
  date: pure.blankable(formatDate),
};

const TYPES = `type R
  id: Id
  name: Text
  note: Text?
  score: Number?
  price: Money
  qty: Number
  due: Date
  at: DateTime
  state: pending | onRoute | done
`;

/** Evaluates Lakon `let` lines over loaded records, returning each by name. */
function evaluate(rows: object[], lets: Record<string, string>): Record<string, unknown> {
  // Prefixed so a short name never meets one the generated code already uses.
  const lines = Object.entries(lets).map(([name, expression]) => `  let v_${name} = ${expression}`);
  const source = `${TYPES}screen S\n  data rows: [R] = GET /r\n${lines.join('\n')}\n  text "x"\n`;
  const { diagnostics, files } = compile([{ file: 's.lakon', text: source }]);
  assert.deepEqual(diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`), []);
  const emitted = files.get('S.tsx')!.split('\n').filter((line) => /^\s*const \w+ = .*;$/.test(line) && !line.includes('screenData'));
  const code = stripTypeScriptTypes(`function run() {\n${emitted.join('\n')}\nreturn { ${Object.keys(lets).map((name) => `${name}: v_${name}`).join(', ')} };\n}`);
  const names = [...Object.keys(helpers), 'rows'];
  return new Function(...names, `${code}\nreturn run();`)(...Object.values(helpers), rows) as Record<string, unknown>;
}

const local = (days: number, hour: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(hour, 0, 0, 0);
  return date;
};
const isoDay = (date: Date) => pure.day(date.toISOString());

const row = (id: string, more: object = {}) => ({
  id,
  name: id,
  price: 2,
  qty: 3,
  due: isoDay(local(0, 12)),
  at: local(0, 12).toISOString(),
  state: 'pending',
  ...more,
});

test('precedence follows the spec', () => {
  const result = evaluate([], {
    a: '1 + 2 * 3',
    b: '(1 + 2) * 3',
    c: '10 - 4 - 3',
    d: '8 / (4 / 2)',
    e: 'not 1 > 2 and true',
    f: 'true or false and false',
    g: 'not (true and false) or false',
    h: '1 if false else 2 if false else 3',
    i: '2 * 3 as money',
    j: '(0.5 if true else 0.94) as percent',
    k: '-(2 + 1) * 2',
  });
  assert.deepEqual(result, { a: 7, b: 9, c: 3, d: 4, e: true, f: true, g: true, h: 3, i: '£6.00', j: '50%', k: -6 });
});

test('membership, contains and queries', () => {
  const rows = [row('a', { state: 'onRoute', name: 'Acme Ltd' }), row('b', { state: 'done' }), row('c')];
  const result = evaluate(rows, {
    active: 'count(r in rows where r.state in [pending, onRoute])',
    found: 'count(r in rows where r.name contains "ACME")',
    two: '2 in [1, 2]',
    total: 'sum(r in rows: r.price * r.qty)',
    empty: 'sum(r in rows where r.qty > 100: r.price)',
  });
  assert.deepEqual(result, { active: 2, found: 1, two: true, total: 18, empty: 0 });
});

test('sorting: text by locale, numbers by value, none last both ways, data untouched', () => {
  const rows = [row('b', { score: 2, name: 'beta' }), row('n', { name: 'Zed' }), row('a', { score: 10, name: 'alpha', state: 'done' })];
  const before = rows.map((r) => r.id);
  const result = evaluate(rows, {
    up: 'r in rows sort r.score',
    down: 'r in rows sort r.score desc',
    named: 'r in rows sort r.name',
    staged: 'r in rows sort r.state desc',
  });
  const ids = (value: unknown) => (value as { id: string }[]).map((r) => r.id);
  assert.deepEqual(ids(result.up), ['b', 'a', 'n']);
  assert.deepEqual(ids(result.down), ['a', 'b', 'n']);
  assert.deepEqual(ids(result.named), ['a', 'b', 'n']);
  assert.deepEqual(ids(result.staged), ['a', 'b', 'n']);
  assert.deepEqual(rows.map((r) => r.id), before);
});

test('dates in a time zone far from UTC', () => {
  assert.equal(process.env.TZ, 'Pacific/Auckland');
  // 01:00 today in Auckland is yesterday in UTC.
  const rows = [
    row('early', { at: local(0, 1).toISOString(), due: isoDay(local(0, 1)) }),
    row('yesterday', { at: local(-1, 23).toISOString(), due: isoDay(local(-1, 23)) }),
    row('tomorrow', { at: local(1, 1).toISOString(), due: isoDay(local(1, 1)) }),
  ];
  const result = evaluate(rows, {
    dueToday: 'r in rows where r.due == today',
    overdue: 'r in rows where r.due < today',
    past: 'count(r in rows where r.at < now)',
    order: 'r in rows sort r.at',
    listed: 'count(r in rows where r.due in [today])',
  });
  const ids = (value: unknown) => (value as { id: string }[]).map((r) => r.id);
  assert.deepEqual(ids(result.dueToday), ['early']);
  assert.deepEqual(ids(result.overdue), ['yesterday']);
  assert.deepEqual(ids(result.order), ['yesterday', 'early', 'tomorrow']);
  assert.equal(result.past, new Date().getHours() >= 1 ? 2 : 1);
  assert.equal(result.listed, 1);
});

test('none: null and missing are the same, and showing it shows nothing', () => {
  const rows = [row('a'), row('b', { note: null }), row('c', { note: 'hi', score: 0 })];
  const result = evaluate(rows, {
    missing: 'count(r in rows where r.note == none)',
    present: 'count(r in rows where r.note != none and r.note contains "h")',
    scored: 'sum(r in rows where r.score != none: r.score + 1)',
    matched: 'sum(r in rows where r.note == none or r.note contains "h": 1)',
    shown: '"[{sum(r in rows: r.qty)}|{none}]"',
  });
  assert.deepEqual(result, { missing: 2, present: 1, scored: 1, matched: 3, shown: '[9|]' });
});

test('choices show as words', () => {
  assert.equal(pure.words('onRoute'), 'On route');
  const result = evaluate([row('a', { state: 'onRoute' })], { text: '"{sum(r in rows: 1)} {1 + 2} {"x" if true else "y"}"' });
  assert.equal(result.text, '1 3 x');
});

test('paths are encoded and form values convert', () => {
  assert.equal(pure.path`/a/${'x y/z&?'}?q=${1}`, '/a/x%20y%2Fz%26%3F?q=1');
  assert.equal(pure.toNumber(' '), null);
  assert.equal(pure.toNumber('0'), 0);
  assert.equal(pure.dayOf(pure.toDate('2026-03-01')), '2026-03-01');
  assert.equal(pure.minDay('2026-03-02')(pure.toDate('2026-03-01')), 'Must be 2 Mar 2026 or later');
});

test('a DateTime meets a Date or today by local calendar day', () => {
  // 01:00 today in Auckland is yesterday in UTC.
  const rows = [
    row('early', { at: local(0, 1).toISOString() }),
    row('yesterday', { at: local(-1, 23).toISOString() }),
    row('tomorrow', { at: local(1, 1).toISOString() }),
  ];
  const result = evaluate(rows, {
    same: 'r in rows where r.at == today',
    other: 'count(r in rows where r.at != today)',
    later: 'r in rows where r.at > today',
    listed: 'count(r in rows where r.at in [today])',
    due: 'count(r in rows where r.at <= r.due)',
  });
  const ids = (value: unknown) => (value as { id: string }[]).map((r) => r.id);
  assert.deepEqual(ids(result.same), ['early']);
  assert.deepEqual(ids(result.later), ['tomorrow']);
  assert.equal(result.other, 2);
  assert.equal(result.listed, 1);
  assert.equal(result.due, 2);
});

test('computed numbers show without float noise, and dividing by zero gives 0', () => {
  const result = evaluate([], { rate: '0.1 + 0.2', text: '"{v_rate} {1 / 0}"' });
  assert.equal(result.text, '0.3 0');
});

test('list equality compares scalar values in order, including duplicates', () => {
  const result = evaluate([row('A'), row('A'), row('B')], {
    same: '(r in rows: r.name) == ["A", "A", "B"]',
    order: '(r in rows: r.name) == ["A", "B", "A"]',
    length: '(r in rows: r.name) != ["A", "B"]',
    choices: '(r in rows: r.state) == (r in rows: r.state)',
  });
  assert.deepEqual(result, { same: true, order: false, length: true, choices: true });
});

test('a text fallback for an optional choice displays its label only when present', () => {
  for (const [items, expected] of [[[], 'No status'], [[row('A', { state: 'onRoute' })], 'On route']] as const) {
    assert.equal(evaluate([...items], { label: 'first(r in rows: r.state) ?? "No status"' }).label, expected);
  }
});

test('an optional choice on a form keeps the final choice label separate from the field label', () => {
  const text = `screen Poll
  form "Vote" -> POST /vote
    field answer: inFavour "Yes" | against "No"? "Your answer"
`;
  const result = compile([{ file: 'vote.lakon', text }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.files.get('Poll.tsx')!, /Your answer/);
  assert.ok([...result.files.values()].some((source) => source.includes('No') && source.includes('against')));
});

test('a toast can show a value directly and continue the action', () => {
  const text = `screen Inbox
  state reply: Text = "Saved"
  button "Show" -> toast reply then set reply = "Done"
`;
  const result = compile([{ file: 'inbox.lakon', text }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.files.get('Inbox.tsx')!, /toast\(reply\)/);
});

test('a condition can select how many hours to add or subtract', () => {
  for (const [items, hours] of [[[], 24], [[row('A')], 1]] as const) {
    const result = evaluate([...items], {
      forward: 'hours(today, today + (1h if any(r in rows) else 24h))',
      backward: 'hours(today - (1h if any(r in rows) else 24h), today)',
    });
    assert.deepEqual(result, { forward: hours, backward: hours });
  }
});

test('square roots support distances, zero, negative arguments and missing numbers', () => {
  assert.deepEqual(evaluate([], {
    distance: 'sqrt(3 * 3 + 4 * 4)', fraction: 'sqrt(0.25)', zero: 'sqrt(0)',
    negative: 'sqrt(-1)', absent: 'sqrt(avg(r in rows: r.qty))',
  }), { distance: 5, fraction: 0.5, zero: 0, negative: 0, absent: null });
});

test('interpolated lists allow filters, sorting and projection while bare in stays a question', () => {
  const result = evaluate([row('B'), row('A'), row('C')], {
    picked: '"Names: {r in rows where r.name != \"C\" sort r.name: r.name}"',
    key: '"A"',
    check: '"Found: {v_key in [\"A\", \"B\"]}"',
  });
  assert.equal(result.picked, 'Names: A, B');
  assert.equal(result.check, 'Found: Yes');
});

test('whole cents can weight a share before division and final rounding', () => {
  const amounts = [row('A', { price: 1.11 }), row('B', { price: 2.22 })];
  assert.deepEqual(evaluate(amounts, {
    total: 'sum(r in rows: r.price)',
    pool: 'round(v_total * 50)',
    shares: 'r in rows: floor(round(r.price * 100) * v_pool / round(v_total * 100))',
    left: 'v_pool - sum(x in v_shares: x)',
  }), { total: 3.33, pool: 167, shares: [55, 111], left: 1 });
});

test('conditional calculations can select a declared choice and include an unassigned slot', () => {
  const plan = {
    status: 'pending if count(rows) == 0 else (onRoute if count(rows) == 1 else done)',
    slots: '[r in rows: {assigned: r.id}] if count(rows) > 0 else [{assigned: none}]',
    assigned: 'count(slot in v_slots where slot.assigned != none)',
  };
  assert.deepEqual(evaluate([], plan), { status: 'pending', slots: [{ assigned: null }], assigned: 0 });
  assert.deepEqual(evaluate([row('a')], plan), { status: 'onRoute', slots: [{ assigned: 'a' }], assigned: 1 });
});

test('an optional whole quantity uses the same checks on either side of whole', () => {
  const source = 'type Entry\n  id: Id\n  qty: Number whole?\ntable entries: Entry\napi GET /entries\n  allow anyone\n  input minimum: Number whole?\n  return entries\n';
  const make = (text: string) => compile([{ file: 'qty.lakon', text }]);
  const usual = make(source.replaceAll('Number whole?', 'Number? whole'));
  const alternate = make(source);
  assert.deepEqual(usual.diagnostics, []);
  assert.deepEqual(alternate.diagnostics, []);
  assert.deepEqual(alternate.server, usual.server);
});

test('scheduling compares numeric priorities by the first difference, then length', () => {
  assert.deepEqual(evaluate([], {
    earlier: '[2, 9] < [10, 0]', equal: '[3, 7] >= [3, 7]', prefix: '[2] < [2, 0]',
    later: '[3, 5] > [3, 9]', same: '[4, 2] <= [4, 2]',
  }), { earlier: true, equal: true, prefix: true, later: false, same: true });
});

test('a grouped candidate list can be projected inside a schedule', () => {
  assert.deepEqual(evaluate([row('a'), row('b')], {
    pairs: 'flat(r in rows: (s in rows where s.id != r.id): "{r.name}-{s.name}")',
  }), { pairs: ['a-b', 'b-a'] });
});

test('aggregate optional observations without counting missing values as zero', () => {
  const expressions = {
    mean: 'avg(r in rows: r.score)', low: 'min(r in rows: r.score)', high: 'max(r in rows: r.score)',
    guarded: '0 if count(rows) == 0 else avg(r in rows: r.score)',
  };
  assert.deepEqual(evaluate([row('a', { score: null })], expressions), { mean: null, low: null, high: null, guarded: null });
  assert.deepEqual(evaluate([row('a', { score: 0 }), row('b', { score: null }), row('c', { score: 10 })], expressions),
    { mean: 5, low: 0, high: 10, guarded: 5 });
});

test('a question mark separates the field label even without a custom final option label', () => {
  const text = `screen Poll
  form "Vote" -> POST /vote
    field answer: inFavour "Yes" | against? "Your answer"
`;
  const result = compile([{ file: 'vote.lakon', text }]);
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.files.get('Poll.tsx')!, /Your answer/);
  assert.match(result.files.get('choice-labels.ts')!, /'inFavour': 'Yes'/);
  assert.doesNotMatch(result.files.get('choice-labels.ts')!, /Your answer/);
});

test('known icon names can follow labels, preserving warning as a style and refresh as an action', () => {
  const text = `screen Dashboard
  section "Today" calendar
    badge "Open" check success
    badge "Later" clock warning
    stat "Items" 4 box
    button "Update" refresh quiet -> refresh
`;
  const read = (text: string) => compile([{ file: 'icons.lakon', text }]);
  const result = read(text);
  assert.deepEqual(result.diagnostics, []);
  const explicit = read(text.replace(/ (calendar|clock|check|box|refresh)(?= |\n)/g, ' icon $1').replace('-> icon refresh', '-> refresh'));
  assert.deepEqual(explicit.diagnostics, []);
  assert.equal(result.files.get('Dashboard.tsx'), explicit.files.get('Dashboard.tsx'));
  for (const line of ['badge "A" check icon book','text "A" check','badge "A" mythic']) {
    assert.ok(read('screen Dashboard\n  ' + line + '\n').diagnostics.length, line);
  }
});

test('a calculated choice may start or end with none without losing the choice words', () => {
  const plan = {
    forward: 'pending if count(rows) > 1 else (onRoute if count(rows) == 1 else none)',
    backward: 'none if count(rows) == 0 else (done if count(rows) == 1 else pending)',
  };
  assert.deepEqual(evaluate([], plan), { forward: null, backward: null });
  assert.deepEqual(evaluate([row('a')], plan), { forward: 'onRoute', backward: 'done' });
  assert.deepEqual(evaluate([row('a'), row('b')], plan), { forward: 'pending', backward: 'pending' });
});

test('two lists of calendar days must match in order', () => {
  const dates = [row('B', { due: '2027-01-02' }), row('A', { due: '2027-01-01' })];
  const result = evaluate(dates, {
    same: '(r in rows sort r.due: r.due) == (r in rows sort r.name: r.due)',
    changed: '(r in rows: r.due) != (r in rows sort r.due: r.due)',
  });
  assert.deepEqual(result, { same: true, changed: true });
});

test('a parenthesised membership test in a filter reads the outer item', () => {
  const toggled = evaluate([], {
    add: 'n in range(1, 4) where (n in [1, 3]) != (n == 2)',
    remove: 'n in range(1, 4) where (n in [1, 3]) != (n == 3)',
  });
  assert.deepEqual(toggled, { add: [1, 2, 3], remove: [1] });
});

test('parentheses keep membership by record id, even on distinct objects', () => {
  const items = [row('A'), row('A'), row('B')];
  const result = evaluate(items, {
    matches: 'count(r in rows where (r in [first(rows)]) == true)',
  });
  assert.deepEqual(result, { matches: 2 });
});

test('ordered list comparisons preserve absent values and distinguish zero and empty text', () => {
  const rows = [row('A', { score: 0, note: '' }), row('B'), row('C', { score: null, note: null })];
  const result = evaluate(rows, {
    same: '(r in rows: r.note) == (r in rows: r.note ?? none)',
    required: '(r in rows: r.score) == [0, 0, 0]',
    reverse: '["", "", ""] != (r in rows: r.note)',
    ordered: '(r in rows: r.score) == (r in rows sort r.name desc: r.score)',
    filled: '(r in rows where r.name == "A": r.score) == [0]',
  });
  assert.deepEqual(result, { same: true, required: false, reverse: true, ordered: false, filled: true });
  assert.equal(pure.eq([null, undefined], [undefined, null]), true);
  assert.equal(pure.eq([null], []), false);
});

test('an optional list item does not permit a different kind of value or numeric ordering', () => {
  for (const expr of ['(r in rows: r.score) == ["1"]', '(r in rows: r.note) == [1]', '(r in rows: r.score) < [1]']) {
    const text = TYPES + `screen S\n  data rows: [R] = GET /r\n  let compared = ${expr}\n  text "Here"\n`;
    const result = compile([{ file: 's.lakon', text }]);
    assert.ok(result.diagnostics.some(d => d.code === 'type-mismatch'), expr);
  }
});
