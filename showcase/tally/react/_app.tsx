import { useNavigation, type NavigationProp } from '@react-navigation/native';
import { api } from '../../shared/api';
import {
  BarChart, Card, DateField, Hero, Progress, QueryScreen, Screen, Section,
  SegmentedControl, SwitchField, TextField, rules, useQuery,
} from '../../ui';
import { signOut, useUser } from '../session';
import { LakonApp } from '../shell';
import {
  ActionButton, FormBlock, Label, Picture, Row, Stat, Tag, cents, choices, confirm, date,
  dayOf, isMoney, maxDay, minMoney, money, monthName, toDate, toNumber, toast, today, useClock, words,
} from '../runtime';
import { PhotoField, photoReady, type PhotoValue } from './_photo';

const categories = ['subscriptions', 'food', 'travel', 'home', 'other'] as const;
type Category = typeof categories[number];
type Plan = { id: string; name: string; price: number; cycle: 'monthly' | 'yearly'; due: string; remind: boolean };
type Expense = { id: string; name: string; amount: number; category: Category; paid: string; receipt: string | null };
type Summary = {
  budget: number | null; spent: number; annual: number; bills: Plan[]; history: Expense[];
  trend: { day: string; total: number }[]; groups: { category: Category; total: number }[];
};
const useSummary = () => useQuery<Summary>('/summary');
const useNav = () => useNavigation<NavigationProp<Record<keyof typeof pages, undefined>>>();
const priceRules = () => [rules.required(), isMoney(), minMoney(0.01)];
const nameRules = () => [rules.required(), rules.maxLength(64)];
const post = (path: string, body: object) => api(path, { method: 'POST', body });

function Register() {
  return <Screen scroll>
    <FormBlock button="Create account" initial={{ email: '' }}
      rules={() => ({ email: [rules.required(), rules.email()] })}
      submit={async (values, reset) => {
        await post('/join', values);
        reset();
        toast('Enter your email and tap Send code above.');
      }}>
      {f => <TextField label="Email" keyboardType="email-address" autoCapitalize="none" {...f.field('email')} />}
    </FormBlock>
  </Screen>;
}

function Bill({ plan }: { plan: Plan }) {
  return <Row spread>
    <Label value={plan.name} bold />
    <Label value={date(plan.due)} tone="muted" />
    <Label value={money(plan.price)} bold />
  </Row>;
}

function Overview() {
  const nav = useNav();
  return <QueryScreen query={useSummary()} scroll roomy>{s => <>
    <Hero title={money(s.spent)} line={s.budget === null ? 'Spent this month' : money(cents(s.budget - s.spent)) + ' remaining this month'}>
      <Tag value="Monthly spending" />
      {s.budget === null && <ActionButton label="Set a budget" run={async () => nav.navigate('Account')} />}
    </Hero>
    {s.budget !== null && <Progress value={s.spent} goal={s.budget} />}
    <Card>
      <Row spread><Label value="Monthly average" tone="muted" /><Label bold value={money(cents(s.annual / 12))} /></Row>
      <Row spread><Label value="Plans per year" tone="muted" /><Label bold value={money(s.annual)} /></Row>
    </Card>
    <Section title="Next renewals">
      {s.bills.slice(0, 3).map(plan => <Bill key={plan.id} plan={plan} />)}
      {!s.bills.length && <Label value="No subscriptions yet" tone="muted" />}
    </Section>
    <Row buttons>
      <ActionButton label="Log expense" run={async () => nav.navigate('Expenses')} />
      <ActionButton label="Manage plans" quiet run={async () => nav.navigate('Plans')} />
    </Row>
  </>}</QueryScreen>;
}

function Plans() {
  const nav = useNav();
  useClock('days');
  return <QueryScreen query={useSummary()} scroll roomy>{s => <>
    <ActionButton label="Add subscription" icon="plus" run={async () => nav.navigate('NewPlan')} />
    {!s.bills.length && <Label value="Add a plan to see your next renewal" tone="muted" />}
    {s.bills.map(plan => <Card key={plan.id}>
      <Bill plan={plan} />
      <Row>
        <Tag value={words(plan.cycle)} />
        {plan.remind && <Tag value="Reminder on" tone="success" />}
        {plan.due <= today() && <Tag value="Due" tone="warning" />}
      </Row>
      {plan.due <= today() && <ActionButton label="Mark paid" run={async () => {
        await post('/plans/' + plan.id + '/pay', { due: plan.due });
        toast('Payment recorded');
      }} />}
      <ActionButton label="Stop tracking" danger bare run={async () => {
        if (await confirm('Keep past expenses and stop tracking this plan?', 'Stop tracking', true))
          await api('/plans/' + plan.id, { method: 'DELETE' });
      }} />
    </Card>)}
  </>}</QueryScreen>;
}

function NewPlan() {
  const nav = useNav();
  useClock('days');
  type Values = { name: string; price: string; due?: Date; cycle: Plan['cycle']; remind: boolean };
  return <Screen scroll>
    <FormBlock<Values> button="Save subscription"
      initial={{ name: '', price: '', due: toDate(today()), cycle: 'monthly', remind: true }}
      rules={() => ({ name: nameRules(), price: priceRules(), due: [rules.required(), rules.notInPast()] })}
      submit={async v => {
        await post('/plans', { ...v, price: toNumber(v.price), due: dayOf(v.due) });
        nav.goBack();
      }}>
      {f => <>
        <TextField label="Service" {...f.field('name')} />
        <TextField label="Price per renewal" keyboardType="decimal-pad" {...f.field('price')} />
        <SegmentedControl label="Billing cycle" options={choices(['monthly','yearly'] as const)} {...f.field('cycle')} />
        <DateField label="Next renewal" minimumDate={toDate(today())} {...f.field('due')} />
        <SwitchField label="Email me three days before" {...f.field('remind')} />
      </>}
    </FormBlock>
  </Screen>;
}

function Expenses() {
  useClock('days');
  type Values = { name: string; amount: string; category: Category; paid?: Date; receipt: PhotoValue };
  return <QueryScreen query={useSummary()} scroll roomy>{s => <>
    <FormBlock<Values> button="Save expense"
      initial={{ name: '', amount: '', category: 'other', paid: toDate(today()), receipt: null }}
      rules={() => ({
        name: nameRules(), amount: priceRules(), paid: [rules.required(), maxDay(today())], receipt: [photoReady],
      })}
      submit={async (v, reset) => {
        await post('/expenses', { ...v, amount: toNumber(v.amount), paid: dayOf(v.paid), receipt: v.receipt?.data || null });
        reset();
        toast('Expense saved');
      }}>
      {f => <>
        <TextField label="Purchase" {...f.field('name')} />
        <TextField label="Amount" keyboardType="decimal-pad" {...f.field('amount')} />
        <SegmentedControl label="Category" options={choices(categories)} {...f.field('category')} />
        <DateField label="Paid on" maximumDate={toDate(today())} {...f.field('paid')} />
        <PhotoField label="Receipt" max={5} {...f.field('receipt')} />
      </>}
    </FormBlock>
    <Section title="History">
      {!s.history.length && <Label value="Your first expense will appear here" tone="muted" />}
      {s.history.map(item => <Card key={item.id}>
        <Row spread><Label value={item.name} bold /><Label value={money(item.amount)} bold /></Row>
        <Row><Tag value={words(item.category)} /><Label value={date(item.paid)} tone="muted" /></Row>
        {item.receipt && <Picture label="Receipt" uri={item.receipt} />}
        <ActionButton label="Delete expense" danger bare run={async () => {
          if (await confirm('Delete this expense? Plan dates stay the same.', 'Delete expense', true))
            await api('/expenses/' + item.id, { method: 'DELETE' });
        }} />
      </Card>)}
    </Section>
  </>}</QueryScreen>;
}

function Trends() {
  return <QueryScreen query={useSummary()} scroll>{s => <>
    <Section title="Spending by month · AUD">
      <BarChart data={s.trend.map(m => ({ label: monthName(m.day), value: m.total }))} />
    </Section>
    <Section title="This month by category · AUD">
      <BarChart data={s.groups.map(g => ({ label: words(g.category), value: g.total }))} />
      {!s.groups.length && <Label value="No spending this month" tone="muted" />}
    </Section>
  </>}</QueryScreen>;
}

function Account() {
  const user = useUser(['member'], true);
  return <QueryScreen query={useSummary()} scroll>{s => <>
    <Label variant="heading" value={user.email} />
    {s.budget !== null && <Stat label="Monthly budget" value={money(s.budget)} />}
    <FormBlock button="Save budget" initial={{ budget: '' }} rules={() => ({ budget: priceRules() })}
      submit={async (v, reset) => {
        await post('/budget', { budget: toNumber(v.budget) });
        reset();
        toast('Budget saved');
      }}>
      {f => <TextField label="Monthly limit" keyboardType="decimal-pad" {...f.field('budget')} />}
    </FormBlock>
    <Label tone="muted" value="The same limit applies each month. Only recorded payments count towards it." />
    <ActionButton label="Sign out" bare run={() => signOut()} />
  </>}</QueryScreen>;
}

const pages = { Overview, Plans, Expenses, Trends, Account, NewPlan, Register };
const screens = Object.entries(pages).map(([name, component]) => ({
  name, component, title: name === 'NewPlan' ? 'New plan' : name,
}));

export default function Tally() {
  return <LakonApp name="Tally" screens={screens} roles={['member']} currency="AUD"
    tabs={['Overview', 'Plans', 'Expenses', 'Trends', 'Account']}
    icons={{ Overview: 'home', Plans: 'calendar', Expenses: 'wallet', Trends: 'chart', Account: 'user' }}
    theme={{ color: '#176655', character: 'soft' }} open={['Register']} guest={['Register']} inlineJoin="Register" />;
}
