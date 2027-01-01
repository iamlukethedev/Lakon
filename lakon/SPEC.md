# Lakon v0.8.0

Types span files. No custom functions or screen/page loops.

## Layout

One statement per line, 2-space indents. `#` comments. In `"..."`, `{expr}` inserts a value, dates as "1 Feb 2027"; escape `\"` and `\{`.

## Types

`Text` `Number` `Bool` `Money` `Date` `DateTime` `Id` `Email` `Url`, lists `[T]`, optional `T?`, choices `a | b`. `Money` rounds results, rejects inputs beyond 2 decimals. Use `fund * (part / total)`. `Email` is already checked and lowercased; `Url` starts `https://`. Missing: `T?`, never a choice `none`.

```
type Order
  id: Id
  status: open | shipped
  notes: Text? max 500
```

`min`, `max` and `whole` (`Number`, `Money`) on type fields apply to inputs (400), including lists, and forms filling them. Text and list limits count length.

## Expressions

- `order.total`, `a if cond else b`, `none`, `now`, `today`. Tightest first: `* /`, `+ -`, `== != < <= > >=` `in` `contains` `startsWith` `endsWith`, `not`, `and`, `or`, `??`, `as`, `if else`.
- Choices are bare words: `order.status == open`. Text (including server output) displays `onRoute` as "On route", or its declared label (`kind: check-up "Check-up" | visit`). Label every custom choice before the field. Avoid empty labels. `field shade: amber | blue? "Shade"` offers None. `as word` (choice) and `as iso` (date) give them as stored.
- Arithmetic with `none` gives `none`. Check a `T?` with `!= none` before `< <= > >=` and wherever a value is needed (`d.swap.status == open` proves `d.swap` exists). `==`, `in` and `contains` need no check. `when x != none` checks the whole line. Showing `none` shows nothing; lists join with ", ". `a ?? b` defaults missing values (choice with Text fallback shows labels).
- `DateTime` displays locally and compares to `Date` or `today` by local day (server's in APIs/flows). For shared clocks, use `Date` and minutes since midnight (`Number`, `as "HH:mm"`). Add or subtract `s` `m` `h` `d` `w` `mo` `y`: `today - 7d`, `now + 2h`, `today + 1mo` (or that month's last day). `day + (n * 1d)` works too. `Date` plus `h` or `m` gives `DateTime`.
- `text contains text`, `startsWith` and `endsWith` ignore case; `search` trims input. `x in [a, b]` tests membership; `x not in list` too.
- Lists: `o in orders where o.total > 5 sort o.paid, o.createdAt desc` (parts optional; `false` sorts first, choices in declaration order, text ignoring case; by date `desc`, last added first). `limit 5` keeps five (expressions allowed). Whole amounts count.
- Lists: `[1, 2]`, `[{name: "A", size: 2}]`, `xs + ys`. Object: `let totals = {open: 2, late: 1}`. Filtered lists allow brackets. After `let xs = x in items where ...`, `return {a: xs: {id: x.id}}` reuses `x`. Fields of `T?` may be `none`. Compare rows by id, scalar lists by ordered value. Number lists compare lexicographically, shorter prefix first.
- Map with `:`: `b in books sort b.title: {title: b.title, stars: avg(r in reviews where r.book == b.id: r.stars)}`, or `b in books: b.title`. `unique(<list>)` drops repeats; `flat(x in list: x.tags)` flattens lists. `range(1,3)` and `dates(a,b)` include endpoints.
- `count(list)`, `any(list)` (nonempty), `any(o in orders where ...)`; `sum`, `avg`, `min`, `max` like `sum(i in items: i.price)` or `max(scores)`; `first(list)` gives item or `none`. Missing lists count as empty. Aggregates skip missing values. Only `sum`, `count` default to zero. `min(a, b)` and `max(a, b)` take values.
- `days(a,b)`, `hours(a,b)` (missing dates give `none`), `round(x)` whole, `round(x, 1)` one decimal, `floor(x)`, `ceil(x)`, `sqrt(x)` (negative gives 0). `weekday(d)` Monday=1…Sunday=7; `year(d)` `month(d)` `hour(t)` `minute(t)`. `lower(text)` `upper(text)` `replace(text, " ", "")`; `length(text)` characters, `count(split(text))` words. `codepoints(text)` Unicode numbers (case-sensitive sort), `split(text)` whitespace-separated words (both [] if missing), `split(text, ",")` parts, `split(text, "")` characters. `join(list, " ")`. `plural(n, "flow")` is "1 flow", "2 flows" (`plural(n, "person", "people")`); Nonempty ASCII `letters(text)`, `digits(text)`, `alphanumeric(text)`. `integer(text)` ASCII digits → safe whole Number or `none`; `integer("2.52",3)` → 2520, rejects extra decimals. Division by zero gives 0.
- `as`: `money` (£1,234.50, app `currency`, else GBP; `money whole` drops .00) `percent` (0.25→25%) `decimal` (1 place) `decimal 2` `decimal 3` `grouped` (1,234.5) `word` `date` (1 Jan 2027) `"DD MMM YYYY"` (01 Jan 2027) `longDate` (1 January 2027) `iso` (2027-02-14) `time` (09:00) `datetime` `ago` `weekday` (Mon) `month` (Jan)

## Screens

```
screen Name(id: Id)
  title "..."
  data order = GET /orders/{id}
  state filter: open | shipped = open
  let late = d in deliveries where d.dueAt < now
  <views>
```

`data` loads on open/path changes. `when cond` skips to `none` (empty lists). Paths/conditions await dependencies. Automatic loading, errors, retries, refresh and live updates. Inputs or (screens) `set` edit `state`. Screen `state opened: Report = latest` keeps the first reply. Fixed replies can seed paths. Repeat identical `shared filter: open | shipped = open` across app screens to sync until sign-out. `let` names expressions/lists, loads only the chosen branch, works in paths.

Screen parameters allow `T?`.

### Views

| View | Notes |
|---|---|
| `text expr` | |
| `badge expr` | |
| `image expr "What it shows"` | picture from an `https` address or `/files/...` in a `Text`; nothing when `none`. Styles `round`, `wide`, `small` |
| `stat "Label" expr` | number tile |
| `bars x in list: labelExpr, valueExpr` | bar chart; or name each bar, `bars "Open" a, "Late" b` |
| `progress value, goal` | bar filled to value / goal |
| `button "Label" -> action` | disabled while its action runs |
| `search name "Placeholder"` | edits a `Text` state |
| `select name "Label"` | edits a choice state. `state s: open \| done? = none` includes "All" (`none`). `from unique(c in courts: c.kind)` offers list values for `Text?` state |
| `toggle name "Label"` | edits `Bool` state. Optional `-> POST /save {value: name}` sends new value |
| `row` `column` `card` `grid 2` | hold child views; take no action |
| `section "Title"` | titled group of child views |
| `list <list>` | repeats per item. Tap `-> action`. `empty "..."` inside or after; a `none` list has none. `list <list> numbered` shows 1, 2, 3 |
| `use Name(prop: expr)` | a `view`; in an app, also your component `components/Name.tsx` |
| `icon name` | a small drawing; also after `button "Label"`, `badge`, `stat` and `section` |

A label may be a value without quotes: `section s.name`. Any view can end with style words, then `when cond` to show it only if true and `-> action` if it takes one, in either order; `when` after `->` on a `list` rules only the tap (`where` picks rows).
Style words: `title` `heading` `small` `bold`, `muted` `success` `warning` `danger`, `spread` (push a row's children apart). Colours work on `text`, `badge`, `stat` and `progress`, and `danger` also on `button`. A style can depend on a value: `danger if x else muted`. A button also takes `disabled if q == ""`: it shows, but cannot be pressed. `button "Full" disabled` needs no action. In one block the first button is filled and later ones quiet.

Icons: `arrow bell book box calendar cart chart chat check clock close code download edit eye file filter fire flag heart help home inbox info link list lock mail menu money phone pin play plus refresh search send settings share star tag ticket tool trash truck user users warning wave thermometer sun moon cloud rain drop wind leaf bolt camera image video music mic bookmark upload logout key shield map compass globe anchor car plane coffee food gift bag card wallet briefcase building clipboard folder grid trophy award target activity minus`

`view` names views to `use` in screens and other views, never itself. It takes parameters and `let`, no `data`, `state`, `form` or field.

```
view TaskCard(t: Task, note: Text?)
  card
    text t.name bold
    text note
```

### Actions

Join steps with `then`. A failed step stops the chain and shows its error.

- `go Screen(arg)`
- `POST /path {field: expr}` (also `PUT` `PATCH`). Bare choices send text. `GET /path?ids={picked}` (also `DELETE`) repeats keys for lists, omits `none` and empty lists.
- Data reloads after a successful request.
- `confirm "Question?"` stops if declined. `toast "Message"` or `toast reply.message` fades.

### Forms

```
form "Save" -> POST /orders then toast "Saved"
  field email: Email "Email" required
  field due: Date "Due" = today required min today
  field kind: standard | express "Kind" = standard
  field notes: Text? "Notes" lines 4 max 500
```

Forms send visible non-path fields unless overridden. Errors below fields. Full submissions reset on success. Loaded defaults retain submitted values. Use `Text` `Number` `Money` `Bool` `Date` `DateTime` `Email` `Url` or choices. For items use `field court: Id "Court" from c in courts: c.name required`. That list cannot read other fields. Unlabelled `=` fields are sent invisibly. Field order: name, type, label, `= default`, rules (`required` `min` `max` `whole` `lines`, any order), `when cond`. Numbers allow fractions unless `whole`. Input rules apply automatically. Text trims by default. False `when` skips validation and sending. Empty optional fields send `none`. Actions receive required visible values.

## APIs

```
table orders: Order

api GET /orders
  allow staff
  input status: open | shipped?
  return o in orders where status == none or o.status == status sort o.createdAt desc: {...o, old: o.createdAt < today}

api POST /orders
  allow staff
  input email: Email
  input notes: Text? max 500
  add order: Order = {email: email, notes: notes, status: open, createdAt: now}
  return order

api POST /orders/{id}/ship
  allow dispatcher, admin
  load order: Order = id
  require order.status == open else "Order is not open"
  set order.status = shipped
  run notify(order)
  return order
```

- `table name: Type` lists rows with `id: Id` in APIs/flows. Avoid `input` name clashes. One table per type. Any id fits `Id`.
- `allow` is required: roles or `signedIn` (both need `users`), or `anyone`.
- `input name: Type` takes `min`, `max`, `whole`, `= default`. GET/DELETE read query values or lists, others the body. Blank Text needs `Text?`. Choices reject unknown words. For role filters take `Text?` and compare `(o.status as word) == status`. Paths bind `{id}` without checking existence. A replacement `require` must enforce stored limits.
- `load x: Type = id` answers 404 if missing. Leading loads and `require cond else 403` or `404` precede input validation (400). `require cond else "Message"` gives 409, beside the field for one input. Optional status before message: 400/403/404/409. A status alone gives generic text.
- Guard even singletons: `let cfg = first(settings)` then `require cfg != none else 404`. `let x = random(list)` picks one or `none` if empty.
- `add x: Type = {field: expr}` generates `id`. Supply required fields. `set x.field = expr` changes it. `remove x` deletes it. `remove m in movements where m.product == id` deletes matches. Check optional rows like `first(...)` before edits/deletes. `for o in orders where ...` filters once. Recheck inside with `when`.
- In APIs including GET, `collect chosen: [Slot]` starts empty. Inside `for s in slots sort s.start`, read earlier picks and `append chosen = s when not any(p in chosen where p.end > s.start)`.
- `let`, and `when cond` at the end of `add` `set` `remove` `run` `require`, work as in screens.
- `return expr` is the reply; `{...order, total: x}` adds to `order`'s fields (`...Order` in a `type` too). To omit fields, declare a smaller type and `return people as PublicPerson`. `as Type` also works on a `let` and inside another value; an object written for one has no other fields. All replies share fields. `return expr when cond` replies early. `return {} when cond` sends every field as `none`, so each must be `T?`. Requests are serial and atomic. A `GET` api only reads: no `add`, `set`, `remove` or `run`. `run` starts after the reply: change what it shows here.

## Flows

```
flow notify(order: Order)
  wait 10m
  send email to order.email "Shipped" "Order {order.id} is on its way" retry 3
  on fail -> run callCustomer(order)

flow callCustomer(order: Order)
  ask dispatcher "Email failed. Have you called {order.email}?"
  set order.called = true

flow tidy every 1d
  for o in orders where o.status == shipped
    remove o
```

Steps survive restarts, in order. Table arguments and `for` items reload each step. Missing items stop the flow or skip that iteration. `let` snapshots. `wait` takes s/m/h/d. Email and `POST "https://..." {field: expr}` (fixed URL) take `retry n` (n more attempts, increasing delays). `on fail` handles the preceding step then continues, otherwise failure stops the flow or skips that iteration. `ask role "Question?"` needs users, waits for a person, stops on no. API steps `load add set remove run let` work here. Any step takes `when cond`. Recheck `!= none` after wait or ask. Scheduled runs never overlap: intervals (s/m/h/d) start after one interval, `every day at 08:00` or `every monday at 08:00` (any weekday) use server time.
