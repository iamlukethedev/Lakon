# Reference: TypeScript with the app's library and server runtime

React Native screens and a Node server, `strict` TypeScript. Use only the React, React Native and project modules below; nothing can be installed. The app's frame (navigator, sign-in, starting the server) already exists.

```
server/runtime/index.ts   server runtime          (given)
server/people.ts          users table             (given)
server/dates.ts           calendar arithmetic     (given)
server/main.ts            starts the server       (given)
server/server.ts          your server code
src/ui                    component library       (given)
src/shared/api.ts         API client              (given)
src/app/session.tsx       signed-in user          (given)
src/screens.tsx           your screens
```

In `server.ts`, import paths end in `.ts`, types are imported with `type`, and there are no enums or parameter properties.

The import paths, from where your two files go (import only the names you use):

```ts
// server/server.ts
import { flow, route, t, table, HttpError, roundMoney, type Context, type Flow, type Route, type Row, type Table } from './runtime/index.ts';
import { people } from './people.ts';
import { addDays, addMonths, daysBetween, dayOf } from './dates.ts';

// src/screens.tsx
import { useState } from 'react';
import { Alert, View } from 'react-native';
import { api } from './shared/api';
import { useUser } from './app/session';
import { Button, List, QueryScreen, Text, useForm, useQuery } from './ui';
```

`server.ts` must export:

```ts
export const tables: Table<any>[] = [...];  // your tables, without `people`
export const routes: Route[] = [...];
export const flows: Flow<any>[] = [...];    // every flow, or []
```

`screens.tsx` exports each screen as a named function component with exactly the screen's name.

## Server

All from `./runtime/index.ts`: `table`, `t`, `route`, `flow`, `HttpError`, `roundMoney`, and the types `Table`, `Row`, `Route`, `Flow`.

### Values and tables

`t.text()` `t.number()` `t.bool()` `t.money()` (number, kept to 2 decimals; as an `input`, one with more than 2 decimals is refused with 400, and `.min`/`.max` work on it) `t.date()` (`'YYYY-MM-DD'`) `t.dateTime()` (ISO string, UTC) `t.id()` `t.email()` (stored lower case) `t.choice('a', 'b')` `t.list(item)` `t.object(shape)`. All values are JSON: dates are strings.

Modifiers: `.optional()` (value or `null`), `.default(value)`, `.min(n)`, `.max(n)` (bounds for numbers; length for text; number of items for a list), `.whole()` (a number without a fraction).

```ts
export const orders = table('orders', {   // `id: string` is added
  email: t.email(),
  notes: t.text().optional(),
  status: t.choice('open', 'shipped'),
  createdAt: t.dateTime(),
});
type Order = Row<typeof orders>;          // { id: string; email: string; notes: string | null; ... }
```

### Routes

`route(method, path, { allow, input? }, handler)`. `method`: `'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'`. `path` like `'/orders/{id}/ship'`; a literal segment wins over `{param}`.

`allow`: `'anyone'`, `'signedIn'`, or a list of roles such as `['manager', 'staff']`. The runtime answers 401 to nobody and 403 to a wrong role before your handler runs.

`input` names each body field (query value for `GET`/`DELETE`). The runtime trims text, treats empty as missing, checks types and bounds, and answers 400; a field is required unless `.optional()` or `.default()`. Unknown body fields are refused.

`route(method, path, { allow, input, before: (ctx) => { ctx.load(tables.quotes, ctx.params.id); } }, handler)`: `before` runs after `allow` and before bad input is refused, in the same transaction: what it throws (`ctx.load`'s 404, `ctx.fail(msg, 403 or 404)`) wins over the 400. `ctx.inputs` is not available in it. Its `ctx` is therefore not the whole `Context` type: a helper typed to take `Context` cannot be called with it (a type error), so type a helper shared with the handler by what it uses, such as `Pick<Context, 'load' | 'user'>`. (`tables.quotes` stands for your table. Without `before`, bad input is answered 400 before the handler runs, whatever the id.) A boolean query value is `true` or `false`.

The handler is synchronous and runs as one transaction: everything it writes commits, or nothing if it throws. Its return value is the JSON reply (nothing returned: 204). A `GET` cannot write.

`ctx`:

```ts
ctx.params.id                 // path values, strings
ctx.inputs                    // typed from `input`; optional ones are null when absent
ctx.user.id, ctx.user.role    // the caller; null is only possible under 'anyone'
ctx.now                       // ISO date-time string
ctx.today                     // server's local 'YYYY-MM-DD'
ctx.list(table)               // all rows, insertion order; filter and sort in JS
ctx.get(table, id)            // row or null
ctx.load(table, id)           // row, or 404
ctx.add(table, fields)        // returns the new row; optional fields may be omitted
ctx.set(table, row, patch)    // updates and returns the row; null clears an optional field
ctx.remove(table, rowOrId)
ctx.run(flow, args)           // starts a flow once this transaction commits
ctx.require(condition, msg)   // 409 {"error": msg} unless condition holds (does not narrow types)
ctx.fail(msg)                 // throws the 409; `return ctx.fail(msg)` narrows types
throw new HttpError(status, msg)
```

The server's clock can be set from outside: always take the time from `now` / `today`, never `new Date()` or `Date.now()` on the server. `./dates.ts` has `addDays(day, n)`, `addMonths(day, n)` (the same day of the month, or that month's last day), `daysBetween(from, to)` (calendar days) and `dayOf(dateTime)` (its local `'YYYY-MM-DD'`); `addDays(ctx.today, 3)` for example. Other arithmetic is plain JS, e.g. `new Date(Date.parse(ctx.now) - 3_600_000).toISOString()`. To compare a `dateTime` with a calendar day use local days (`dayOf`). `'YYYY-MM-DD'` strings compare and sort as dates. `roundMoney(n)` rounds to 2 decimals as `t.money()` does.

Text comparison in JS is case-sensitive: compare or sort `.toLowerCase()` values where case must not matter. Email values are already lower case. `t.email()` and `rules.email()` also want a dot in the domain (`a@b` is refused). `ctx.require` answers 409; for any other status use `throw new HttpError(status, msg)`, for example `throw new HttpError(400, msg)` for bad input.

```ts
export const routes: Route[] = [
  route('GET', '/orders', { allow: ['staff'], input: { status: t.choice('open', 'shipped').optional() } }, (ctx) =>
    ctx.list(orders)
      .filter((o) => !ctx.inputs.status || o.status === ctx.inputs.status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))),

  route('POST', '/orders', { allow: ['staff'], input: { email: t.email(), notes: t.text().max(500).optional() } }, (ctx) =>
    ctx.add(orders, { ...ctx.inputs, status: 'open', createdAt: ctx.now })),

  // An unknown order answers 404 even when the body is bad.
  route('POST', '/orders/{id}/ship', { allow: ['manager'], input: { note: t.text().max(200).optional() }, before: (ctx) => { ctx.load(orders, ctx.params.id); } }, (ctx) => {
    const order = ctx.load(orders, ctx.params.id);
    ctx.require(order.status === 'open', 'Order is not open');
    ctx.run(notify, { order });
    return ctx.set(orders, order, { status: 'shipped' });
  }),
];
```

### Flows

Durable background work: a fixed list of steps that survives restarts. `flow(name, params, build, options?)`. `params` maps names to tables (pass the row; it is read fresh at each step, and the flow stops if it was deleted) or to `t` values. `{ every: '1d' }` makes a scheduled flow (no params; first run one interval after start; runs never overlap). `{ every: 'day at 08:00' }` or `'monday at 08:00'` runs by the server's clock instead.

Steps (all functions synchronous; `data` has `now`, `today`, `list`, `get`, `add`, `set`, `remove`, `run`):

```ts
step.wait('10m')                                     // s, m, h, d
step.email((vars, data) => ({ to, subject, body }), { retry: 3, onFail: [ ...steps ] })
step.post('https://...', (vars, data) => body, { retry: 3 })
step.do((vars, data) => { ...database changes... }, { retry?, onFail? })
step.when((vars, data) => condition, [ ...steps ])
step.ask('role', (vars) => 'Question?')              // waits for a person; "no" stops the flow
step.load('x', table, (vars, data) => id, (step) => [ ...steps using vars.x ])   // missing row stops the flow
step.add('x', table, (vars, data) => fields, (step) => [ ...steps using vars.x ])
step.let('name', (vars, data) => value, (step) => [ ...steps using vars.name ])
step.each('item', table, (vars, data) => rows, (step) => [ ...steps ], (item, vars, data) => stillWanted)
```

`data` in a step has `list`, `get`, `load`, `add`, `set` and `remove` like `ctx`, plus `data.now`, `data.today` and `data.run(flow, args)`, which starts another flow.

`retry: n` means up to n further attempts with growing delays. When the last attempt fails the flow stops, unless `onFail` is given: then those steps run and it continues. Inside `each`, a failure without `onFail` ends that item only.

```ts
const notify = flow('notify', { order: orders }, (step) => [
  step.wait('10m'),
  step.email(({ order }) => ({ to: order.email, subject: 'Shipped', body: `Order ${order.id} is on its way` }), {
    retry: 3,
    onFail: [step.ask('manager', ({ order }) => `Email failed. Have you called ${order.email}?`)],
  }),
]);

const tidy = flow('tidy', {}, (step) => [
  step.each('o', orders,
    (_, data) => data.list(orders).filter((o) => o.status === 'shipped'),
    (step) => [step.do(({ o }, data) => data.remove(orders, o))]),
], { every: '1d' });
```

### Users

`./people.ts` exports the table `people` (`name`, `email`, `role`: `'employee' | 'approver' | 'member' | 'keeper' | 'resident' | 'contractor' | 'manager' | 'organiser' | 'treasurer' | 'staff'`) and type `Person`. The caller's row is `ctx.get(people, ctx.user.id!)`.

## Client

### Data (`./ui`, `./shared/api`)

```ts
api<T>(path, { method?, body? }): Promise<T>
// Sends JSON with the sign-in token. Throws ApiError { message: the server's message, status }.
errorMessage(error: unknown): string

useQuery<T>(path: string, keep?: string): Query<T>
// Loads when the screen gains focus and when `path` changes; with `path` undefined nothing is asked for. With the same `keep`, old data stays while loading.
// Query<T>: { data: T | undefined; error?: string; refreshing: boolean; refresh(): Promise<void>; retry(): void; setData(data): void }
combineQueries(a: Query<A>, b: Query<B>): Query<[A, B]>

useMutation<V = void>(mutate: (v: V) => Promise<unknown>, options?: { onSuccess?(v: V): void; onMutate?(v: V): (() => void) | void })
  : { run(v: V): Promise<void>; pending: boolean }
// A failure shows the server's message in an alert.
```

Nothing reloads or clears by itself. After a write succeeds, call `await query.refresh()` for every query whose data it changed, and `form.reset()` to empty a form. A query loads again only when the screen gains focus, when its `path` changes, or when asked. A bare `api()` call in a press handler shows nothing when it fails: make writes through `useForm` or `useMutation`, which show the server's message.

A query with `path` undefined never gets data, so `combineQueries` with it (and `QueryScreen` on it) would show loading for ever. For data only some roles may read, keep that query separate and render its `data` when it is there.

### Screens and lists (`./ui`)

```ts
<QueryScreen query={query} scroll? padded?>{(data) => ...}</QueryScreen>
// Shows loading, then error with Retry, or the content; gives pull to refresh.
// Pull to refresh works through the scroll view (`scroll`) or through a List inside: use `scroll` unless the screen is built around one List.
<Screen scroll?>...</Screen>                       // a screen with nothing to load
<List data keyExtractor={(item) => string} renderItem={(item) => element} emptyMessage? scrollable? />
<Text variant?="title|heading|body|caption" tone?={Tone | 'muted'} bold?>
<Card title?>  <Section title>  <Grid columns={n}>  <EmptyState message />
<Badge label={string} tone={Tone} />
<ListRow title subtitle? value? valueTone? caption? emphasized? muted? highlighted? disabled? onPress? onLongPress? />
<StatTile label={string} value={string | number} tone? />
<BarChart data={{ label: string; value: number }[]} emptyMessage? labelLines? />
```

`Tone` is `'neutral' | 'info' | 'success' | 'warning' | 'danger'` (success green, warning amber, danger red). Lay out rows with React Native's `View` and `style={{ flexDirection: 'row', justifyContent: 'space-between' }}`.

### Inputs and forms (`./ui`)

```ts
<Button title onPress variant?="primary|secondary|danger" loading? disabled? accessibilityLabel?
        confirm?={{ title: string; message?: string; confirmLabel: string; cancelLabel?: string }} />  // asks before onPress
<SearchInput value onChangeText placeholder? />
<SegmentedControl options={[{ value, label }]} value onChange label? error? />   // one choice from a few
<TextField label value error? onChange multiline? lines? keyboardType? autoCapitalize? maxLength? />   // value: string
<SwitchField label value onChange />                                              // boolean
<Checkbox label checked onChange />                                               // boolean; for ticking several items of a list, one each over an array in state
<DateField label value onChange minimumDate? time? clearable? />                  // value: Date | undefined
<PickField label options={[{ value, label }]} value onChange error? />            // one of a list, however long, in a sheet; value: string, '' for none

useForm<V>({ initialValues: V, rules?: Rules<V> | ((values: V) => Rules<V>), reinitializeOn?: unknown[],
             onSubmit(values: V): Promise<unknown>, successMessage?: string, keyed?: (keyof V)[] })
  : { values: V; field(name): { value, error, onChange }; submit(): void; submitting: boolean; reset(): void }
// keyed: fields holding one row per item of a loaded list, each row with the item's id as `$key`; typed values stay with their item when the list reloads.
// submit() trims strings, validates, then calls onSubmit. If it throws, the server's message is alerted and the values stay.
// successMessage is alerted after success. A date field's value is a Date: send toISODate(value) for a 'YYYY-MM-DD' input.
// A number typed in a TextField is a string: send Number(value).
rules.required(msg?)  rules.email(msg?)  rules.maxLength(n)  rules.notInPast(msg?)
// a rule is (value) => string | undefined; write others the same way
```

### Formatting (`./ui`)

`formatMoney(n)` (£, 2 decimals), `formatDecimal(n)` (always 1 decimal), `formatPercent(ratio)`, `formatDate(iso)` (date or date-time), `formatTime(iso)`, `formatWeekday(iso)`, `timeAgo(iso)` ("3 days ago"), `toISODate(date)` (local `'YYYY-MM-DD'`; today is `toISODate(new Date())`).

### Navigation and the signed-in user

Each screen receives React Navigation's `navigation` and `route` props: `navigation.navigate(name, params?)`, `navigation.goBack()`, `navigation.setOptions({ title })`, `route.params`. The screen's header title is set up by the app.

```ts
import { useUser, signOut } from './app/session';
const user = useUser(['employee', 'approver', 'member', 'keeper', 'resident', 'contractor', 'manager', 'organiser', 'treasurer', 'staff']);  // { id, role }
```

React Native's `Alert.alert(title, message?, buttons?)` shows a dialog. To ask the person for a word, show a `TextField` and a button (`Alert.prompt` exists on iOS only). `showToast(message)` from `./ui` shows a short message that fades by itself; it shows on a `Screen` or `QueryScreen`.

### Examples

```tsx
export function Orders({ navigation }: { navigation: { navigate(name: string, params?: object): void } }) {
  const query = useQuery<{ id: string; email: string; createdAt: string }[]>('/orders');
  const [search, setSearch] = useState('');
  return (
    <QueryScreen query={query}>
      {(orders) => (
        <>
          <SearchInput value={search} onChangeText={setSearch} placeholder="Search orders" />
          <List
            data={orders.filter((o) => o.email.includes(search.trim().toLowerCase()))}
            keyExtractor={(o) => o.id}
            emptyMessage="Nothing to do"
            renderItem={(o) => (
              <ListRow title={o.email} caption={timeAgo(o.createdAt)} onPress={() => navigation.navigate('Order', { id: o.id })} />
            )}
          />
        </>
      )}
    </QueryScreen>
  );
}

export function NewOrder({ navigation }: { navigation: { goBack(): void } }) {
  const form = useForm({
    initialValues: { email: '', notes: '' },
    rules: { email: [rules.required(), rules.email()] },
    onSubmit: async (values) => {
      await api('/orders', { method: 'POST', body: { email: values.email, notes: values.notes || undefined } });
      Alert.alert('Saved');
      navigation.goBack();
    },
  });
  return (
    <Screen scroll>
      <TextField label="Email" keyboardType="email-address" {...form.field('email')} />
      <TextField label="Notes" multiline {...form.field('notes')} />
      <Button title="Save" loading={form.submitting} onPress={form.submit} />
    </Screen>
  );
}
```
