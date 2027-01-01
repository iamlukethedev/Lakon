import { route, table, t, flow, serve, type Config, type Row } from './runtime/index.ts';
import { shiftDays, shiftMonths } from './pure.ts';
import { date, money } from './format.ts';
import { website } from './site.ts';

const name = t.text().max(64);
const amount = t.money('AUD').min(0.01);
const people = table('people', { email: t.email(), role: t.choice('member'), budget: amount.optional() });
const terms = { name, price: amount, cycle: t.choice('monthly', 'yearly'), due: t.date(), remind: t.bool() };
const plans = table('plans', { ...terms, owner: t.id(), anchor: t.date(), period: t.number() });
const purchase = {
  name, amount, category: t.choice('subscriptions', 'food', 'travel', 'home', 'other'),
  paid: t.date(), receipt: t.photo().optional(),
};
const expenses = table('expenses', { ...purchase, owner: t.id() });
const privateRoute = { allow: 'signedIn' } as const;
const month = (day: string) => day.slice(0, 7);
const cents = (value: number) => Math.round(value * 100);
const total = (items: Row<typeof expenses>[]) => items.reduce((sum, e) => sum + cents(e.amount), 0) / 100;

const routes = [
  route('POST', '/join', { allow: 'anyone', input: { email: t.email() } }, ctx => {
    const { email } = ctx.inputs;
    if (!ctx.list(people).some(p => p.email === email)) ctx.add(people, { email, role: 'member', budget: null });
    return {};
  }),
  route('POST', '/budget', { ...privateRoute, input: { budget: amount } }, ctx => {
    ctx.set(people, ctx.load(people, ctx.user.id), ctx.inputs);
    return {};
  }),
  route('GET', '/summary', privateRoute, ctx => {
    const me = ctx.load(people, ctx.user.id);
    const bills = ctx.list(plans).filter(p => p.owner === me.id).sort((a,b) => a.due.localeCompare(b.due));
    const history = ctx.list(expenses).filter(e => e.owner === me.id).reverse().sort((a,b) => b.paid.localeCompare(a.paid));
    const during = (day: string) => history.filter(e => month(e.paid) === month(day));
    const current = during(ctx.today);
    const annual = bills.reduce((sum,p) => sum + cents(p.price) * (p.cycle === 'monthly' ? 12 : 1), 0) / 100;
    const trend = Array.from({ length: 6 }, (_,i) => {
      const day = shiftMonths(ctx.today, -i);
      return { day, total: total(during(day)) };
    });
    const groups = [...new Set(current.map(e => e.category))].map(category => ({
      category, total: total(current.filter(e => e.category === category)),
    }));
    return { budget: me.budget, annual, spent: total(current), history, bills, trend, groups };
  }),
  route('POST', '/plans', { ...privateRoute, input: terms }, ctx => {
    const { due } = ctx.inputs;
    if (due < ctx.today) return ctx.fail('Choose today or a later date', 409, 'due');
    return ctx.add(plans, { ...ctx.inputs, anchor: due, period: 0, owner: ctx.user.id });
  }),
  route('POST', '/plans/{id}/pay', { ...privateRoute, input: { due: t.date() } }, ctx => {
    const plan = ctx.load(plans, ctx.params.id);
    if (plan.owner !== ctx.user.id) return ctx.fail('Not found', 404);
    if (ctx.inputs.due !== plan.due) return ctx.fail('Already recorded. Refresh your plans.');
    if (plan.due > ctx.today) return ctx.fail('This bill is not due yet');
    const period = plan.period + 1;
    ctx.set(plans, plan, { period, due: shiftMonths(plan.anchor, period * (plan.cycle === 'monthly' ? 1 : 12)) });
    return ctx.add(expenses, {
      owner: plan.owner, category: 'subscriptions', name: plan.name, amount: plan.price, paid: ctx.today, receipt: null,
    });
  }),
  route('POST', '/expenses', { ...privateRoute, input: purchase }, ctx => {
    if (ctx.inputs.paid > ctx.today) return ctx.fail('Choose today or an earlier date', 409, 'paid');
    return ctx.add(expenses, { ...ctx.inputs, owner: ctx.user.id });
  }),
  route('DELETE', '/expenses/{id}', privateRoute, ctx => {
    const item = ctx.load(expenses, ctx.params.id);
    if (item.owner !== ctx.user.id) return ctx.fail('Not found', 404);
    ctx.remove(expenses, item);
    return {};
  }),
  route('DELETE', '/plans/{id}', privateRoute, ctx => {
    const plan = ctx.load(plans, ctx.params.id);
    if (plan.owner !== ctx.user.id) return ctx.fail('Not found', 404);
    ctx.remove(plans, plan);
    return {};
  }),
];

const dueSoon = (plan: Row<typeof plans>, day: string) => plan.remind && plan.due === shiftDays(day, 3);
const reminder = flow('reminders', {}, step => [
  step.each('bill', plans, (_,db) => db.list(plans).filter(p => dueSoon(p, db.today)), child => [
    child.each('recipient', people, ({ bill },db) => db.list(people).filter(p => p.id === bill.owner), mail => [
      mail.email(({ recipient, bill }) => ({
        to: recipient.email, subject: 'Tally renewal reminder',
        body: `${bill.name} renews on ${date(bill.due)} for ${money(bill.price)}.`,
      }), { retry: 2 }),
    ], (recipient, { bill }) => recipient.id === bill.owner),
  ], (bill, _, db) => dueSoon(bill, db.today)),
], { every: 'day at 08:00' });

export const config: Config = {
  db: process.env.DB ?? 'app.db', tables: [people, plans, expenses], routes, flows: [reminder],
  site: website, users: { table: people, email: 'email', role: 'role' },
  port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? '127.0.0.1',
};
if (process.argv[1] === import.meta.filename) {
  await serve({ ...config, ...(process.argv.includes('--dev') ? { auth: { dev: true as const } } : {}) });
}
