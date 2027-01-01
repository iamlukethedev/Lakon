// Every message that shows code to write: the code it shows, put where it says, compiles.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { compile } from '../src/compile.ts';

const BASE = `app "A"
  users people: Person
  home Home

type Person
  id: Id
  email: Email
  name: Text
  role: boss | staff

type Order
  id: Id
  ref: Text min 1 max 10
  note: Text?
  email: Email
  total: Money min 0
  qty: Number whole
  status: open | done
  day: Date

table people: Person
table orders: Order

api GET /orders
  allow signedIn
  return orders

api GET /orders/{id}
  allow signedIn
  load o: Order = id
  return o
`;

/** The base program with these added: apis and types go anywhere, and `Home` is the screen's lines. */
const program = (home: string, more = '') => `${BASE}${more}
screen Home
  data orders = GET /orders
${home}
`;

const said = (text: string) => compile([{ file: 'a.lakon', text }]).diagnostics.map((d) => d.message);
const seen: string[] = [];

interface Case {
  name: string;
  /** What is wrong. */
  before: string;
  /** The message, with the code it shows in groups. */
  says: RegExp;
  /** The program with that code put where the message says. */
  after: (before: string, ...code: string[]) => string;
}

const swap = (text: string, from: string, to: string) => {
  assert.ok(text.includes(from), `not in the program: ${from}`);
  return text.replace(from, () => to);
};
/** The line holding `find`, replaced by `lines` at the same depth. */
const line = (text: string, find: string, ...lines: string[]) => {
  const rows = text.split('\n');
  const at = rows.findIndex((row) => row.includes(find));
  assert.ok(at >= 0, `not in the program: ${find}`);
  const pad = /^ */.exec(rows[at]!)![0];
  rows.splice(at, 1, ...lines.map((row) => pad + row));
  return rows.join('\n');
};

const post = (body: string, inputs = '  input ref: Text') => `
api POST /a
  allow signedIn
${inputs}
${body}
`;

/** The base program, with people who sign in with a password. */
const secret = (more: string) => swap(program('  text "x"', more), '  role: boss | staff', '  role: boss | staff\n  password: Password');
const join = (method: string, stored: string) => `
api ${method} /join
  allow anyone
  input email: Email
  input password: Password
  add person: Person = {email: email, name: "x", role: staff${stored}}
  return {ok: true}
`;

const CASES: Case[] = [
  {
    name: 'a changed username cannot promise automatic sign-in after registration',
    before: `app "Club"
  users people: Person exact
  public Join
  home Desk
type Person
  id: Id
  username: Text
  password: Password
api POST /join
  allow anyone
  input username: Text
  input password: Password
  add p: Person = {username: lower(username), password: password}
  return {id: p.id}
screen Join
  form "Register" -> POST /join then go Desk
    field username: Text "Username" required
    field password: Password "Password" required
screen Desk
  button "Exit" -> signOut
`,
    says: /Registration cannot guarantee automatic sign-in.*Write `(then signIn)`/,
    after: (text, code) => swap(text, 'then go Desk', code!),
  },
  {
    name: 'a guest redirect cannot take a member to a hidden tab',
    before: program('  text "Home"', 'screen Staff\n  text "Staff"\nscreen News\n  text "News"')
      .replace('home Home', 'home Home\n  tabs Home, Staff when user.role == staff\n  public News guest(Staff)'),
    says: /hidden from some roles. Write `(News guest)`/,
    after: (text, code) => swap(text, 'News guest(Staff)', code!),
  },
  {
    name: 'a private screen cannot become public through guest',
    before: program('  text "Home"').replace('screen Home', 'screen Home guest'),
    says: /Remove `(guest)` from this private screen/,
    after: (text, code) => swap(text, 'screen Home ' + code, 'screen Home'),
  },
  {
    name: 'read a number from a text input before comparing it',
    before: program('  text "Home"', post('  return (ref as Number) > 0')),
    says: /To read digits, write `([^`]+)` and check `([^`]+)`/,
    after: (text, read, check) => line(text, 'return (ref as Number)', read!, `return ${check} and n > 0`),
  },
  {
    name: 'a public screen declares a guest rule twice',
    before: program('  text "Home"', 'screen News guest\n  text "News"').replace('home Home', 'home Home\n  public News guest'),
    says: /Remove `(guest)` from the screen heading/,
    after: (text, code) => swap(text, 'screen News ' + code, 'screen News'),
  },
  {
    name: 'a custom password message needs the server limit',
    before: swap(secret(join('POST', ', password: password').replace('Password', 'Password max 12')), '  text "x"', `  form "Join" -> POST /join
    field email: Email "Email"
    field password: Password "Password" max 20 else "Too long"`),
    says: /Match the Password input. Write `(max 12)`/,
    after: (text, code) => swap(text, 'max 20', code!),
  },
  {
    name: 'an average needs a numeric observation',
    before: program('  text "x"', 'type Item\n  id: Id\n  amount: Number\n  label: Text\ntable items: Item\napi GET /mean\n  allow anyone\n  return avg(x in items: x.label)\n'),
    says: /Use `(avg\(x in items: x.amount\))`/,
    after: (text, code) => swap(text, 'avg(x in items: x.label)', code!),
  },
  {
    name: 'a password input of a `GET`',
    before: secret(join('GET', ', password: password')),
    says: /make this api a `(POST)`/,
    after: (text, code) => swap(text, 'api GET /join', `api ${code} /join`),
  },
  {
    name: 'an `add` that leaves out the password',
    before: secret(join('POST', '')),
    says: /`(input password: Password)` in an api, then `(password: password)`/,
    after: (text, _input, entry) => swap(text, 'role: staff}', `role: staff, ${entry}}`),
  },
  {
    name: '`whole` on Text',
    before: program('  text "x"', post('  return n', '  input n: Text whole')),
    says: /Take `(whole)` out/,
    after: (text, code) => swap(text, `input n: Text ${code}`, 'input n: Text'),
  },
  {
    name: '`limit` with Money',
    before: program('  text "x"', post('  let n = sum(o in orders: o.total)\n  return o in orders limit n', '')),
    says: /Write `(limit floor\(n\))`/,
    after: (text, code) => swap(text, 'limit n', code!),
  },
  {
    name: 'a sign before Money',
    before: program('  list o in orders\n    text "£{o.total}"'),
    says: /Take the `(£)` out/,
    after: (text) => swap(text, '£{o.total}', '{o.total}'),
  },
  {
    name: 'the day of a DateTime, kept as a Date',
    before: program('  text "x"', post('  load o: Order = id\n  set o.day = now\n  return {}', '  input id: Id')),
    says: /write `(first\(dates\(now, now\)\) \?\? today)`/,
    after: (text, code) => swap(text, 'set o.day = now', `set o.day = ${code}`),
  },
  {
    name: '`day(x)`',
    before: program('  list o in orders\n    text "{day(o.day)}"'),
    says: /write `(first\(dates\(at, at\)\) \?\? today)`/,
    after: (text) => swap(text, '{day(o.day)}', '{o.day}'),
  },
  {
    name: '`limit` on a table with no name for each item',
    before: program('  text "{count(orders limit 1)}"'),
    says: /Write `(x in orders limit 1)`/,
    after: (text, code) => swap(text, 'orders limit 1', code!),
  },
  {
    name: 'a state nothing edits, sent: the form has its field, and no style of the button',
    before: program('  state email: Text = ""\n  button "Send" -> POST /a {email: email} danger when count(orders) > 0', post('  return email', '  input email: Text')),
    says: /write a form, and take out `state email`:\n`(.+)`\n {2}`(.+)`/,
    after: (text, form, field) => line(line(text, 'state email'), 'button "Send"', form!, `  ${field!}`),
  },
  {
    name: 'a state nothing edits, sent: styles after the action are dropped',
    before: program('  state q: Text = ""\n  button "Send" -> POST /a {ref: q} danger small when count(orders) > 0', post('  return ref')),
    says: /write a form, and take out `state q`:\n`(.+)`\n {2}`(.+)`/,
    after: (text, form, field) => line(line(text, 'state q'), 'button "Send"', form!, `  ${field!}`),
  },
  {
    name: 'a hyphenated choice word written for a subtraction',
    before: program('  let check = 3\n  let up = 1\n  text "{check-up}"', '\ntype K\n  kind: check-up | visit\n'),
    says: /from the other, write `(.+)`\./,
    after: (text, code) => swap(text, '{check-up}', `{${code}}`),
  },
  {
    name: 'a labelled value on a field line: the labels are the types\'',
    before: program('  form "Go" -> POST /a\n    field ref: low "Low" | high "Ref"', post('  return ref', '  input ref: low | high')),
    says: /^Write this line as `(field ref: low "Low" \| high "High" "Ref")`/,
    after: (text, field) => line(text, 'field ref', field!),
  },
  {
    name: 'a word labelled two ways: the first label',
    before: program('  text "x"', '\ntype K\n  k: low "Low one" | high\n\ntype L\n  k: low "Lowest" | high\n'),
    says: /Write `(low "Low one")` here too/,
    after: (text, code) => swap(text, 'low "Lowest"', code!),
  },
  {
    name: '`typed` on a text field: a date takes it',
    before: program('  form "Go" -> POST /a\n    field ref: Text "Ref" typed', post('  return ref')),
    says: /as in `(field due: Date "Due" typed)`\. `ref` is Text: take `typed` out/,
    after: (text) => swap(text, ' typed', ''),
  },
  {
    name: '`user` by itself',
    before: program('', 'api GET /me\n  allow signedIn\n  return user\n'),
    says: /use `(user\.id)`, or another field/,
    after: (text, code) => swap(text, 'return user\n', `return ${code}\n`),
  },
  {
    name: '`user` compared with a stored item',
    before: program('  list o in orders\n    text "x" when o == user'),
    says: /Compare ids: `(.+)`\./,
    after: (text, code) => swap(text, 'o == user', code!),
  },
  {
    name: 'a whole item beside an Id',
    before: program('  list o in orders\n    text "x" when o == user.id'),
    says: /Write `(.+)`\./,
    after: (text, code) => swap(text, 'o == user.id', `${code} == user.id`),
  },
  {
    name: 'what may be `none`, named first',
    before: program('', 'api GET /top\n  allow signedIn\n  return first(o in orders).qty < 1\n'),
    says: /`(let found = .+?)`, then use `(found\.qty)` where `(found != none)`/,
    after: (text, named, use, test) => line(text, 'return first(', named!, `require ${test} else 404`, `return ${use} < 1`),
  },
  {
    name: 'a field of the caller the screen has not',
    before: program('  text user.pay', '').replace('  role: boss | staff\n', '  role: boss | staff\n  pay: Money\n'),
    says: /load it in an api and send it: `(return .+?)`/,
    after: (text, code) => line(line(text, 'text user.pay', 'text "{mine.pay}"'), 'data orders', 'data orders = GET /orders', 'data mine = GET /mine').replace('\nscreen Home', `\napi GET /mine\n  allow signedIn\n  ${code}\n\nscreen Home`),
  },
  {
    name: '`or` for a value',
    before: program('  list o in orders\n    text o.note or "none yet"'),
    says: /write `(.+)`\./,
    after: (text, code) => swap(text, 'o.note or "none yet"', code!),
  },
  {
    name: 'a choice in quotes',
    before: program('  list o in orders\n    text "x" when o.status == "open"'),
    says: /Write `(.+)`\./,
    after: (text, code) => swap(text, '"open"', code!),
  },
  {
    name: 'days between dates',
    before: program('  list o in orders\n    text "{today - o.day}"'),
    says: /is `(days\(.+?\))` or/,
    after: (text, code) => swap(text, 'today - o.day', code!),
  },
  {
    name: 'a word for a choice that is not one',
    before: program('  list o in orders\n    badge o.status as word open'),
    says: /is not a style word/,
    after: (text) => swap(text, ' open\n', '\n'),
  },
  {
    name: 'a text without its quotes, on a label',
    before: program('  button Refresh -> refresh'),
    says: /Text is written in quotes: `(".+?")`/,
    after: (text, code) => swap(text, 'button Refresh', `button ${code}`),
  },
  {
    name: 'a table read by a screen',
    before: program('  text "{count(people)}"', 'api GET /people\n  allow signedIn\n  return people\n'),
    says: /Add `(data .+?)` under `screen Home`/,
    after: (text, code) => line(text, 'data orders', 'data orders = GET /orders', code!),
  },
  {
    name: 'a table read by a screen, with no api for it',
    before: program('  text "{count(people)}"'),
    says: /Write an `(api GET \/people)` that returns it/,
    after: (text, code) => text.replace('\nscreen Home', `\n${code}\n  allow signedIn\n  return people\n\nscreen Home`).replace('  data orders = GET /orders\n', '  data orders = GET /orders\n  data people = GET /people\n'),
  },
  {
    name: 'a word of another language',
    before: program('  text "x" when orders != null'),
    says: /Write `(\w+)`, not `null`/,
    after: (text, code) => swap(text, 'null', code!),
  },
  {
    name: 'a length of time in words',
    before: program('  text "x" when today + 2 * d > today'),
    says: /write `(n \* 1d)`/,
    after: (text, code) => swap(text, '2 * d', code!.replace('n', '2')),
  },
  {
    name: 'a choice tested before `if`',
    before: program('  list o in orders\n    badge o.status if o.total > 0 else o.status') .replace('badge o.status if o.total > 0 else o.status', 'badge o.status as word urgent if o.status == open'),
    says: /is not a style word/,
    after: (text) => swap(text, ' urgent if o.status == open', ''),
  },
  {
    name: 'a choice that can lack its ID',
    before: program('  state picked: Id\n  data rows = GET /rows\n  pick picked "Which" from r in rows: r.ref', 'api GET /rows\n  allow signedIn\n  return o in orders: {id: first(x in orders where x.ref == o.ref: x.id), ref: o.ref}\n'),
    says: /filter missing IDs with `(where r.id != none)`/,
    after: (text, code) => swap(text, 'from r in rows:', `from r in rows ${code}:`),
  },
  {
    name: 'an item of a list with no `id`',
    before: program('  state picked: Id\n  data rows = GET /rows\n  pick picked "Which" from r in rows: r.ref', 'api GET /rows\n  allow signedIn\n  return o in orders: {ref: o.ref}\n'),
    says: /Choose among items that have an `(id: Id)`/,
    after: (text) => swap(text, '{ref: o.ref}', '{id: o.id, ref: o.ref}'),
  },
  {
    name: 'Markdown shown as text',
    before: 'site "S"\n\ntype Doc\n  id: Id\n  body: Markdown\n\ntable docs: Doc\n\napi GET /docs\n  allow anyone\n  return docs\n\npage Home at "/"\n  data all = GET /docs\n  list d in all\n    text d.body\n',
    says: /write `(markdown .+?)`/,
    after: (text, code) => swap(text, 'text d.body', code!),
  },
  {
    name: 'an id typed in `rows`',
    before: program(
      '  form "Send" -> POST /a\n    rows lines from o in orders: o.ref\n      field orderId: Id "Order" = o.id\n      field qty: Number "Qty" required',
      `type Line\n  orderId: Id\n  qty: Number\n\napi POST /a\n  allow signedIn\n  input lines: [Line]\n`,
    ),
    says: /as in `(field orderId: Id = o\.id)`/,
    after: (text, code) => line(text, 'field orderId', code!),
  },
  {
    name: 'rows with no id taken from the item',
    before: program(
      '  form "Send" -> POST /a\n    rows lines from o in orders: o.ref\n      field qty: Number "Qty" required',
      `type Line\n  orderId: Id\n  qty: Number\n\napi POST /a\n  allow signedIn\n  input lines: [Line]\n`,
    ),
    says: /`(field orderId: Id = o\.id)`/,
    after: (text, code) => line(text, 'field qty', code!, 'field qty: Number "Qty" required'),
  },
  {
    name: 'rows with no `from` where each is about an item',
    before: program(
      '  form "Send" -> POST /a\n    rows lines "Line"\n      field qty: Number "Qty" required',
      `type Line\n  orderId: Id\n  qty: Number\n\napi POST /a\n  allow signedIn\n  input lines: [Line]\n`,
    ),
    says: /write `(rows lines from o in list: "\{o\.name\}")` with `(field orderId: Id = o\.id)`/,
    after: (text, rows, field) => line(line(text, 'rows lines', rows!.replace('list', 'orders').replace('o.name', 'o.ref')), 'field qty', field!, 'field qty: Number "Qty" required'),
  },
  {
    name: 'rows of one field that may be empty',
    before: program('  form "Send" -> POST /a\n    rows names "Name"\n      field name: Text "Name"', 'api POST /a\n  allow signedIn\n  input names: [Text]\n'),
    says: /Add `(required)` to `field name`/,
    after: (text, code) => swap(text, 'field name: Text "Name"', `field name: Text "Name" ${code}`),
  },
  {
    name: 'a list of items where values are taken',
    before: program('  button "Send" -> POST /a {refs: orders}', 'api POST /a\n  allow signedIn\n  input refs: [Text]\n'),
    says: /Write `(refs: .+?)` in the body/,
    after: (text, code) => swap(text, 'refs: orders', code!),
  },
  {
    name: 'a field that is hidden',
    before: program('  form "Send" -> POST /a\n    field on: Bool "On"\n    field ref: Text "Ref" required when on', post('  return ref', '  input on: Bool\n  input ref: Text')),
    says: /Write `(input ref: Text\?)`/,
    after: (text, code) => swap(text, '  input ref: Text\n', `  ${code}\n`),
  },
  {
    name: 'a query parameter that is missing',
    before: program('  data found = GET /find\n  text "{count(found)}"', 'api GET /find\n  allow signedIn\n  input q: Text\n  return o in orders where o.ref == q\n'),
    says: /as in `(\?q=\.\.\.)`/,
    after: (text, code) => swap(text, 'GET /find\n  text', `GET /find${code!.replace('...', 'a')}\n  text`),
  },
  {
    name: 'a body field that may be empty in places',
    before: program('  button "Send" -> POST /a {lines: orders}', 'type Line\n  note: Text\n\napi POST /a\n  allow signedIn\n  input lines: [Line]\n'),
    says: /Send the items that have one: `(lines: .+?)`\./,
    after: (text, code) => swap(text, 'lines: orders', code!),
  },
  {
    name: 'a body field of the wrong kind',
    before: program('  button "Send" -> POST /a {lines: orders}', 'type Line\n  ref: Text\n  amount: Money\n\napi POST /a\n  allow signedIn\n  input lines: [Line]\n'),
    says: /Write `(lines: .+?)`\./,
    after: (text, code) => swap(text, 'lines: orders', code!),
  },
  {
    name: 'an object with a field that may be empty',
    before: program('  list o in orders\n    button "Send" -> POST /a {line: o}', 'type Line\n  note: Text\n\napi POST /a\n  allow signedIn\n  input line: Line\n'),
    says: /Write `(line: .+?)` and add `(when .+?)` to this line/,
    after: (text, code, when) => swap(text, '{line: o}', `{${code}} ${when}`),
  },
  {
    name: '`as` for a type the screen was not sent',
    before: program('  data small = GET /small\n  text "{count(small)}"', 'type Small\n  id: Id\n\napi GET /small\n  allow signedIn\n  return orders\n').replace('data small = GET /small', 'data small: [Small] = GET /small'),
    says: /Write `return \.\.\. (as Small)` in the api/,
    after: (text, code) => swap(text, '  return orders\n\nscreen', `  return orders ${code}\n\nscreen`),
  },
  {
    name: 'a `require` in a flow',
    before: program('', 'flow f(o: Order)\n  require o.qty > 0 else 404\n  set o.qty = 0\n'),
    says: /Put `(when condition)` at the end of the steps/,
    after: (text, code) => swap(text, '  require o.qty > 0 else 404\n  set o.qty = 0', `  set o.qty = 0 ${code!.replace('condition', 'o.qty > 0')}`),
  },
  {
    name: '`add` with its `id`',
    before: program('', post('  add o: Order = {id: ref, ref: ref, email: user.email, total: 0, qty: 1, status: open, day: today}')),
    says: /makes the `id` itself: take it out/,
    after: (text) => swap(text, 'id: ref, ', ''),
  },
  {
    name: '`remove` of a whole table',
    before: program('', post('  remove orders')),
    says: /write `(remove x in orders where \.\.\.)`/,
    after: (text, code) => swap(text, 'remove orders', code!.replace('...', 'x.ref == ref')),
  },
  {
    name: 'a `return` that ends early',
    before: program('', post('  return ref\n  return "b"')),
    says: /write `(return value when cond)`/,
    after: (text, code) => swap(text, '  return ref\n', `  ${code!.replace('value', 'ref').replace('cond', 'ref != ""')}\n`),
  },
  {
    name: 'a path parameter nobody reads',
    before: program('', 'api GET /a/{key}\n  allow signedIn\n  return count(orders)\n'),
    says: /as in `(load item: Type = key)`/,
    after: (text, code) => swap(text, 'return count(orders)', `${code!.replace('Type', 'Order')}\n  return item`),
  },
  {
    name: 'one item cast as a list',
    before: program('', 'type Small\n  id: Id\n\napi GET /a/{id}\n  allow signedIn\n  load o: Order = id\n  return o as [Small]\n'),
    says: /write `(as Small)`/,
    after: (text, code) => swap(text, 'as [Small]', code!),
  },
  {
    name: 'a sort key cannot be an entire record',
    before: program('  list x in peopleList sort x\n    text x.name').replace('  data orders = GET /orders', '  data peopleList: [Person] = GET /people').replace('screen Home', 'api GET /people\n  allow signedIn\n  return people\nscreen Home'),
    says: /Write `(sort x.name)`/,
    after: (text, code) => swap(text, 'sort x', code!),
  },
  {
    name: 'a sixth tab for one role',
    before: program('  text "Home"', ['News', 'Maps', 'Help', 'Work', 'Desk'].map(name => `screen ${name}\n  text "${name}"\n`).join(''))
      .replace('  home Home', '  tabs Home, News, Maps, Help, Work, Desk when user.role == boss'),
    says: /inside a screen with `(button "Desk" when user.role == boss -> go Desk)`/,
    after: (text, code) => swap(swap(text, ', Desk when user.role == boss', ''), '  text "Home"', `  ${code}`),
  },
  {
    name: 'a default home outside the tabs',
    before: program('  text "Home"', 'screen News\n  text "News"\n').replace('  home Home', '  tabs News, Home\n  home Desk'),
    says: /Write `(home News)` in place of/,
    after: (text, code) => swap(text, 'home Desk', code!),
  },
  {
    name: 'a default home on a hidden tab',
    before: program('  text "Home"', 'screen Desk\n  data office = GET /office\n  text office\napi GET /office\n  allow boss\n  return "Private"\n').replace('  home Home', '  tabs Home, Desk\n  home Desk'),
    says: /Write `(home Home)` to start on the first visible tab/,
    after: (text, code) => swap(text, 'home Desk', code!),
  },
  {
    name: 'a role starting outside the tabs',
    before: program('  text "Home"', 'screen News\n  text "News"\n').replace('  home Home', '  tabs Home, News\n  home Home, staff: Desk'),
    says: /remove `(staff: Desk)` from the home line/,
    after: (text, code) => swap(text, `, ${code}`, ''),
  },
  {
    name: 'a role starting on a hidden tab',
    before: program('  text "Home"', 'screen Desk\n  data office = GET /office\n  text office\napi GET /office\n  allow boss\n  return "Private"\n').replace('  home Home', '  tabs Home, Desk\n  home Home, staff: Desk'),
    says: /Remove `(staff: Desk)` from the home line/,
    after: (text, code) => swap(text, `, ${code}`, ''),
  },
  {
    name: 'an app-wide sign-out destination must be public',
    before: program('  text "Private"', 'screen Lobby\n  text "Hello"\n').replace('  home Home', '  home Home\n  public Lobby\n  signOut Home'),
    says: /Write `(signOut Lobby)`/,
    after: (text, code) => swap(text, 'signOut Home', code!),
  },
  {
    name: 'no public landing for sign-out',
    before: program('  text "Private"').replace('  home Home', '  home Home\n  signOut Home'),
    says: /Remove the `(signOut Home)` line/,
    after: (text, code) => swap(text, code!, ''),
  },
  {
    name: 'a private sign-out destination',
    before: program('  button "Exit" -> signOut Home'),
    says: /Write `(signOut)` alone/,
    after: (text, code) => swap(text, 'signOut Home', code!),
  },
  {
    name: 'a sign-out destination that needs a parameter',
    before: program('  button "Exit" -> signOut Guest', 'screen Guest(id: Id)\n  text id\n').replace('  home Home', '  home Home\n  public Guest'),
    says: /Write `(signOut)` alone/,
    after: (text, code) => swap(text, 'signOut Guest', code!),
  },
  {
    name: 'return from a public screen to sign-in',
    before: 'app "A"\n  home Home\n  users people: Person\n  public Info\ntype Person\n  email: Email\n  role: owner\nscreen Home\n  text "Private"\nscreen Info\n  button "Staff" -> go Home\n',
    says: /write `(button "Sign in" -> signIn)`/,
    after: (text, code) => swap(text, 'button "Staff" -> go Home', code!),
  },
  {
    name: 'a sign-in that the app has not',
    before: 'app "A"\n  home Home\n\nscreen Home\n  button "Out" -> signOut\n',
    says: /Add `(users table: Type)` under `app`/,
    after: (text, code) => swap(text, 'app "A"\n', `app "A"\n  ${code!.replace('table: Type', 'people: Person')}\n`) + '\ntype Person\n  id: Id\n  email: Email\n  role: a | b\n\ntable people: Person\n',
  },
  {
    name: 'roles with no sign-in',
    before: 'app "A"\n  home Home\n\napi GET /a\n  allow admin\n  return 1\n\nscreen Home\n  text "x"\n',
    says: /Add `(users people: Person)` under `app`, with `(table people: Person)` and `(role: a \| b)` in the type/,
    after: (text, users, table, role) => swap(swap(text, 'app "A"\n', `app "A"\n  ${users}\n`), 'allow admin', 'allow a') + `\ntype Person\n  id: Id\n  email: Email\n  ${role}\n\n${table}\n`,
  },
  {
    name: 'a `users` type stored under another name',
    before: 'app "A"\n  users people: Person\n  home Home\n\ntype Person\n  id: Id\n  email: Email\n  role: a | b\n\ntable persons: Person\n\nscreen Home\n  text "x"\n',
    says: /write `(users persons: Person)`/,
    after: (text, code) => line(text, 'users people', code!),
  },
  {
    name: 'a screen that needs a value and starts the app',
    before: 'app "A"\n  home Home\n\nscreen Home(q: Text)\n  text q\n',
    says: /Write `(.+?)` in `screen Home`/,
    after: (text, code) => swap(text, 'screen Home(q: Text)', `screen Home(${code})`),
  },
  {
    name: 'a screen reading the role',
    before: program('  data all = GET /all\n  text "{count(all)}"', 'api GET /all\n  allow boss\n  return orders\n'),
    says: /Write `data all = GET \/all (when user\.role == boss)`/,
    after: (text, code) => swap(swap(text, 'GET /all\n  text', `GET /all ${code}\n  text`), '"{count(all)}"', '"{count(all ?? orders)}"'),
  },
  {
    name: 'a role beside a `data` of its name',
    before: program('  data staff = GET /orders\n  data all = GET /all\n  text "{count(all)} {count(staff)}"', 'api GET /all\n  allow staff\n  return orders\n'),
    says: /Write `data all = GET \/all (when user\.role == staff)`/,
    after: (text, code) => swap(swap(text, 'GET /all\n  text', `GET /all ${code}\n  text`), '{count(all)}', '{count(all ?? orders)}'),
  },
  {
    name: 'data loaded under a condition already',
    before: program('  state on: Bool = false\n  toggle on "On"\n  data all = GET /all when on\n  text "{count(all ?? orders)}"', 'api GET /all\n  allow boss\n  return orders\n'),
    says: /Write `data all = GET \/all when on (and user\.role == boss)`/,
    after: (text, code) => swap(text, 'when on', `when on ${code}`),
  },
  {
    name: 'rows with a form and nothing to tell them apart, built from items',
    before: program('  data all = GET /titles\n  list t in all\n    form "Go" -> POST /a\n      field ref: Text "Ref"', `${post('  return ref')}\napi GET /titles\n  allow signedIn\n  return o in orders: {title: o.ref}\n`),
    says: /add `(id: o\.id)`/,
    after: (text, id) => swap(text, '{title: o.ref}', `{${id}, title: o.ref}`),
  },
  {
    name: 'rows with a form and items of a type with no `id`',
    before: program('  data all = GET /titles\n  list t in all\n    form "Go" -> POST /a\n      field ref: Text "Ref"', `${post('  return ref')}\ntype Title\n  title: Text\n\napi GET /titles\n  allow signedIn\n  return o in orders: {title: o.ref} as Title\n`),
    says: /Add `(id: Id)` to `type Title`/,
    after: (text, id) => swap(swap(text, 'type Title\n  title: Text', `type Title\n  ${id}\n  title: Text`), '{title: o.ref}', '{id: o.id, title: o.ref}'),
  },
  {
    name: 'a list built without naming its item',
    before: program('  data all = GET /titles\n  text "{count(all.open)}"', 'api GET /titles\n  allow signedIn\n  return {open: orders: {id: o.id}}\n'),
    says: /Write `(open: o in orders: \{…\})`/,
    after: (text) => swap(text, 'open: orders:', 'open: o in orders:'),
  },
  {
    name: 'two words for two values',
    before: program('  list o in orders\n    text o.status ? "a" : "b"'),
    says: /`("a" if .+? else "b")`/,
    after: (text, code) => swap(text, 'o.status ? "a" : "b"', code!.replace('o.status', 'o.total > 0')),
  },
  {
    name: 'an api that returns nothing',
    before: program('  data all = GET /all\n  text "x"', 'api GET /all\n  allow signedIn\n  require 1 == 1 else 404\n').replace('data all = GET', 'data all: [Order] = GET'),
    says: /Add `(return)` to it/,
    after: (text, code) => swap(text, 'require 1 == 1 else 404', `${code} orders`),
  },
  {
    name: 'data of an api that returns nothing',
    before: program('  data all = GET /all\n  text "x"', 'api GET /all\n  allow signedIn\n  require 1 == 1 else 404\n'),
    says: /give the api a `(return)`/,
    after: (text, code) => swap(text, 'require 1 == 1 else 404', `${code} orders`),
  },
  {
    name: 'data of an api outside the project',
    before: program('  data all = GET /nowhere\n  text "{count(all)}"'),
    says: /write its type: `data all: (Type) = GET \.\.\.`/,
    after: (text) => swap(text, 'data all = GET /nowhere', 'data all: [Order] = GET /orders'),
  },
  {
    name: 'a name nothing changes, sent',
    before: program('  state ref: Text = "a"\n  button "Send" -> POST /a {ref: ref}', post('  return ref')),
    says: /write a form, and take out `state ref`:\n`(.+)`\n {2}`(.+)`/,
    after: (text, form, field) => line(line(text, 'state ref'), 'button "Send"', form!, `  ${field!}`),
  },
  {
    name: 'an id nothing changes, sent',
    before: program('  state who: Id?\n  button "Send" -> POST /a {who: who}', 'api POST /a\n  allow signedIn\n  input who: Id?\n'),
    says: /Write the value in the body, `(\{who: .+?\})`, and take out `state who`/,
    after: (text, code) => swap(line(text, 'state who'), '{who: who}', code!),
  },
  {
    name: 'a `users` type written for its table',
    before: 'app "A"\n  users Person\n  home Home\n\ntype Person\n  id: Id\n  email: Email\n  role: a | b\n\ntable people: Person\n\nscreen Home\n  text "x"\n',
    says: /`users` is written `users table: Type`/,
    after: (text) => swap(text, 'users Person', 'users people: Person'),
  },
  {
    name: 'a `users` type that names no table',
    before: 'app "A"\n  users staff: Person\n  home Home\n\ntype Person\n  id: Id\n  email: Email\n  role: a | b\n\ntable people: Person\n\nscreen Home\n  text "x"\n',
    says: /write `(users people: Person)`/,
    after: (text, code) => swap(text, 'users staff: Person', code!),
  },
  {
    name: 'a theme that is no colour',
    before: 'app "A"\n  home Home\n  theme "teal"\n\nscreen Home\n  text "x"\n',
    says: /such as `(theme "#0f766e")`/,
    after: (text, code) => swap(text, 'theme "teal"', code!),
  },
  {
    name: 'a theme that is no character',
    before: 'app "A"\n  home Home\n  theme "#0f766e" round\n\nscreen Home\n  text "x"\n',
    says: /Write `(soft)` or `sharp`/,
    after: (text, code) => swap(text, 'round', code!),
  },
  {
    name: 'a value of the address that may be `none`',
    before: program('  state q: Text? = none\n  data found = GET /find/{q}\n  text "{count(found ?? orders)}"', 'api GET /find/{key}\n  allow signedIn\n  return o in orders where o.ref == key\n'),
    says: /Check it with `(q != none)`/,
    after: (text, code) => swap(text, 'GET /find/{q}\n', `GET /find/{q} when ${code}\n`),
  },
  {
    name: 'a text that starts empty, sent in the address',
    before: program('  state q: Text = ""\n  search q "Q"\n  data found = GET /find?q={q}\n  text "{count(found)}"', 'api GET /find\n  allow signedIn\n  input q: Text\n  return o in orders where o.ref == q\n'),
    says: /Write `(input q: Text\?)`/,
    after: (text, code) => swap(text, '  input q: Text\n  return o in orders where o.ref == q\n', `  ${code}\n  return o in orders where q == none or o.ref == q\n`),
  },
  {
    name: 'a blank text in a body',
    before: program('  button "Send" -> POST /a {ref: ""}', post('  return 1')),
    says: /write `(input ref: Text\?)` there/,
    after: (text, code) => swap(text, '  input ref: Text\n', `  ${code}\n`),
  },
  {
    name: '`{}` of a type with required fields',
    before: program('', 'api GET /a/{id}\n  allow signedIn\n  load o: Order = id\n  return o when o.qty > 0\n  return {}\n'),
    says: /Write them `(Type\?)`/,
    after: (text) => swap(text, '  return {}\n', '  return o\n'),
  },
  {
    name: 'a field left out of what `add` is given',
    before: program('', post('  add o: Order = {ref: ref, email: user.email}')),
    says: /leaves out `(total: Money)`, `(qty: Number)`, `(status: open \| done)`, `(day: Date)`/,
    after: (text) => swap(text, 'email: user.email}', 'email: user.email, total: 0, qty: 1, status: open, day: today}'),
  },
  {
    name: 'an icon by another name',
    before: program('  icon delete', ''),
    says: /Write `(\w+)`\./,
    after: (text, code) => swap(text, 'icon delete', `icon ${code}`),
  },
  {
    name: 'items with an `Id` field and no `id`',
    before: program(
      '  form "Send" -> POST /a\n    rows lines from r in rows: r.ref\n      field qty: Number "Qty" required',
      'type Line\n  orderId: Id\n  qty: Number\n\napi GET /rows\n  allow signedIn\n  return o in orders: {orderId: o.id, ref: o.ref}\n\napi POST /a\n  allow signedIn\n  input lines: [Line]\n',
    ).replace('  data orders = GET /orders\n', '  data rows = GET /rows\n'),
    says: /`(field orderId: Id = r\.orderId)`/,
    after: (text, code) => line(text, 'field qty', code!, 'field qty: Number "Qty" required'),
  },
  {
    name: 'a name among choice words',
    before: program('', 'api GET /a\n  allow signedIn\n  return o in orders: {kind: late if o.qty > 1 else duee if o.qty > 0 else due, on: o.day}\n').replace('  status: open | done\n', '  status: open | done | late | due\n'),
    says: /declare the type, `(type Row)` with `(kind: .+?)`, and write `\{\.\.\.\} (as Row)` around/,
    after: (text, type, field, as) => swap(swap(text, 'else due, on: o.day}', `else due, on: o.day} ${as}`), '\nscreen Home', `\n${type}\n  ${field}\n  on: Date\n\nscreen Home`),
  },
  {
    name: 'a field an object written out leaves out',
    before: program('', 'type Line\n  ref: Text\n  qty: Number\n\napi POST /a\n  allow signedIn\n  let lines = [{ref: "a"}]\n  add made: Box = {line: lines}\n\ntype Box\n  id: Id\n  line: [Line]\n\ntable boxes: Box\n'),
    says: /Add `(qty)`: every field of `Line` is written/,
    after: (text, code) => swap(text, '[{ref: "a"}]', `[{ref: "a", ${code}: 1}]`),
  },
  {
    name: '`as` for a reply with nothing in it',
    before: program('  button "Send" -> POST /a as r then toast "{r}"', 'api POST /a\n  allow signedIn\n  require 1 == 1 else 404\n'),
    says: /take `(as r)` away/,
    after: (text, code) => swap(swap(text, ` ${code}`, ''), '{r}', 'done'),
  },
  {
    name: '`&&`',
    before: program('  text "x" when true && true'),
    says: /Write `(and)`, not/,
    after: (text, code) => swap(text, '&&', code!),
  },
  {
    name: '`===`',
    before: program('  text "x" when 1 === 1'),
    says: /Write `(==)`, not/,
    after: (text, code) => swap(text, '===', code!),
  },
  {
    name: '`delete` of another language',
    before: program('', 'api DELETE /a/{id}\n  allow signedIn\n  load o: Order = id\n  delete o\n'),
    says: /Write `(remove o)`/,
    after: (text, code) => swap(text, 'delete o', code!),
  },
  {
    name: '`fail` of another language',
    before: program('', post('  fail "No" when ref == "x"')),
    says: /write `(require .+? else "No")`/,
    after: (text, code) => swap(text, 'fail "No" when ref == "x"', code!),
  },
  {
    name: '`? :`',
    before: program('  list o in orders\n    text o.total > 1 ? "a" : "b"'),
    says: /Write `(.+)`\./,
    after: (text, code) => swap(text, 'o.total > 1 ? "a" : "b"', code!),
  },
  {
    name: 'a limit the menu needs, on a page title that waits for data',
    before: 'site "S"\n  menu Home, Doc\n\ntable docs: Doc\n\ntype Doc\n  id: Id\n  name: Text\n\napi GET /docs\n  allow anyone\n  return docs\n\npage Home at "/"\n  text "x"\n\npage Doc at "/doc"\n  data all = GET /docs\n  title "{count(all)}"\n  text "x"\n',
    says: /Write `(title "\.\.\.")` as plain text/,
    after: (text, code) => swap(text, 'title "{count(all)}"', code!.replace('...', 'Docs')),
  },
  {
    name: 'a page parameter the address has not',
    before: 'site "S"\n\npage Home at "/"\n  text "x"\n\npage Doc at "/doc/{name}"\n  text "x"\n',
    says: /write `(page Doc\(name: Text\) at )"\.\.\."`/,
    after: (text, code) => swap(text, 'page Doc at ', code!),
  },
  {
    name: 'a parameter that is not in the address',
    before: 'site "S"\n\npage Home at "/"\n  text "x"\n\npage Doc(name: Text) at "/doc"\n  text name\n',
    says: /add `(\/\{name\})` to it/,
    after: (text, code) => swap(text, '"/doc"', `"/doc${code}"`),
  },
  {
    name: 'a value the screen never changes',
    before: program('  state pick: [Text] = []\n  button "Send" -> POST /a {refs: pick}', post('  return refs', '  input refs: [Text]')),
    says: /Write the value in the body, `\{(refs: .+?)\}`, and take out `(state pick)`/,
    after: (text, code) => swap(line(text, 'state pick', ''), 'refs: pick', code!),
  },
  {
    name: 'an input of the name of a part of the path',
    before: program('', 'api POST /a/{id}\n  allow signedIn\n  input id: Text\n  return id\n'),
    says: /Remove this `(input)`/,
    after: (text) => line(text, '  input id', ''),
  },
  {
    name: 'an update after removing the same order',
    before: program('', 'api POST /a/{id}\n  allow signedIn\n  load o: Order = id\n  remove o\n  set o.qty = 1\n  return true\n'),
    says: /Move this `(set)` before `(remove o)`/,
    after: (text, set, remove) => swap(text, '  remove o\n  set o.qty = 1\n', `  ${set} o.qty = 1\n  ${remove}\n`),
  },
  {
    name: 'a step on what was removed above',
    before: program('', 'flow f(o: Order)\n  remove o\n  send email to o.email "S" "B"\n'),
    says: /Move it before `(remove o)`/,
    after: (text) => swap(text, '  remove o\n  send email to o.email "S" "B"\n', '  send email to o.email "S" "B"\n  remove o\n'),
  },
  {
    name: 'a `GET` that writes',
    before: program('', 'api GET /a/{id}\n  allow signedIn\n  load o: Order = id\n  set o.qty = 1\n'),
    says: /Make this api a `(POST)`/,
    after: (text, code) => swap(text, 'api GET /a/{id}', `api ${code} /a/{id}`),
  },
  {
    name: 'a `wait` in an api',
    before: program('', 'api POST /a/{id}\n  allow signedIn\n  load o: Order = id\n  wait 1d\n'),
    says: /Put it in a `(flow)` and `(run)` that/,
    after: (text, flow, run) => `${swap(text, '  wait 1d\n', `  ${run} later(o)\n`)}\n${flow} later(o: Order)\n  wait 1d\n`,
  },
  {
    name: '`send` in an api',
    before: program('', 'api POST /a/{id}\n  allow signedIn\n  load o: Order = id\n  send email to o.email "S" "B"\n'),
    says: /Put it in a `(flow)` and `(run)` that/,
    after: (text, flow, run) => `${swap(text, '  send email to o.email "S" "B"\n', `  ${run} later(o)\n`)}\n${flow} later(o: Order)\n  send email to o.email "S" "B"\n`,
  },
  {
    name: 'a type that takes its own fields',
    before: program('', 'type A\n  ...B\n  id: Id\n\ntype B\n  ...A\n'),
    says: /Take out one of these `(\.\.\.)` lines/,
    after: (text) => swap(text, 'type B\n  ...A\n', 'type B\n  id: Id\n'),
  },
  {
    name: '`data` of an api that replies nothing',
    before: program('  data gone = GET /a', 'api GET /a\n  allow signedIn\n  require 1 == 1 else 404\n'),
    says: /give the api a `(return)`/,
    after: (text, code) => swap(text, 'require 1 == 1 else 404\n', `require 1 == 1 else 404\n  ${code} 1\n`),
  },
  {
    name: '`data` that reads what is declared below',
    before: program('  data one = GET /a/{count(two)}\n  data two = GET /orders', 'api GET /a/{n}\n  allow signedIn\n  return n\n'),
    says: /Move `(data two)` above it/,
    after: (text) => swap(text, '  data one = GET /a/{count(two)}\n  data two = GET /orders\n', '  data two = GET /orders\n  data one = GET /a/{count(two)}\n'),
  },
  {
    name: '`in` of a text',
    before: program('  list o in orders\n    text "x" when "a" in o.ref'),
    says: /use `(contains)`/,
    after: (text, code) => swap(text, '"a" in o.ref', `o.ref ${code} "a"`),
  },
  {
    name: '`as Type` where nothing is sent',
    before: program('  let x = orders as Order\n  text "{count(x)}"'),
    says: /take `(as Order)` out/,
    after: (text, code) => swap(text, ` ${code}`, ''),
  },
  {
    name: 'a state that is not declared',
    before: program('  list o in orders\n    tick picked o.id "Pick"'),
    says: /Declare it under `screen`: `(state picked: \[Id\] = \[\])`/,
    after: (text, code) => line(text, 'data orders', 'data orders = GET /orders', code!),
  },
  {
    name: 'a word without quotes',
    before: program('  button ready -> toast "x"'),
    says: /Text is written in quotes: `("ready")`/,
    after: (text, code) => swap(text, 'button ready', `button ${code}`),
  },
  {
    name: 'a length of time written apart',
    before: program('  text "x" when now > now + 2 h'),
    says: /written `(2h)`/,
    after: (text, code) => swap(text, '2 h', code!),
  },
  {
    name: '`?? ""` where an `Id` is required',
    before: program('  form "Send" -> POST /a {id: a ?? ""}\n    field a: Id? "P" from o in orders: o.ref', 'api POST /a\n  allow signedIn\n  input id: Id\n'),
    says: /Write `\{(id: a)\}` and add `(required)` to `field a`/,
    after: (text, send, rule) => swap(swap(text, '{id: a ?? ""}', `{${send}}`), 'o.ref\n', `o.ref ${rule}\n`),
  },
  {
    name: 'a list of items shown as a value',
    before: program('  text orders'),
    says: /Write `(\(o in orders: o\.\w+\))` in place of `orders`/,
    after: (text, code) => swap(text, 'text orders', `text ${code}`),
  },
  {
    name: 'a field of a page that is not shown',
    before: 'site "S"\n\napi POST /a\n  allow anyone\n  input n: Number\n\npage Home at "/"\n  form "Send" -> POST /a\n    field n: Number = 1\n',
    says: /give `(n)` a label/,
    after: (text, name) => swap(text, `field ${name}: Number = 1`, `field ${name}: Number "N" = 1`),
  },
  {
    name: 'a `list` with no name for its items',
    before: program('  list orders.all\n    text o.ref'),
    says: /with a name for each item: `(list o in orders)\.all`/,
    after: (text, code) => swap(text, 'list orders.all', code!),
  },
  {
    name: 'a path made from `data` below it',
    before: program('  let top = first(o in all)\n  data one = GET /a/{top.id} when top != none\n  data all = GET /a\n  text "x"', 'api GET /a\n  allow signedIn\n  return orders\n\napi GET /a/{id}\n  allow signedIn\n  load o: Order = id\n  return o\n'),
    says: /Move `(data all)` above `(data one)`/,
    after: (text) => swap(swap(text, '  data all = GET /a\n', ''), '  let top', '  data all = GET /a\n  let top'),
  },
  {
    name: 'a `confirm` with labels of its own on a page',
    before: 'site "S"\n\napi POST /a\n  allow anyone\n  return {}\n\npage Home at "/"\n  button "Go" -> confirm "Sure?" "Yes" "No" then POST /a\n',
    says: /take `("Yes" "No")` out/,
    after: (text, code) => swap(text, ` ${code}`, ''),
  },
  {
    name: 'a `view` with a button, given the day of a typed box',
    before: program('  state d: Date? = none\n  date d "Day" typed\n  use Send(day: d)', `${post('  return {}', '  input day: Date?')}\nview Send(day: Date?)\n  button "Go" -> POST /a {day: day}\n`),
    says: /Put that button in the screen, beside the `(use)`/,
    after: (text) => swap(text, '  use Send(day: d)', '  button "Go" -> POST /a {day: d}'),
  },
  {
    name: '`as "m:ss"` of a DateTime',
    before: program('  list o in orders\n    text now as "m:ss"'),
    says: /write `(now as time)`/,
    after: (text, code) => swap(text, 'now as "m:ss"', code!),
  },
  {
    name: '`as "MM/YYYY"` of a Number',
    before: program('  text 42 as "MM/YYYY"'),
    says: /Write `(today as "MM\/YYYY")`/,
    after: (text, code) => swap(text, '42 as "MM/YYYY"', code!),
  },
  {
    name: '`typed` on a page',
    before: 'site "S"\n\napi POST /a\n  allow anyone\n  input day: Date\n  return {}\n\npage Home at "/"\n  form "Send" -> POST /a\n    field day: Date "Day" typed "DD/MM/YYYY"\n',
    says: /take `(typed "DD\/MM\/YYYY")` out/,
    after: (text, code) => swap(text, ` ${code}`, ''),
  },
  {
    name: 'a role is missing its starting screen',
    before: program('  text "Orders"', 'screen Desk\n  text "Desk"').replace('home Home', 'home boss: Home'),
    says: /Missing home for staff. Write `(home boss: Home, staff: Screen)`/,
    after: (text, code) => swap(text, 'home boss: Home', code!.replace('Screen', 'Desk')),
  },
  {
    name: 'an unknown role for a starting screen',
    before: program('  text "Orders"', 'screen Desk\n  text "Desk"').replace('home Home','home Home, junior: Desk'),
    says: /Write a declared role, as in `(boss: Desk)`/,
    after: (text, code) => swap(text, 'junior: Desk', code!),
  },
  {
    name: 'separate usernames on a new database',
    before: program('  text "Orders"').replace('email: Email', 'username: Text\n  password: Password').replace('Person\n  home', 'Person distinct exact\n  home'),
    says: /new database, use `(users people: Person distinct)` alone/,
    after: (text, rule) => line(text, 'users people', rule!),
  },
  {
    name: 'preserve username case and spaces with one option',
    before: program('  text "Orders"').replace('email: Email', 'username: Text\n  password: Password').replace('Person\n  home', 'Person exact spaces\n  home'),
    says: /Write `(users people: Person exact)` to preserve case and spaces/,
    after: (text, rule) => line(text, 'users people', rule!),
  },
  {
    name: 'preserve username spaces while ignoring case',
    before: program('  text "Orders"').replace('email: Email', 'username: Text\n  password: Password').replace('Person\n  home', 'Person spaces exact\n  home'),
    says: /or `(users people: Person spaces)` to preserve spaces and ignore case/,
    after: (text, rule) => line(text, 'users people', rule!),
  },
  {
    name: 'keeping email sign-in when a whitespace rule needs text usernames',
    before: program('  text "Orders"').replace('users people: Person', 'users people: Person spaces'),
    says: /For email accounts remove `(spaces)` from the `users` line/,
    after: (text, option) => swap(text, `Person ${option}`, 'Person'),
  },
  {
    name: 'an exact field needs a matching input',
    before: program('  form "Apply" -> POST /a\n    field code: Text "Code" exact', post('  return code','  input code: Text')),
    says: /directly to `(input code: Text exact)`/,
    after: (text, code) => swap(text, 'input code: Text', code!),
  },
  {
    name: 'a format on a DateTime',
    before: program('  form "Send" -> POST /a\n    field at: DateTime "At" typed "DD/MM/YYYY"', post('  return {}', '  input at: DateTime')),
    says: /take `(typed "DD\/MM\/YYYY")` out/,
    after: (text, code) => swap(text, ` ${code}`, ''),
  },
  {
    name: 'a length of time on a Date',
    before: program('  form "Send" -> POST /a\n    field n: Date "N" typed "m:ss"', post('  return {}', '  input n: Number')),
    says: /write `(field n: Number "\.\.\." typed "m:ss")`/,
    after: (text, code) => line(text, 'field n', code!.replace('...', 'N')),
  },
  {
    name: '`else` on a field of a page',
    before: 'site "S"\n\napi POST /a\n  allow anyone\n  input n: Number\n  return {}\n\npage Home at "/"\n  form "Send" -> POST /a\n    field n: Number "N" else "No"\n',
    says: /take `(else "\.\.\.")` off `n`/,
    after: (text) => swap(text, ' else "No"', ''),
  },
  {
    name: '`else` on an `input`',
    before: program('  text "x"', post('  return {}', '  input n: Number min 1 else "No"')),
    says: /here as `(require cond else "\.\.\.")`/,
    after: (text) => line(swap(text, ' else "No"', ''), '  return {}', 'require n >= 1 else "No"', 'return {}'),
  },
  {
    name: '`else` after a default',
    before: program('  form "Send" -> POST /a\n    field ref: Text "Ref" = "a" else "No"', post('  return ref')),
    says: /Move `(else "No")` to follow the label/,
    after: (text, code) => swap(text, '"Ref" = "a" else "No"', `"Ref" ${code} = "a"`),
  },
  {
    name: 'an empty message',
    before: program('  form "Send" -> POST /a\n    field ref: Text "Ref" else ""', post('  return ref')),
    says: /or take `(else)` out/,
    after: (text) => swap(text, ' else ""', ''),
  },
  {
    name: '`add` on `rows ... from`',
    before: program('  form "Send" -> POST /a\n    rows parts from o in orders: o.ref add "More"\n      field n: Number "N"', `type Part\n  n: Number\n\n${post('  return {}', '  input parts: [Part]')}`),
    says: /take `(add "\.\.\.")` out/,
    after: (text) => swap(text, ' add "More"', ''),
  },
  {
    name: 'a picture that anyone would be sent',
    before: program('  text "x"', 'type Tool\n  id: Id\n  photo: Photo?\n\ntable tools: Tool\n\napi GET /t\n  allow anyone\n  return tools\n\n'),
    says: /Write `(photo: Photo\? public)` in `type Tool`/,
    after: (text, field) => line(text, 'photo: Photo?', field!),
  },
  {
    name: 'a `set` that an untouched box would turn into a removal',
    before: program('  text "x"', 'type Tool\n  id: Id\n  photo: Photo?\n\ntable tools: Tool\n\napi POST /t/{id}\n  allow signedIn\n  input photo: Photo?\n  load t: Tool = id\n  set t.photo = photo\n\n'),
    says: /Add `(when <it> != none)`/,
    after: (text, rule) => swap(text, 'set t.photo = photo', `set t.photo = photo ${rule!.replace('<it>', 'photo')}`),
  },
  {
    name: 'a `let` in a flow that holds a picture',
    before: program('  text "x"', 'type Tool\n  id: Id\n  photo: Photo?\n\ntable tools: Tool\n\nflow f(id: Id)\n  let t = first(q in tools where q.id == id)\n  require t != none else "Gone"\n  add c: Tool = {photo: t.photo}\n\n'),
    says: /Read one item with `(load t: Tool = id)`/,
    after: (text, load) => swap(text, 'let t = first(q in tools where q.id == id)\n  require t != none else "Gone"', load!),
  },
];

test('the code each message shows compiles where it says to put it', async (t) => {
  for (const entry of CASES) {
    await t.test(entry.name, () => {
      const messages = said(entry.before);
      const found = messages.map((message) => entry.says.exec(message)).find((match) => match);
      assert.ok(found, `the message is not said:\n${messages.join('\n')}`);
      seen.push(found.input);
      const fixed = entry.after(entry.before, ...found.slice(1));
      assert.deepEqual(said(fixed), [], fixed);
    });
  }
});

/** Messages with code to write and no row above: by a few words of the line that says it, and why. */
const EXEMPT: [file: string, words: string, why: string][] = [
  ['check-calls.ts', 'which leaves it out, but', 'a `none` in the address is first said by the checker, which has a row'],
  ['check-calls.ts', 'The address holds it already', 'needs an address that both holds and takes a name'],
  ['check-calls.ts', 'on the field.` : `Add', 'a form takes its inputs\' rules by itself'],
  ['check-calls.ts', "to the field, or write", 'a form makes a required input\'s field required by itself'],
  ['check-calls.ts', 'in the body.', 'compiled in v18.test.ts'],
  ['check-site.ts', "of content is the file", 'needs content files'],
  ['checker.ts', 'rows\\` line write', 'compiled by the `rows ... from` tests of practice.test.ts'],
  ['checker.ts', 'Write \\`${foreign}\\`', 'a row covers `null`; the others are read the same way'],
  ['checker.ts', 'above \\`data ${entry.name.name}', 'a row covers it: its words are too short to be told by'],
  ['checker.ts', 'if (near)', 'applied as a fix, which the fix tests compile'],
  ['checker.ts', 'A page has no components of your own', 'shows no whole line of code'],
  ['checker.ts', 'and this project has no', 'the code is a whole api, which is the program\'s to say'],
  ['lexer.ts', 'Write \\`${value}\\`', 'rows cover `&&` and `===`'],
  ['parse-server.ts', 'Write \\`remove ${gone}\\`', 'a row covers it'],
  ['parser.ts', 'There is no \\`? :\\`', 'a row covers it'],
  ['checker.ts', 'is not shown, so nothing is typed', 'shows no line of code'],
  ['parser.ts', 'There are no methods', 'compiled in practice.test.ts'],
  ['parser.ts', 'in quotes here. Write', 'applied as a fix, which fix.test.ts compiles'],
  ['parser.ts', 'label comes before its starting value', 'applied as a fix, which fix.test.ts compiles'],
  ['checker.ts', 'Write \\`limit floor(', 'a row covers it: its words are too short to be told by'],
  ['checker.ts', 'For the time of day of a', 'rows cover both formats: the words are too short to be told by'],
  ['checker.ts', 'which is only written', 'what is done with a password, not code to put in'],
  ['project.ts', 'in app.json (with your own words)', 'JSON for app.json, not Lakon: v26.test.ts checks what passes'],
];

/** Lines whose code no row has put in place yet. A new message has to be a row, or join a list here. */
const UNTRIED: [file: string, words: string][] = [
  ['check-app.ts', 'where signed-in people start'],
  ['check-server.ts', 'Give the input a fixed'],
  ['check-server.ts', 'works on a table, and no table holds'],
  ['check-server.ts', 'leaves out ${missing'],
  ['check-server.ts', 'later, so pass one that is stored'],
  ['check-site.ts', 'loads or sends, which an'],
  ['checker.ts', 'Give them an'],
  ['checker.ts', 'Put it inside quotes'],
  ['checker.ts', 'Write the date first'],
  ['checker.ts', 'it keeps what it changes on the screen'],
  ['checker.ts', 'cannot take an action'],
  ['checker.ts', 'broken'],
  ['checker.ts', 'On a page the address is made'],
  ['checker.ts', 'A form of a page sends a field'],
  ['checker.ts', 'which is inside it'],
  ['checker.ts', 'on pages and on screens'],
  ['cli.ts', 'is not a Lakon project'],
  ['parse-server.ts', 'An api is written'],
  ['parse-server.ts', 'names the item and its type'],
  ['parser.ts', 'if (count === 1)'],
  ['parser.ts', 'const written ='],
  ['parser.ts', 'round(x, decimals)'],
  ['parser.ts', 'is written \\`name: value\\`'],
  ['parser.ts', 'goes on \\`button\\`'],
];

/** Words that lead to code in a message. */
const VERBS = /\b(Write|write|Add|add|Put|Check it with|Name it|Send|Declare|declare|Take|take|Use|use|Make|make|Move|Remove|remove|Give|give|is written)\b[^`"]{0,25}\\`/;

test('every message that shows code to write has a row above, or says why not', () => {
  const missing: string[] = [];
  for (const file of readdirSync(new URL('../src', import.meta.url))) {
    for (const text of readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').split('\n')) {
      if (!VERBS.test(text) || /^\s*(\/\/|\/\*\*|\*)/.test(text)) continue;
      // The written words around what is filled in, long enough to tell one message from another.
      const parts = text.split(/\$\{[^{}]*(?:\{[^{}]*\})?[^{}]*\}|\\`|`/).filter((part) => (part.length > 14) && part.length > 8);
      if (seen.some((message) => parts.some((part) => message.includes(part)))) continue;
      if (![...EXEMPT, ...UNTRIED].some(([name, words]) => name === file && text.includes(words))) missing.push(`${file}: ${text.trim()}`);
    }
  }
  assert.deepEqual(missing, []);
});
