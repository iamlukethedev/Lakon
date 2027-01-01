import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found, serving, scratch } from './behaviour-support.ts';
import { typecheck } from './support.ts';
import { typecheckServers } from './server-support.ts';

test('a numeric list can be measured directly, with the same empty and missing rules', async () => {
  const source = `app "Values"
  home Main
screen Main
  state selected: [Number] = []
  text "Lowest: {min(selected)}"
api POST /measure
  allow anyone
  input values: [Number]?
  let kept = x in (values ?? []) where x >= 0
  return {total: sum(values), mean: avg(values), low: min(kept), high: max(kept), top: max(2, 3)}
`;
  await serving('totals', source, async call => {
    assert.deepEqual((await call('POST', '/measure', {values: [-2, 0, 5]})).body, {total: 3, mean: 1, low: 0, high: 5, top: 3});
    for (const body of [{}, {values: []}]) {
      assert.deepEqual((await call('POST', '/measure', body)).body, {total: 0, mean: null, low: null, high: null, top: 3});
    }
  });
  assert.ok(found(source.replace('sum(values)', 'sum(2)')).length);
  typecheck(new Map([['totals', clean(source).files]]));
});

test('number list sort keys compare numeric positions, prefixes and ties in order', async () => {
  const source = `app "Tree"
  home Tree
type Branch
  name: Text
  path: [Number]
screen Tree
  data nodes = GET /tree
  list n in nodes sort n.path, n.name
    text n.name
api GET /tree
  allow anyone
  let nodes = [{name: "c", path: [1, 10]}, {name: "b", path: [1, 2]}, {name: "a", path: [1, 2]}, {name: "root", path: [1]}]
  return n in nodes sort n.path, n.name
`;
  await serving('paths', source, async call => {
    assert.deepEqual((await call('GET','/tree')).body.map((r: {name: string}) => r.name), ['root','a','b','c']);
  });
  typecheck(new Map([['paths', clean(source).files]]));
});

test('a filtered list retains its item name in a direct reply as well as a reply field', async () => {
  const source = `api GET /rows
  allow anyone
  let active = x in [3, 1, 2] where x > 1 sort x
  return active: {n: x, twice: x * 2}
`;
  await serving('projected', source, async call => {
    assert.deepEqual((await call('GET', '/rows')).body, [{n: 2, twice: 4}, {n: 3, twice: 6}]);
  });
  assert.match(found(source.replace('n: x', 'n: unknown')).join('\n'), /unknown/);
});

test('a filtered list keeps its original item name in a second let', async () => {
  const source = `api GET /scores
  allow anyone
  let scores = s in [2, 1, 4] where s > 1 sort s desc
  let ranked = scores: {original: s, points: s * 3}
  return ranked
`;
  await serving('mappedLet',source,async call => {
    assert.deepEqual((await call('GET','/scores')).body,[{original:4,points:12},{original:2,points:6}]);
  });
  assert.match(found(source.replace('points: s', 'points: unknown')).join('\n'),/unknown/);
  assert.match(found(source.replace('scores: {','ranked: {')).join('\n'),/syntax/);
});

test('aggregates reuse the filtered item and respect sort and limit', async () => {
  const source = `api GET /totals
  allow anyone
  let recent = s in [{n: 6}, {n: 3}, {n: 8}] sort s.n desc limit 2
  let mean = avg(recent: s.n)
  return {mean: mean, low: min(recent: s.n), high: max(recent: s.n), twice: sum(recent: s.n * 2)}
`;
  await serving('namedTotals', source, async call => {
    assert.deepEqual((await call('GET', '/totals')).body, {mean: 7, low: 6, high: 8, twice: 28});
  });
  assert.match(found(source.replace('avg(recent: s.n)', 'avg(recent: other.n)')).join('\n'), /unknown-name/);
  assert.match(found(source.replace('avg(recent:', 'avg(unknown:')).join('\n'), /syntax/);
});

test('any of a named list checks for at least one item, also with a missing list', async () => {
  const source = `api POST /stock
  allow anyone
  input levels: [Number]?
  let positive = n in levels where n > 0
  return {hasRows: any(levels), aboveZero: any(positive), direct: any(n in levels where n > 0)}
`;
  await serving('anyList', source, async call => {
    for (const data of [{}, {levels: []}]) {
      assert.deepEqual((await call('POST', '/stock', data)).body, {hasRows: false, aboveZero: false, direct: false});
    }
    assert.deepEqual((await call('POST', '/stock', {levels:[0]})).body, {hasRows: true, aboveZero: false, direct: false});
    assert.deepEqual((await call('POST', '/stock', {levels:[1]})).body, {hasRows: true, aboveZero: true, direct: true});
  });
  assert.match(found(source.replace('any(levels)', 'any(1)')).join('\n'), /type-mismatch/);
});

test('counting an immutable list establishes a named average only for required observations', async () => {
  const source = `app "Samples"
  home Main
screen Main
  text "Samples"
api POST /measure
  allow anyone
  input values: [Number]
  let kept = x in values where x >= 0
  let mean = avg(v in kept: v)
  return {high: count(kept) >= 2 and mean > 10}
`;
  clean(source);
  await serving('countedMean', source, async call => {
    for (const [values, high] of [[[], false], [[14], false], [[8, 14], true], [[7, 13], false]]) {
      assert.deepEqual((await call('POST', '/measure', { values })).body, { high });
    }
  });
  for (const bad of [
    source.replace('v in kept: v', 'v in kept: v if v > 5 else none'),
    source.replace('v in kept: v', 'v in kept where v > 5: v'),
    source.replace('count(kept)', 'count(values)'),
    source.replace('avg(v in kept: v)', 'avg(v in kept: v) when count(kept) > 10'),
  ]) assert.match(found(bad).join('\n'), /maybe-none/);
});

test('sum and average accept numeric lists stored in a record', async () => {
  const source = `app "Groups"
  home Main
type Group
  values: [Number]
screen Main
  data group: Group = GET /group
  text "Total {sum(group.values)}, average {avg(group.values) ?? 0}"
api GET /group
  allow anyone
  return {values: [1, 2]}
api POST /measure
  allow anyone
  input groups: [Group]
  return g in groups: {total: sum(g.values), mean: avg(g.values)}
`;
  await serving('groupTotals', source, async call => {
    const response = await call('POST', '/measure', {groups: [{values: [2, -1, 5]}, {values: []}]});
    assert.deepEqual(response.body, [{total: 6, mean: 2}, {total: 0, mean: null}]);
  });
  assert.match(found(source.replace('sum(g.values)', 'sum(groups.values)')).join(), /sum\(x in groups: x.values\)/);
  typecheck(new Map([['groupTotals', clean(source).files]]));
});

test('a fixed inclusive range with a whole number supplies a first value and required measurements', async () => {
  const source = `app "Measurements"
  home Main
screen Main
  state peak: Number = max(k in range(0, 6): 10 + k)
  text peak
api GET /values
  allow anyone
  let high = max(k in range(0, 6): 10 + k)
  let average = avg(k in range(2, 2): k)
  let start = first(range(1.5, 2.2))
  require high > 0 and average > 0 and start > 0 else "Empty"
  return {high: high, average: average, start: start}
`;
  await serving('bounded', source, async call => {
    assert.deepEqual((await call('GET', '/values')).body, {high: 16, average: 2, start: 2});
  });
  typecheck(new Map([['bounded', clean(source).files]]));
});

test('ranges without a guaranteed observation still require a missing-value check', () => {
  for (const value of [
    'min(k in range(5, 2): k)',
    'first(range(1.1, 1.9))',
    'max(k in range(0, 4) where k > 7: k)',
    'first(k in range(1, 2) limit 0)',
    'avg(k in range(1, 2): k if k > 3 else none)',
    'max(k in range(1, n): k)',
  ]) {
    const source = `api POST /measure
  allow anyone
  input n: Number
  let v = ${value}
  require v > 0 else "Empty"
  return v
`;
    assert.match(found(source).join(), /maybe-none/, value);
  }
});

test('a nested projection keeps each filtered list’s own item and outer scope', async () => {
  const source = `api GET /pairs
  allow anyone
  let teams = t in [2, 1] sort t
  let rounds = r in [4, 3, 2] where r > 2
  let pairs = teams: {team: t, entries: rounds: {round: r, score: t * r}}
  return pairs
`;
  await serving('nested-pairs', source, async call => {
    assert.deepEqual((await call('GET', '/pairs')).body, [
      {team: 1, entries: [{round: 4, score: 4}, {round: 3, score: 3}]},
      {team: 2, entries: [{round: 4, score: 8}, {round: 3, score: 6}]},
    ]);
  });
  assert.match(found(source.replace('entries: rounds:', 'entries: missing:')).join(), /syntax/);
});

test('a filtered scalar aggregate measures the items left by sorting and limiting', async () => {
  const source = `api GET /values
  allow anyone
  let days = dates(today, today + 7d)
  let last = max(d in days where d != today + 1d sort d limit 3)
  return {last: last == today + 3d, missing: min(d in days where d < today), total: sum(n in [9, 2, 5] sort n limit 2), mean: avg(n in [1, 2, 3] where n > 1)}
`;
  await serving('scalar-query', source, async call => {
    assert.deepEqual((await call('GET', '/values')).body, { last: true, missing: null, total: 7, mean: 2.5 });
  });
  assert.match(found(source.replace('sum(n in [9, 2, 5] sort n limit 2)', 'sum(n in days)')).join(), /type-mismatch/);
});

test('a retained list item can project one field into a second list', async () => {
  const source = `api GET /points
  allow anyone
  let kept = p in [{n: 1}, {n: 2}, {n: 3}] where p.n > 1 sort p.n desc
  let points = kept: p.n
  return {numbers: points, twice: kept: p.n * 2}
`;
  await serving('retained-values', source, async call => {
    assert.deepEqual((await call('GET', '/points')).body, { numbers: [3, 2], twice: [6, 4] });
  });
});

test('a nonempty list literal of present values has a first item and measurable extremes', async () => {
  const source = `api POST /spread
  allow anyone
  input n: Number
  let high = max([0, n, 5])
  let low = min([0, n, 5])
  let average = avg([0, n, 5])
  let start = first([n, 0])
  require high >= low and start <= high and average <= high else "Outside"
  return {spread: high - low, average: average, start: start}
`;
  await serving('literal-list', source, async call => {
    assert.deepEqual((await call('POST', '/spread', {n: -2})).body, {spread: 7, average: 1, start: -2});
  });
  for (const expr of ['max(x in [n] where x > 0: x)', 'first(x in [n] limit 0)', 'max([n if n > 0 else none])']) {
    assert.match(found(source.replace('max([0, n, 5])', expr)).join(), /maybe-none/, expr);
  }
});

test('Unicode code points give case-sensitive sort keys on screen and server', async () => {
  const source = `app "Index"
  home Main
screen Main
  data labels = GET /labels
  list label in labels sort codepoints(label)
    text label
api GET /labels
  allow anyone
  let labels = ["a", "Ω", "Γ", "Zz", "Z", "😀", "Ｚ"]
  return label in labels sort codepoints(label)
api POST /codes
  allow anyone
  input label: Text?
  return codepoints(label)
`;
  await serving('codes', source, async call => {
    assert.deepEqual((await call('GET', '/labels')).body, ['Z', 'Zz', 'a', 'Γ', 'Ω', 'Ｚ', '😀']);
    assert.deepEqual((await call('POST', '/codes', {label: 'a😀'})).body, [97, 128512]);
    assert.deepEqual((await call('POST', '/codes', {})).body, []);
  });
  assert.match(found(source.replace('return codepoints(label)', 'return codepoints(1)')).join('\n'), /codepoints.*text/);
  typecheck(new Map([['codes', clean(source).files]]));
});

test('a nonempty snapshot still has observations after removing duplicates', async () => {
  const source = `api POST /groups
  allow anyone
  input sizes: [Number]
  let kept = size in sizes where size > 0
  let distinct = unique(kept)
  let biggest = max(s in distinct: s)
  return {large: count(kept) >= 2 and biggest > 10}
`;
  await serving('distinct-groups', source, async call => {
    for (const [sizes, large] of [[[], false], [[-1, 0], false], [[11], false], [[11, 11], true], [[10, 4], false]]) {
      assert.deepEqual((await call('POST', '/groups', { sizes })).body, { large });
    }
  });
  for (const bad of [
    source.replace('unique(kept)', 'unique(n in kept where n > 30)'),
    source.replace('s in distinct: s', 's in distinct limit 0: s'),
    source.replace('s in distinct: s', 's in distinct: s if s > 30 else none'),
    source.replace('count(kept)', 'count(sizes)'),
  ]) assert.match(found(bad).join(), /maybe-none/);
});

test('counting nonmissing measurements proves an aggregate exists even if the first reading is missing', async () => {
  const app = `api POST /range
  allow anyone
  input a: Number?
  input b: Number?
  input c: Number?
  let values = [a,b,c]
  let measured = count(v in values where v != none)
  require measured >= 2 else 400 "Need two readings."
  let difference = max(values) - min(values)
  require difference >= 0 and avg(values) >= min(values) else "Bad range."
  return difference
`;
  await serving('readings', app, async call => {
    assert.equal((await call('POST', '/range', {b: 0, c: 7})).body, 7);
    assert.equal((await call('POST', '/range', {a: -1, b: 2, c: -3})).body, 5);
    assert.equal((await call('POST', '/range', {a: 0})).status, 400);
    assert.equal((await call('POST', '/range', {})).status, 400);
  });
  typecheckServers(scratch, ['readings']);
  clean(app.replace('measured >= 2', 'count(v in values where v != none) > 0'));
  for (const invalid of [
    app.replace('v != none', 'v == none'),
    app.replace('v != none', 'v != none or true'),
    app.replace('measured >= 2', 'measured >= 0'),
    app.replace('max(values)', 'first(values)'),
    app.replace('max(values)', 'max(v in values where v == none: v)'),
    app.replace('let measured', 'let other = [a,b]\n  let measured').replace('max(values)', 'max(other)'),
  ]) assert.match(found(invalid).join(), /maybe-none/);
});

test('displaying a list on an optional first row uses one empty fallback', () => {
  const files = clean(`type Shelf
  id: Id
  titles: [Text]
table shelves: Shelf
api GET /shelves
  allow anyone
  return shelves
screen Library
  data rows = GET /shelves
  text "Books: {first(rows).titles}"
`).files;
  typecheck(new Map([['optional_titles', files]]));
});

test('joining a list with blank slots keeps each missing item optional', async () => {
  const source = `screen Main
  let slots = [none] + [0, 2] + [none, none]
  text count(slots)
api GET /slots
  allow anyone
  let names = ["A", "B"]
  let before = [none, none] + names
  let after = names + [none]
  return {before: before, after: after}
`;
  const files = clean(source).files;
  await serving('slots', source, async call => {
    assert.deepEqual((await call('GET', '/slots')).body, { before: [null, null, 'A', 'B'], after: ['A', 'B', null] });
  });
  typecheck(new Map([['slots', files]]));
  typecheckServers(scratch, ['slots']);
  for (const value of ['[none]', '[none] + [none]', '[none] + [1] + ["wrong"]']) {
    assert.ok(found(`screen Main\n  let slots = ${value}\n  text count(slots)\n`).length, value);
  }
  assert.match(found('screen Main\n  state slots: [Number] = [none] + [1]\n  text count(slots)\n').join('\n'), /bad-assign .*holds \[Number\], not \[Number\?\]/);
});

test('an unselected list gives no loop steps and joins as empty text', async () => {
  const source = `app "Roster"
  home Main
screen Main
  state names: [Text]? = none
  text join(names, ", ")
type Group
  names: [Text]
api POST /roster
  allow anyone
  input groups: [Group]
  let chosen = first(groups)
  collect entries: [Text]
  for n in chosen.names
    append entries = upper(n)
  return {names: join(chosen.names, ", "), entries: entries}
`;
  await serving('empty-roster', source, async call => {
    const roster = (groups: {names: string[]}[]) => call('POST', '/roster', {groups});
    assert.deepEqual((await roster([])).body, {names: '', entries: []});
    assert.deepEqual((await roster([{names: ['b', 'a']}])).body, {names: 'b, a', entries: ['B', 'A']});
  });
  typecheck(new Map([['emptyRoster', clean(source).files]]));
  assert.ok(found(source.replace('names: [Text]\napi', 'names: [Text?]\napi')).some(message => message.includes('A text may be missing')));
});

test('min and max of separate readings skip missing values and keep an absent result optional', async () => {
  const source = `app "Readings"
  home Main
screen Main
  state reading: Number? = none
  let peak = max(reading, 0)
  text "{peak} {min(reading, reading)}"
api POST /measure
  allow anyone
  input a: Number?
  input b: Number?
  let low = min(a, b)
  let high = max(a, b)
  let capped = min(a, b, 10)
  require capped <= 10 else "Too high"
  return {low: low, high: high, capped: capped, size: max(a, 0 - a)}
`;
  await serving('extremes', source, async call => {
    for (const [input, low, high, capped, size] of [
      [{}, null, null, 10, null], [{a: -3}, -3, -3, -3, 3], [{b: 15}, 15, 15, 10, null],
      [{a: 0, b: -1}, -1, 0, -1, 0], [{a: 3, b: 5}, 3, 5, 3, 3],
    ] as const) {
      assert.deepEqual((await call('POST', '/measure', input)).body, {low, high, capped, size});
    }
  });
  typecheckServers(scratch, ['extremes']);
  for (const comparison of ['low <= 10', 'high <= 10', 'a <= b']) {
    assert.match(found(source.replace('capped <= 10', comparison)).join(), /maybe-none/);
  }
  assert.match(found(source.replace('min(a, b)', 'min(a, "x")')).join(), /type-mismatch/);
  typecheck(new Map([['readings', clean(source).files]]));
});

test('explicitly absent readings and dates follow the same aggregate rule', async () => {
  const source = `api POST /highest
  allow anyone
  input day: Date?
  input other: Date?
  let floor = max(none, 0)
  require floor >= 0 else "Negative"
  return {floor: floor, early: min(day, other), late: max(other, day), same: min(day, none)}
`;
  await serving('absent-date', source, async call => {
    const day = '2026-10-01', other = '2026-11-02';
    assert.deepEqual((await call('POST', '/highest', {})).body, {floor: 0, early: null, late: null, same: null});
    assert.deepEqual((await call('POST', '/highest', {day})).body, {floor: 0, early: day, late: day, same: day});
    assert.deepEqual((await call('POST', '/highest', {day, other})).body, {floor: 0, early: day, late: other, same: day});
  });
  typecheckServers(scratch, ['absent-date']);
});
