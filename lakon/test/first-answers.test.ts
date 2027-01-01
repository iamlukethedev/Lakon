import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, found, serving } from './behaviour-support.ts';
import { typecheck } from './support.ts';

const app = `app "Shop"
  home Home
`;

test('users get a stored Id when omitted, but a wrongly declared id is refused', async () => {
  const source = app + `  users staff: Clerk

type Clerk
  email: Email
  role: seller | buyer

api POST /join
  allow anyone
  input email: Email
  add c: Clerk = {email: email, role: buyer}
  return c.id

screen Home
  text user.email
`;
  await serving('ids', source, async (call) => {
    const result = await call('POST', '/join', { email: 'one@shop.test' });
    assert.equal(result.status, 200);
    assert.equal(typeof result.body, 'string');
    assert.ok(result.body.length > 0);
  });
  assert.match(found(source.replace('type Clerk', 'type Clerk\n  id: Text')).join(), /id: Id/);
});

test('whole money applies from stored fields through inputs to the form', async () => {
  const source = app + `
type Bid
  id: Id
  offer: Money whole min 1

table bids: Bid

api POST /bid
  allow anyone
  input offer: Money
  add b: Bid = {offer: offer}
  return b.offer

screen Home
  form "Bid" -> POST /bid
    field offer: Money "Offer" required
`;
  assert.match(clean(source).files.get('Home.tsx')!, /isWhole\(\)/);
  await serving('bids', source, async (call) => {
    assert.equal((await call('POST', '/bid', { offer: 2.5 })).status, 400);
    assert.equal((await call('POST', '/bid', { offer: 2 })).body, 2);
  });
});

test('an explicitly whole amount can limit a list without rounding an unchecked price', async () => {
  const source = app + `
api GET /seats
  allow anyone
  input tickets: Money whole
  return n in range(1, 5) limit tickets

screen Home
  text "Shop"
`;
  await serving('seats', source, async (call) => {
    assert.deepEqual((await call('GET', '/seats?tickets=2')).body, [1, 2]);
    assert.equal((await call('GET', '/seats?tickets=2.5')).status, 400);
  });
  assert.match(found(source.replace('Money whole', 'Money')).join(), /whole number/);
});

test('a return can reuse the item names of two filtered lists', async () => {
  const source = app + `
api GET /numbers
  allow anyone
  let small = n in range(1, 4) where n < 3
  let large = k in range(1, 4) where k >= 3 sort k desc
  return {a: small: {x: n}, b: large: {x: k}}

screen Home
  text "Shop"
`;
  await serving('numbers', source, async (call) => {
    assert.deepEqual((await call('GET', '/numbers')).body, { a: [{ x: 1 }, { x: 2 }], b: [{ x: 4 }, { x: 3 }] });
  });
  assert.ok(found(source.replace('x: n', 'x: missing')).length);
});

test('a view previews rows and limits a list by a difference of whole amounts', () => {
  const source = app + `
type Part
  amount: Money

api POST /parts
  allow anyone
  input parts: [Part]
  return {}

view Preview(items: [Part], budget: Money)
  let total = round(budget)
  let left = total - sum(i in items: floor(i.amount))
  list i in items limit left
    text i.amount

screen Home
  form "Save" -> POST /parts
    rows parts "Part"
      field amount: Money "Amount" required
    use Preview(items: parts, budget: 5)
`;
  const { files } = clean(source);
  assert.match(files.get('Home.tsx')!, /f\.parts\.every/);
  typecheck(new Map([['liveRows', files]]));
  assert.match(found(source.replace('floor(i.amount)', 'i.amount')).join(), /whole number/);
});

test('whole amounts stay whole through projected fields, nested totals and a second query', async () => {
  const source = app + `
api GET /copies
  allow anyone
  input price: Money
  let weights = k in range(1, 2): {amount: floor(price / 3)}
  let orders = n in range(1, 2): {budget: round(price), parts: weights}
  let plans = o in orders: {...o, remainder: o.budget - sum(p in o.parts: p.amount)}
  return plan in plans: (i in range(1, 5) limit plan.remainder)

screen Home
  text "Shop"
`;
  await serving('copies', source, async (call) => {
    assert.deepEqual((await call('GET', '/copies?price=7.25')).body, [[1, 2, 3], [1, 2, 3]]);
  });
  clean(source.replace('floor(price / 3)', 'floor(price / 3) if k == 1 else ceil(price / 3)'));
  for (const altered of [
    source.replace('round(price)', 'price'),
    source.replace('  let orders', '  let raw = t in range(1, 2): {amount: price}\n  let orders').replace('parts: weights', 'parts: raw'),
    source.replace('floor(price / 3)', 'price / 3'),
    source.replace('floor(price / 3)', 'round(price, 1)'),
    source.replace('floor(price / 3)', 'floor(price) if k == 1 else price'),
    source.replace('sum(p in o.parts: p.amount)', '(avg(p in o.parts: p.amount) ?? 0)'),
  ]) assert.match(found(altered).join(), /whole number/);
});
