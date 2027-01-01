import assert from 'node:assert/strict';
import { test } from 'node:test';
import { found, scratch, serving } from './behaviour-support.ts';
import { typecheckServers } from './server-support.ts';

const source = `api POST /plan
  allow anyone
  input operation: schedule | cancel
  input minutes: Number?
  require minutes != none else "Enter a time." when operation == schedule
  require minutes >= 0 and minutes <= 60 else "Outside opening hours." when operation == schedule
  return {end: minutes + 15 if operation == schedule else 0}
`;

test('a conditional requirement establishes presence only for that request operation', async () => {
  await serving('conditional-input', source, async call => {
    const schedule = (minutes?: number) => call('POST', '/plan', { operation: 'schedule', minutes });
    assert.equal((await schedule()).body.error, 'Enter a time.');
    assert.equal((await schedule(61)).body.error, 'Outside opening hours.');
    assert.deepEqual((await schedule(0)).body, { end: 15 });
    assert.deepEqual((await call('POST', '/plan', { operation: 'cancel' })).body, { end: 0 });
  });
});

test('a different operation, a partial guard or a skipped loop cannot justify a missing value', () => {
  for (const unsafe of [
    source.replace('when operation == schedule', 'when operation == cancel'),
    source.replace('when operation == schedule', 'when operation == schedule and false'),
    source.replace('  require minutes !=', '  for slot in range(1, 0)\n    require minutes !='),
    source.replace('minutes + 15 if operation == schedule else 0', 'minutes > 5'),
  ]) assert.match(found(unsafe).join(), /maybe-none/);
});

const priced = `type Offer
  id: Id
  price: Number?
table offers: Offer
api POST /new
  allow anyone
  input price: Number?
  add offer: Offer = {price: price}
  return offer.id
api POST /buy/{id}
  allow anyone
  input budget: Number?
  load offer: Offer = id
  require offer.price != none else "No price" when budget != none
  require budget >= offer.price else "Over budget" when budget != none
  return {ok: true}
`;
const disjunction = priced.replace('offer.price != none else "No price" when budget != none', 'budget == none or offer.price != none else "No price"')
  .replace('budget >= offer.price else "Over budget" when budget != none', 'budget == none or budget >= offer.price else "Over budget"');

test('a repeated input condition remembers a required price only when the budget is supplied', async () => {
  for (const [i, text] of [priced, disjunction].entries()) {
    await serving('price-' + i, text, async call => {
      const sale = (await call('POST', '/new', { price: 4 })).body;
      const unpriced = (await call('POST', '/new', {})).body;
      assert.equal((await call('POST', '/buy/' + unpriced, {})).body.ok, true);
      assert.equal((await call('POST', '/buy/' + unpriced, { budget: 0 })).body.error, 'No price');
      assert.equal((await call('POST', '/buy/' + sale, { budget: 3 })).body.error, 'Over budget');
      assert.equal((await call('POST', '/buy/' + sale, { budget: 4 })).body.ok, true);
    });
  }
});

test('a different condition, a skipped check or a write through another name cannot guarantee a price', () => {
  for (const unsafe of [
    priced.replace('when budget != none', 'when budget == none'),
    priced.replace('when budget != none', 'when budget != none and false'),
    priced.replace('  require budget', '  load alias: Offer = id\n  set alias.price = none\n  require budget'),
    priced.replace('  require budget', '  for row in offers\n    set row.price = none\n  require budget'),
    disjunction.replace('budget == none or offer.price', 'budget == none or true or offer.price'),
    disjunction.replace('budget == none or budget >=', 'budget != none or 1 >='),
  ]) assert.match(found(unsafe).join(), /maybe-none/);
});

test('a server text binding evaluates each direct draw once and reuses the result', async () => {
  const source = `api GET /ticket
  allow anyone
  let pool = split("ABC", "")
  let code = "T-{random(pool)}{random(pool)}"
  return {ticket: code, copy: code}
`;
  await serving('ticket-code', source, async call => {
    const {ticket, copy} = (await call('GET', '/ticket')).body;
    assert.match(ticket, /^T-[ABC]{2}$/);
    assert.equal(copy, ticket);
  });
  assert.match(found(source.replace('return {ticket: code, copy: code}', 'return "{random(pool)}"')).join(), /Draw once/);
  assert.match(found(source.replace('random(pool)', 'random(pool) ?? "X"')).join(), /Draw once/);
});

test('a direct server draw can use a literal fallback without drawing twice', async () => {
  const source = `api GET /draw
  allow anyone
  let word = random(["red", "blue"]) ?? "empty"
  let n = random(x in [1] where x > 1) ?? 42
  let zero = random([0]) ?? 9
  return {word: word, copy: word, n: n, zero: zero}
`;
  await serving('draw-fallback', source, async call => {
    const {word, copy, n, zero} = (await call('GET', '/draw')).body;
    assert.match(word, /^(red|blue)$/);
    assert.equal(word, copy);
    assert.equal(n, 42);
    assert.equal(zero, 0);
  });
  assert.match(found(source.replace('?? 42', '?? random([42])')).join(), /Draw once/);
});

test('a return object can list its fields on separate lines without losing their locations', async () => {
  const source = `api GET /details
  allow anyone
  return {
    title: "Day #1", # a comment containing }
    groups: n in [1, 2]: {
      number: n,
      label: "Team {n}"
    },
    size: 2
  }
api GET /next
  allow anyone
  return 4
`;
  await serving('wrapped-record', source, async call => {
    assert.deepEqual((await call('GET', '/details')).body, {
      title: 'Day #1', groups: [{number: 1, label: 'Team 1'}, {number: 2, label: 'Team 2'}], size: 2,
    });
    assert.equal((await call('GET', '/next')).body, 4);
  });
  const mistakes = found(source.replace('number: n', 'number: unknown').replace('return 4', 'return absent'));
  assert.match(mistakes.join('\n'), /6 unknown-name.*unknown/);
  assert.match(mistakes.join('\n'), /13 unknown-name.*absent/);
  for (const invalid of [
    source.replace('number: n,', 'number: n'),
    source.replace('    size: 2', '  size: 2'),
    source.replace('    size: 2', '    require false else 403'),
    source.replace('  }\napi', 'api'),
  ]) assert.ok(found(invalid).length);
});

test('a joined server draw runs once per item and keeps a missing source explicit', async () => {
  const source = `api GET /letters
  allow anyone
  let alphabet = split("ABCD", "")
  let token = join(n in range(1, 12): random(alphabet), "")
  let empty = split("", "")
  let fallback = join(n in range(1, 3): (random(empty) ?? "X"), "-")
  return {token: token, copy: token, fallback: fallback}
`;
  await serving('letter-draw', source, async call => {
    const {token, copy, fallback} = (await call('GET', '/letters')).body;
    assert.match(token, /^[A-D]{12}$/);
    assert.equal(token, copy);
    assert.equal(fallback, 'X-X-X');
  });
  for (const changed of ['split("", "")', 'split("  ")']) {
    assert.match(found(source.replace('split("ABCD", "")', changed)).join(), /may be missing/);
  }
  for (const changed of [
    source.replace('let token = join', 'return join'),
    source.replace('random(alphabet)', 'lower(random(alphabet))'),
    source.replace('range(1, 12):', 'range(1, 12) where random(alphabet) == "A":'),
  ]) assert.match(found(changed).join(), /Draw once/);
});

test('set replaces a stored record with all its required fields', async () => {
  const text = `type Measure
  value: Number
  unit: Text
type Sample
  id: Id
  reading: Measure?
table samples: Sample
api POST /new
  allow anyone
  add sample: Sample = {reading: none}
  return sample.id
api POST /save/{id}
  allow anyone
  load sample: Sample = id
  set sample.reading = {value: 5, unit: "cm"}
  return sample.id
api GET /sample/{id}
  allow anyone
  load sample: Sample = id
  return sample
`;
  await serving('replace-record', text, async call => {
    const id = (await call('POST', '/new', {})).body;
    await call('POST', '/save/' + id, {});
    assert.deepEqual((await call('GET', '/sample/' + id)).body.reading, { value: 5, unit: 'cm' });
  });
  for (const value of ['', ', unit: 3', ', unit: "cm", extra: true']) {
    assert.match(found(text.replace(', unit: "cm"', value)).join(), /bad-assign/);
  }
});

test('a stored list can draw once per retained item before it is used twice', async () => {
  const text = `api GET /draw
  allow anyone
  let pool = split("AB", "")
  let picks = n in range(1, 8) where n > 2 sort n desc limit 4: random(pool) ?? "C"
  let token = join(picks, "")
  return {token: token, picks: picks}
`;
  await serving('stored-draw', text, async call => {
    const {token, picks} = (await call('GET', '/draw')).body;
    assert.match(token, /^[AB]{4}$/);
    assert.equal(token, picks.join(''));
  });
  for (const bad of [
    text.replace('n > 2', 'random(pool) == "A"'),
    text.replace('sort n desc', 'sort random(pool)'),
    text.replace('random(pool) ?? "C"', 'lower(random(pool))'),
    text.replace('let picks =', 'return'),
  ]) assert.match(found(bad).join(), /Draw once/);
});

const moving = `api POST /move
  allow anyone
  input operation: book | move | cancel
  input minutes: Number?
  let booking = operation == book
  let moving = operation == move
  let timed = booking or moving
  require minutes != none else "Enter a time." when timed
  require minutes >= 0 else "Too early." when moving
  return {end: minutes + 15 if booking else minutes + 30 if moving else 0}
`;

test('a required value under a named disjunction is present for either decision', async () => {
  await serving('timed-decision', moving, async call => {
    const run = async (operation: string, minutes?: number) => (await call('POST', '/move', {operation, minutes})).body;
    assert.equal((await run('book')).error, 'Enter a time.');
    assert.equal((await run('move')).error, 'Enter a time.');
    assert.equal((await run('move', -1)).error, 'Too early.');
    assert.deepEqual(await run('book', 0), {end: 15});
    assert.deepEqual(await run('move', 10), {end: 40});
    assert.deepEqual(await run('cancel'), {end: 0});
  });
});

test('a skipped, conditional or unrelated decision never proves presence', () => {
  for (const unsafe of [
    moving.replace('booking or moving', 'booking and moving'),
    moving.replace('when timed', 'when timed and false'),
    moving.replace('when timed', 'when not timed'),
    moving.replace('  require minutes !=', '  for slot in range(1, 0)\n    require minutes !='),
    moving.replace('when moving', 'when not moving'),
    moving.replace('minutes != none', 'minutes != none or booking'),
  ]) assert.match(found(unsafe).join(), /maybe-none/);
});

const checkedRow = `type Ticket
  id: Id
  number: Number
  code: Text?
table tickets: Ticket
api POST /new
  allow anyone
  add ticket: Ticket = {number: 7, code: "A"}
  return ticket.id
api POST /check/{id}
  allow anyone
  input operation: read | copy | skip
  let reading = operation == read
  let copying = operation == copy
  let needed = reading or copying
  let ticket = first(t in tickets where t.id == id)
  require ticket != none and ticket.code != none else "Missing." when needed
  return {value: ticket.number + 1} when copying and ticket.number > 0
  return {value: ticket.number} when reading
  return {value: 0}
`;

test('a conditional check proves the local row but never its mutable fields', async () => {
  await serving('conditional-ticket', checkedRow, async call => {
    const id = (await call('POST', '/new', {})).body;
    const read = async (key: string, operation: string) => (await call('POST', '/check/' + key, {operation})).body;
    assert.equal((await read('missing', 'skip')).value, 0);
    assert.equal((await read('missing', 'copy')).error, 'Missing.');
    assert.equal((await read(id, 'copy')).value, 8);
    assert.equal((await read(id, 'read')).value, 7);
  });
  const changed = checkedRow.replace('  return {value: ticket.number + 1}', '  load other: Ticket = id\n  set other.code = none\n  require length(ticket.code) > 0 else 400 when copying\n  return {value: ticket.number + 1}');
  assert.match(found(changed).join(), /maybe-none/);
});

const edit = `type Offer
  id: Id
  price: Number
  revision: Number
table offers: Offer
api POST /new
  allow anyone
  add offer: Offer = {price: 4, revision: 1}
  return offer.id
api POST /edit
  allow anyone
  input target: Id?
  input price: Number
  let offer = first(o in offers where o.id == target)
  require offer != none else 404 when target != none
  set offer.price = price when target != none
  set offer.revision = offer.revision + 1 when target != none
  return {revision: offer.revision if target != none else 0}
`;

test('an optional edit target keeps the same checked row through successive writes', async () => {
  const alternative = edit.replace('offer != none else 404 when target != none', 'target == none or offer != none else 404');
  for (const [i, program] of [edit, alternative].entries()) {
    await serving('optional-edit-' + i, program, async call => {
      const target = (await call('POST', '/new', {})).body;
      assert.deepEqual((await call('POST', '/edit', { price: 5 })).body, { revision: 0 });
      assert.equal((await call('POST', '/edit', { target: 'missing', price: 5 })).status, 404);
      assert.deepEqual((await call('POST', '/edit', { target, price: 5 })).body, { revision: 2 });
    });
  }
  typecheckServers(scratch, ['optional-edit-0', 'optional-edit-1']);
});

test('a checked row still needs the original input condition at every write', () => {
  for (const unsafe of [
    edit.replace('404 when target != none', '404 when target == none'),
    edit.replace('404 when target != none', '404 when target != none and false'),
    edit.replace('  require offer', '  for n in range(1, 0)\n    require offer'),
    edit.replace('price when target != none', 'price'),
    edit.replace('input target: Id?', 'input target: Id?\n  input other: Id?').replace('1 when target', '1 when other'),
  ]) assert.match(found(unsafe).join(), /maybe-none/);
});
