// The snippets of SPEC.md, copied from the spec as it stands, with only the declarations they refer to added.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { compile } from '../src/compile.ts';
import { typecheck } from './support.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const spec = ['SPEC.md', 'APP.md'].map((file) => readFileSync(join(root, file), 'utf8')).join('\n');
const blocks = [...spec.matchAll(/^```\n([\s\S]*?)^```$/gm)].map((match) => match[1]!);
const block = (start: string) => blocks.find((text) => text.startsWith(start))!;

const support = `type Task
  id: Id
  name: Text
  due: Date

type Delivery
  id: Id
  dueAt: DateTime
`;

// The "Screens" snippet ends in a `<views>` placeholder; the form snippet is a view on its own.
const screens = block('screen Name(').replace('  <views>\n', '  text order.id\n  text count(late)\n').replace(
  '  state filter',
  '  data deliveries: [Delivery] = GET /deliveries\n  state filter',
);
const form = `screen SpecForm\n${block('form "Save"').replace(/^(?=.)/gm, '  ')}`;

test('the snippets in the spec compile and type-check', () => {
  const sources = [
    { file: 'types.lakon', text: `${block('type Order')}\n${support}` },
    { file: 'screens.lakon', text: screens },
    { file: 'form.lakon', text: form },
    // `data order = GET /orders/{id}` takes its type from the api.
    { file: 'apis.lakon', text: 'table orders: Order\n\napi GET /orders/{id}\n  allow anyone\n  load order: Order = id\n  return order\n\napi GET /deliveries\n  allow anyone\n  return [{id: "a", dueAt: now}]\n\napi POST /orders\n  allow anyone\n  input email: Email\n  input due: Date\n  input kind: standard | express\n  input notes: Text? max 500\n  add order: Order = {status: open, notes: notes}\n' },
  ];
  const { diagnostics, files } = compile(sources);
  assert.deepEqual(diagnostics.map((d) => `${d.file}:${d.line}:${d.column} ${d.message}`), []);

  typecheck(new Map([['spec', files]]));
});

test('the test data example links records by username without assuming account IDs', () => {
  const sample = spec.split('## Test data')[1]!.split('## Example')[0]!;
  const owner = sample.match(/`(owner: [^`]+)`/)?.[1];
  const match = sample.match(/`(o\.owner == [^`]+)`/)?.[1];
  assert.equal(owner, 'owner: Text');
  assert.equal(match, 'o.owner == lower(user.username)');
  const distinct = sample.match(/`distinct`: `(o\.owner == [^`]+)`/)?.[1];
  assert.equal(distinct, 'o.owner == user.username');
  const text = `app "Orders"
  users people: Person
  home Mine
type Person
  id: Id
  username: Text
  password: Password
  role: member
type Order
  id: Id
  ${owner}
table orders: Order
api GET /mine
  allow signedIn
  return o in orders where ${match}
screen Mine
  data mine = GET /mine
  text count(mine)
`;
  assert.deepEqual(compile([{ file: 'orders.lakon', text }]).diagnostics, []);
  const separate = text.replace('users people: Person', 'users people: Person distinct').replace(match, distinct);
  assert.deepEqual(compile([{ file: 'separate.lakon', text: separate }]).diagnostics, []);
});

test('the guide shows how to replace the default required message in an editable row', () => {
  const source = `app "Cart"
  home Cart
type Supplier
  id: Id
  name: Text
type NewProduct
  name: Text
  price: Money
  supplierId: Id
table vendors: Supplier
api GET /suppliers
  allow anyone
  return vendors
api POST /cart
  allow anyone
  input products: [NewProduct]
  return count(products)
screen Cart
  data suppliers = GET /suppliers
  form "Send" -> POST /cart
${block('  rows products').replace(/^(?=.)/gm, '  ')}`;
  const { diagnostics, files } = compile([{ file: 'cart.lakon', text: source }]);
  assert.deepEqual(diagnostics.map(d => d.message), []);
  assert.match(files.get('Cart.tsx')!, /supplierId: \[sayInstead\(['"]Choose a supplier['"], rules.required\(\)\)/);
  typecheck(new Map([['supplierRows', files]]));
});

test('the seed instructions say how to write ids in JSON', () => {
  const seed = spec.split('\n').find(line => line.startsWith('`lakon seed rows.json`'))!;
  assert.match(seed, /optional string id/);
  const example = seed.match(/`(\{.*\})`/)?.[1];
  assert.ok(example);
  const [order] = JSON.parse(example).orders;
  assert.equal(typeof order.id, 'string');
  assert.equal(typeof order.shopId, 'string');
});
