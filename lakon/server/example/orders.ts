// The Orders example from the spec, written the way generated code should look.
import { flow, route, serve, t, table, type Row } from '../index.ts';

export const orders = table('orders', {
  email: t.email(),
  notes: t.text().optional(),
  status: t.choice('open', 'shipped'),
  createdAt: t.dateTime(),
  called: t.bool().optional(),
});
export type Order = Row<typeof orders>;

export const callCustomer = flow('callCustomer', { order: orders }, (step) => [
  step.ask('dispatcher', ({ order }) => `Email failed. Have you called ${order.email}?`),
  // `set order.called = true when ...`: the check and the change share one transaction.
  step.do(({ order }, data) => {
    if (order.status === 'shipped') data.set(orders, order, { called: true });
  }),
]);

export const notify = flow('notify', { order: orders }, (step) => [
  step.wait('10m'),
  step.email(({ order }) => ({ to: order.email, subject: 'Shipped', body: `Order ${order.id} is on its way` }), {
    retry: 3,
    onFail: [step.do(({ order }, data) => data.run(callCustomer, { order }))],
  }),
]);

const shipped = (order: Order) => order.status === 'shipped';

export const tidy = flow(
  'tidy',
  {},
  (step) => [
    step.each(
      'o',
      orders,
      (_, data) => data.list(orders).filter(shipped),
      (step) => [step.do(({ o }, data) => data.remove(orders, o))],
      // The `where` again: an order that stopped matching meanwhile is left alone.
      shipped,
    ),
  ],
  { every: '1d' },
);

export const routes = [
  route('GET', '/orders', { allow: ['staff'], input: { status: t.choice('open', 'shipped').optional() } }, (ctx) => {
    const { status } = ctx.inputs;
    return ctx
      .list(orders)
      .filter((o) => status === null || o.status === status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }),

  route('POST', '/orders', { allow: ['staff'], input: { email: t.email(), notes: t.text().max(500).optional() } }, (ctx) => {
    const { email, notes } = ctx.inputs;
    return ctx.add(orders, { email, notes, status: 'open', createdAt: ctx.now });
  }),

  route('POST', '/orders/{id}/ship', { allow: ['dispatcher', 'admin'] }, (ctx) => {
    const order = ctx.load(orders, ctx.params.id);
    ctx.require(order.status === 'open', 'Order is not open');
    ctx.set(orders, order, { status: 'shipped' });
    ctx.run(notify, { order });
    return order;
  }),
];

export const config = { tables: [orders], routes, flows: [notify, callCustomer, tidy] };

if (process.argv[1] === import.meta.filename) {
  // Start with: LAKON_SECRET=... node example/orders.ts   (add --dev to trust x-user and x-role on this machine)
  await serve({ ...config, db: process.env.DB ?? 'orders.db', ...(process.argv.includes('--dev') ? { auth: { dev: true as const } } : {}) });
}
