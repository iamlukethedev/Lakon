import { site, page, view as v, type IconName } from './runtime/site/index.ts';
import { makeTheme } from './palette.ts';

const open = v.button('Open Tally', { go: '/app' });
function feature(icon: IconName, title: string, detail: string) {
  return v.card([v.icon(icon), v.text(title, { style: 'heading' }), v.text(detail)]);
}

const home = page({
  path: '/', title: 'Home', about: 'Plan renewals, log expenses and see what is left each month.',
  render: () => [
    v.hero('Know what’s left.', 'See your monthly spending and upcoming renewals together.', [
      v.badge('Tally • Personal finance'), open, v.button('How it works', { go: '/guide' }),
    ]),
    v.section('A month at a glance', [
      v.stat('Remaining', 'A$840'), v.text('A$1,560 spent of A$2,400'),
      v.progress(1560, 2400),
    ], { line: 'Example · July' }),
    v.grid(3, [
      feature('calendar', 'Plan ahead', 'Track monthly and yearly subscriptions. Choose an email reminder three days before renewal.'),
      feature('camera', 'Keep the receipt', 'Save a photo with a purchase so you can find it in your history.'),
      feature('chart', 'See the pattern', 'Compare six months of spending and see where this month’s money went.'),
    ]),
  ],
});

const guide = page({
  path: '/guide', title: 'Guide', about: 'How to get started with Tally.',
  render: () => [v.section('Your first month', [
    v.text('Create an account with your email, then enter the code sent to you. Set a monthly limit in Account.'),
    v.text('Add each subscription in Plans. Mark a renewal paid on or after its due date. This logs the payment and advances the renewal. Tally never charges you.'),
    v.text('Use Expenses for other purchases. Deleting an expense leaves the renewal date unchanged. Stopping tracking does not cancel a service.'),
    v.text('Annual plan cost projects twelve monthly payments or one yearly payment at today’s prices. Only logged expenses reduce your budget.'),
    open,
  ])],
});

export const website = site({
  name: 'Tally', pages: [home, guide],
  theme: { ...makeTheme({ color: '#176655', character: 'soft' }), scheme: 'light' },
  menu: [{ href: '/', label: 'Home' }, { href: '/guide', label: 'Guide' }],
  footer: 'Tally · Personal spending in Australian dollars',
});
