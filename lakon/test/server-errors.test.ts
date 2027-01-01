// Invalid programs with `table`, `api`, `flow` and screens: each has exactly one mistake, and one error for it.
// The line with the mistake ends in `#!`.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compile } from '../src/compile.ts';
import { SPEC_PROGRAM, SPEC_TYPES, withUsers } from './server-support.ts';

const HEAD = `type Order
  id: Id
  email: Email
  notes: Text?
  status: open | shipped
  total: Money
  createdAt: DateTime
  called: Bool?

type Person
  id: Id
  name: Text

type Loose
  id: Id
  x: Text

table orders: Order
table people: Person
`;

const api = (...lines: string[]) => ['api POST /x', '  allow staff', ...lines.map((line) => `  ${line}`)].join('\n');
const byId = (...lines: string[]) => ['api POST /orders/{id}', '  allow staff', '  load order: Order = id', ...lines.map((line) => `  ${line}`)].join('\n');
const flow = (...lines: string[]) => ['flow f(order: Order)', ...lines.map((line) => `  ${line}`)].join('\n');
const GET = 'api GET /orders\n  allow staff\n  input status: open | shipped?\n  return o in orders where status == none or o.status == status';
const ONE = 'api GET /orders/{id}\n  allow staff\n  load order: Order = id\n  return order';
const POST = 'api POST /orders\n  allow staff\n  input email: Email\n  input notes: Text? max 500\n  add order: Order = {email: email, notes: notes, status: open, total: 0, createdAt: now}\n  return order';
const screen = (...lines: string[]) => ['screen A', ...lines.map((line) => `  ${line}`)].join('\n');

/** name, code, program, part of the message */
const CASES: [string, string, string, string?][] = [
  // tables
  ['table of an unknown type', 'unknown-type', 'table things: Thing #!'],
  ['table of a plain value', 'bad-table', 'table things: Text #!'],
  ['table of a type without id', 'bad-table', 'type N\n  a: Text\ntable ns: N #!'],
  ['two tables for one type', 'bad-table', 'table more: Order #!'],
  ['two tables of one name', 'duplicate-name', 'table orders: Loose #!'],
  ['a type that contains itself', 'bad-table', 'type Node\n  id: Id\n  next: [Node]\ntable nodes: Node #!', 'contains itself'],
  // api headers
  ['missing allow', 'missing-allow', 'api GET /x #!\n  return orders'],
  ['anyone with a role', 'bad-allow', 'api GET /x\n  allow anyone, admin #!\n  return orders'],
  ['two allow lines', 'bad-allow', 'api GET /x\n  allow admin\n  allow staff #!\n  return orders'],
  ['same method and shape', 'duplicate-api', `${ONE}\napi GET /orders/{key} #!\n  allow staff\n  return o in orders where o.id == key`],
  ['path ending in a slash', 'bad-path', 'api GET /x/ #!\n  allow staff\n  return orders'],
  ['reserved path', 'bad-path', 'api GET /_mine #!\n  allow staff\n  return orders'],
  ['express path value', 'bad-path', 'api GET /x/:id #!\n  allow staff\n  return orders'],
  ['unused path value', 'unused-param', 'api GET /x/{id} #!\n  allow staff\n  return orders'],
  ['input named like a path value', 'duplicate-name', 'api POST /x/{id}\n  allow staff\n  input id: Id #!\n  load order: Order = id'],
  ['GET that writes', 'not-allowed', 'api GET /x/{id}\n  allow staff\n  load order: Order = id\n  remove order #!'],
  ['record input in a query', 'bad-input', 'api GET /x\n  allow staff\n  input o: Order #!\n  return orders'],
  ['min on a Bool', 'bad-field-rule', api('input a: Bool min 1 #!')],
  ['required on an input', 'foreign-syntax', api('input a: Text? required #!')],
  // statements
  ['add leaves out a field', 'missing-field', api('add order: Order = {email: "a@b.co", status: open, createdAt: now} #!'), 'total'],
  ['add names an unknown field', 'unknown-field', api('add p: Person = {name: "a", age: 3} #!')],
  ['add sets id', 'bad-assign', api('add p: Person = {id: "1", name: "a"} #!')],
  ['add of a type with no table', 'bad-table', api('add p: Loose = {x: "a"} #!')],
  ['add of the wrong type', 'bad-assign', api('add p: Person = {name: 3} #!')],
  ['choice in quotes', 'bad-assign', byId('set order.status = "shipped" #!'), 'bare words'],
  ['set of a wrong choice', 'bad-choice', byId('set order.status = sent #!')],
  ['set of id', 'bad-assign', byId('set order.id = "2" #!')],
  ['set of an unknown field', 'unknown-field', byId('set order.price = 1 #!')],
  ['set on an input', 'bad-assign', api('input a: Text', 'set a.name = "x" #!')],
  ['set on a let', 'bad-assign', byId('let n = 1', 'set n.called = true #!')],
  ['set on a table', 'bad-assign', api('set orders.called = true #!')],
  ['set after remove', 'bad-assign', byId('remove order', 'set order.called = true #!')],
  ['optional into required', 'maybe-none', api('input n: Text?', 'add p: Person = {name: n} #!')],
  ['optional compared', 'maybe-none', api('input n: Number?', 'require n > 0 else "no" #!')],
  ['narrowing lost after set', 'maybe-none', byId('require order.notes != none else "x"', 'set order.notes = none', 'add p: Person = {name: order.notes} #!')],
  ['load of the wrong kind of id', 'bad-assign', api('load order: Order = 3 #!')],
  ['require without else', 'syntax', byId('require order.status == open "no" #!')],
  ['return not last', 'return-not-last', byId('return order #!', 'set order.called = true')],
  ['unknown flow', 'unknown-flow', byId('run nothing(order) #!')],
  ['wrong argument count', 'wrong-arg-count', `flow f(order: Order)\n  remove order\n${byId('run f #!')}`],
  ['wrong argument type', 'wrong-arg-type', `flow f(order: Order)\n  remove order\n${byId('run f(3) #!')}`],
  ['run after remove', 'run-removed', `flow f(order: Order)\n  wait 1m\n${byId('remove order', 'run f(order) #!')}`],
  ['remove after run', 'run-removed', `flow f(order: Order)\n  wait 1m\n${byId('run f(order)', 'remove order #!')}`],
  ['two returns of different kinds', 'type-mismatch', byId('return order when order.status == open', 'return 3 #!')],
  // api and flow words in the wrong place
  ['ask in an api', 'not-allowed', api('ask staff "Sure?" #!')],
  ['wait in an api', 'not-allowed', api('wait 10m #!')],
  ['send in an api', 'not-allowed', api('send email to "a@b.co" "S" "B" #!')],
  ['for in an api', 'not-allowed', api('for o in orders', '  return o #!')],
  ['require in a flow', 'not-allowed', flow('require order.status == open else "x" #!')],
  ['load of no table in a flow', 'bad-table', flow('load o: Loose = order.id #!')],
  ['input in a flow', 'not-allowed', flow('input a: Text #!')],
  ['allow in a flow', 'not-allowed', flow('allow staff #!')],
  ['return in a flow', 'not-allowed', flow('return order #!')],
  ['user in a flow', 'unknown-name', flow('set order.notes = user.id #!')],
  // flows
  ['every with parameters', 'bad-param', 'flow f(order: Order) every 1d #!\n  remove order'],
  ['a flow taking a list', 'bad-param', 'flow f(all: [Order]) #!\n  for o in all\n    remove o'],
  ['a flow taking a type with no table', 'bad-param', 'flow f(x: Loose) #!\n  wait 1m'],
  ['two flows of one name', 'duplicate-name', `${flow('wait 1m')}\nflow f #!\n  wait 1m`],
  ['on fail with nothing above', 'syntax', flow('on fail -> remove order #!')],
  ['on fail under a step that cannot fail', 'not-allowed', flow('wait 1m', 'on fail -> remove order #!')],
  ['retry on a database step', 'not-allowed', flow('remove order retry 3 #!')],
  ['value in a POST address', 'bad-url', flow('POST "https://a.example/{order.id}" {x: 1} #!')],
  ['http address', 'bad-url', flow('POST "http://a.example/x" {x: 1} #!')],
  ['POST to a path', 'syntax', flow('POST /orders {x: 1} #!')],
  ['duration without a unit', 'syntax', flow('wait 10 #!')],
  ['send to a number', 'bad-assign', flow('send email to 3 "S" "B" #!')],
  ['a conditional add tested for none', 'not-allowed', flow('add p: Person = {name: "a"} when order.called == true', 'remove p when p != none #!')],
  // lines from other languages
  ['a step that reads a removed item', 'not-allowed', flow('remove order', 'send email to "a@b.co" "x" "{order.notes}" #!')],
  ['a step reading a removed added item', 'not-allowed', flow('add p: Person = {name: "a"}', 'remove p', 'send email to "a@b.co" "x" "{p.name}" #!')],
  ['changing a removed for item', 'bad-assign', flow('for o in orders', '  remove o', '  set o.called = true #!')],
  ['if', 'foreign-syntax', byId('if order.status != open #!', '  return res.json(order)', 'else', '  set order.status = shipped', 'return order')],
  ['try', 'foreign-syntax', byId('try #!', '  set order.status = shipped', 'catch', '  return order', 'return order')],
  ['await', 'foreign-syntax', byId('await notify(order) #!')],
  ['const', 'foreign-syntax', api('const total = 3 #!', 'return total')],
  ['await db', 'foreign-syntax', api('const all = await db.orders.findMany() #!', 'return all')],
  ['SQL', 'foreign-syntax', api('SELECT * FROM orders #!')],
  ['res.json', 'foreign-syntax', byId('res.json(order) #!')],
  ['else on its own', 'foreign-syntax', byId('else #!', '  return order')],
  ['braces around an add', 'syntax', api('add p: Person = { #!', '  name: "a"', '}', 'return p')],
  ['a misspelt statement', 'unknown-keyword', byId('requires order.status == open else "x" #!')],
  ['app with a screen that is not there', 'unknown-screen', 'app "Deliveries"\n  home Orders #!'],
  // screens against apis
  ['no such path', 'no-api', `${GET}\n${screen('data order: [Order] = GET /order #!', 'text "x"')}`, 'GET /orders'],
  ['wrong method', 'wrong-method', `${ONE}\n${screen('button "b" -> DELETE /orders/1 #!')}`, 'api GET /orders/{id}'],
  ['wrong reply type', 'api-mismatch', `${ONE}\n${screen('data order: [Order] = GET /orders/1 #!', 'text "x"')}`],
  ['reply that can be empty', 'api-mismatch', `api GET /x\n  allow staff\n  return orders when user.id == "1"\n${screen('data all: [Order] = GET /x #!', 'text "x"')}`, 'none'],
  ['data from an api that returns nothing', 'api-mismatch', `api GET /x\n  allow staff\n${screen('data all: [Order] = GET /x #!', 'text "x"')}`, 'returns nothing'],
  ['reply missing a field', 'api-mismatch', `type S\n  a: Number\n  b: Number\napi GET /s\n  allow staff\n  return {a: 1}\n${screen('data s: S = GET /s #!', 'text "x"')}`, 'has no `b`'],
  ['path value of the wrong type', 'api-mismatch', `${ONE}\n${screen('state on: Bool = false', 'data order: Order = GET /orders/{on} #!', 'text "x"')}`],
  ['unknown body field', 'unknown-input', `${POST}\n${screen('button "b" -> POST /orders {email: "a@b.co", note: "x"} #!')}`, 'notes'],
  ['missing body field', 'missing-input', `${POST}\n${screen('button "b" -> POST /orders {notes: "x"} #!')}`, 'email'],
  ['no body at all', 'missing-input', `${POST}\n${screen('button "b" -> POST /orders #!')}`],
  ['wrong body type', 'api-mismatch', `${POST}\n${screen('button "b" -> POST /orders {email: 3} #!')}`],
  ['wrong choice in a body', 'api-mismatch', `api POST /p\n  allow staff\n  input s: open | shipped\n  add p: Person = {name: "{s}"}\n${screen('button "b" -> POST /p {s: low} #!')}\ntype L\n  l: low | high`],
  ['optional state into a required input', 'api-mismatch', `${POST}\n${screen('state e: Email? = none', 'button "b" -> POST /orders {email: e} #!')}`, 'can be empty'],
  ['form field with the wrong name', 'unknown-input', `${POST}\n${screen('form "Go" -> POST /orders', '  field email: Email "E" required', '  field note: Text? "N" #!')}`],
  ['form leaves out an input', 'missing-input', `${POST}\n${screen('form "Go" -> POST /orders #!', '  field notes: Text? "N" max 500')}`],
  ['hidden form field into a required input', 'api-mismatch', `${POST}\n${screen('form "Go" -> POST /orders', '  field more: Bool "M"', '  field email: Email "E" required when more #!', '  field notes: Text? "N" max 500')}`.replace('  input notes', '  input more: Bool\n  input notes'), 'only sent when'],
  ['unknown query name', 'unknown-input', `${GET}\n${screen('data all: [Order] = GET /orders?state=open #!', 'text "x"')}`],
  ['wrong query value', 'api-mismatch', `${GET}\n${screen('data all: [Order] = GET /orders?status=sent #!', 'text "x"')}`],
  ['missing query value', 'missing-input', `api GET /s\n  allow staff\n  input q: Text\n  return o in orders where o.email contains q\n${screen('data all: [Order] = GET /s #!', 'text "x"')}`],
  ['query that starts empty', 'api-mismatch', `api GET /s\n  allow staff\n  input q: Text\n  return o in orders where o.email contains q\n${screen('state q: Text = ""', 'data all: [Order] = GET /s?q={q} #!', 'search q "Find"')}`, 'starts out empty'],
  ['query on a POST', 'api-mismatch', `${POST}\n${screen('button "b" -> POST /orders?email=a@b.co #!')}`],
  ['body on a DELETE', 'api-mismatch', `api DELETE /x\n  allow staff\n${screen('button "b" -> DELETE /x {a: 1} #!')}`],
];

for (const [name, code, program, message] of CASES) {
  test(`one error: ${name}`, () => {
    const text = HEAD + program;
    const { diagnostics, files, server } = compile(withUsers([{ file: 'a.lakon', text }]));
    const shown = diagnostics.map((d) => `${d.line}:${d.column} ${d.code} ${d.message}`).join('\n');
    assert.equal(diagnostics.length, 1, shown || 'no diagnostics');
    const [found] = diagnostics;
    assert.equal(found!.code, code, shown);
    const line = text.split('\n').findIndex((row) => row.includes('#!')) + 1;
    assert.equal(found!.line, line, shown);
    if (message) assert.ok(found!.message.includes(message) || found!.expected?.some((e) => e.includes(message)), shown);
    assert.equal(files.size + server.size, 0);
  });
}

test('errors point at the file they are in, with the api they disagree with', () => {
  const { diagnostics } = compile(withUsers([
    { file: 'types.lakon', text: SPEC_TYPES },
    { file: 'server/api.lakon', text: SPEC_PROGRAM },
    { file: 'screens/a.lakon', text: 'screen A\n  button "b" -> POST /orders {emial: "a@b.co"}\n' },
  ]));
  assert.deepEqual(
    diagnostics.map((d) => [d.file, d.line, d.code]),
    [
      ['screens/a.lakon', 2, 'unknown-input'],
    ],
  );
  assert.match(diagnostics[0]!.message, /server\/api\.lakon:\d+/);
  assert.equal(diagnostics[0]!.suggestion, 'email');
});

test('without an api, screens are not checked against anything', () => {
  const { diagnostics, server } = compile([{ file: 'a.lakon', text: 'screen A\n  button "b" -> POST /anything {x: 1}\n' }]);
  assert.deepEqual(diagnostics, []);
  assert.equal(server.size, 0);
});
