// Runtime behaviour of generated screens, built from lakon/test/fixtures/behaviour.
import { createNavigationContainerRef, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ComponentType } from 'react';
import { AccessibilityInfo, Alert, View } from 'react-native';

import { screens } from '../src/lakon/_behaviour';
import { formatMoney, toISODate } from '../src/ui';
import { mockFetch } from '../test-utils';
import { dismissToast } from '../src/ui';

afterEach(() => act(async () => dismissToast()));

const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
/** What a toast says to a screen reader, which is every toast. */
const said = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
beforeEach(() => said.mockClear());
beforeEach(() => alert.mockClear());

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const row = (id: string, name: string, qty = 1) => ({ id, name, qty });

const Stack = createNativeStackNavigator<Record<string, object | undefined>>();
const Home = () => <View />;
const ref = createNavigationContainerRef<Record<string, object | undefined>>();

/** The real navigator, with one of the generated screens pushed onto Home. */
async function open(name: string, params?: object) {
  const requests = mockFetch();
  await render(
    <NavigationContainer ref={ref}>
      <Stack.Navigator>
        <Stack.Screen name="Home" component={Home} />
        {screens.map((entry) => (
          <Stack.Screen key={entry.name} name={entry.name} component={entry.component as ComponentType<object>} />
        ))}
      </Stack.Navigator>
    </NavigationContainer>,
  );
  await act(async () => ref.navigate(name, params));
  return requests;
}
const reply = (request: { respond(body?: unknown, status?: number): void }, body: unknown = {}, status = 200) =>
  act(async () => request.respond(body, status));
const current = () => ref.getCurrentRoute()!.name;

test('a chain that ends after the screen was left neither navigates nor toasts', async () => {
  const requests = await open('Leave');
  await press('Ship');
  await act(async () => ref.navigate('Target'));
  await reply(requests[0]);
  expect(current()).toBe('Target');
  expect(said).not.toHaveBeenCalled();

  await act(async () => ref.goBack());
  await press('Jump');
  await act(async () => ref.goBack());
  await reply(requests[1]);
  expect(current()).toBe('Home');
});

test('typing in a search that feeds the data path keeps the list and the input', async () => {
  const requests = await open('Search');
  await reply(requests[0], [row('1', 'Alpha')]);
  const input = screen.getByLabelText('Find');
  await type('Find', 'b');
  await type('Find', 'be');
  expect(screen.getByText('Alpha')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Loading')).not.toBeOnTheScreen();
  expect(screen.getByLabelText('Find')).toBe(input);
  await reply(requests[2], [row('2', 'Beta')]);
  await reply(requests[1], [row('3', 'Stale')]);
  expect(screen.getByText('Beta')).toBeOnTheScreen();
  expect(screen.queryByText('Stale')).not.toBeOnTheScreen();
});

test('a changed screen parameter still clears the old data', async () => {
  const requests = await open('Scoped', { id: 'a' });
  await reply(requests[0], [row('1', 'Alpha')]);
  await act(async () => ref.navigate('Scoped', { id: 'b' }));
  expect(screen.queryByText('Alpha')).not.toBeOnTheScreen();
});

test('steps read the state and data as they are now', async () => {
  const requests = await open('Latest');
  await reply(requests[0], row('1', 'Old', 1));
  await press('Bump');
  await press('Plus');
  await reply(requests[1]);
  // The screen's data loads again first.
  await reply(requests[2], row('1', 'Old', 1));
  expect(screen.getByText('n=11')).toBeOnTheScreen();
  expect(said).toHaveBeenLastCalledWith('now 11');

  await press('Reload');
  await reply(requests[3], row('1', 'New', 5));
  expect(said).toHaveBeenLastCalledWith('New 10');
});

test('a list item read after `refresh` is the refreshed item', async () => {
  const requests = await open('Rows');
  await reply(requests[0], [row('1', 'Old')]);
  await press('Touch');
  await reply(requests[1]);
  await reply(requests[2], [row('1', 'New')]);
  expect(said).toHaveBeenLastCalledWith('New');
});

test('a field that depends on a hidden field is hidden, unchecked and unsent', async () => {
  const requests = await open('Cascade');
  await fireEvent(screen.getByLabelText('Deliver'), 'valueChange', false);
  expect(screen.queryByLabelText('Why')).not.toBeOnTheScreen();
  await press('Implicit');
  expect(requests[0].body).toEqual({ deliver: false });
});

test('an explicit body leaves hidden fields out', async () => {
  const requests = await open('Hidden');
  await fireEvent(screen.getByLabelText('Deliver'), 'valueChange', false);
  await press('Explicit');
  expect(requests[0].body).toEqual({ deliver: false });
});

test('defaulted fields: conditions and limits follow them, and empty ones are skipped', async () => {
  const requests = await open('Sums');
  await type('Deposit', '20');
  await press('Save');
  expect(screen.getByText('Must be at most £10.00')).toBeOnTheScreen();
  await type('Miles', '30');
  expect(screen.getByLabelText('Why')).toBeOnTheScreen();
  expect(screen.getByLabelText('Long haul')).toBeOnTheScreen();
  expect(screen.queryByLabelText('No miles')).not.toBeOnTheScreen();
  await type('Miles', '');
  expect(screen.queryByLabelText('Why')).not.toBeOnTheScreen();
  expect(screen.queryByLabelText('Long haul')).not.toBeOnTheScreen();
  expect(screen.getByLabelText('No miles')).toBeOnTheScreen();
  await type('Total', '');
  expect(screen.queryByText('Must be at most £10.00')).not.toBeOnTheScreen();
  await type('Total', '50');
  await type('Miles', '3');
  await press('Last, Select date');
  await press('Done');
  await press('Save');
  expect(requests[0].body).toEqual({ cost: 6, miles: 3 });
  await reply(requests[0]);
  expect(ref.getCurrentRoute()).toMatchObject({ name: 'Total', params: { miles: 3, start: toISODate(new Date()) } });
});

test('a failed refresh stops the chain', async () => {
  const requests = await open('Stops');
  await reply(requests[0], row('1', 'A'));
  await press('Go');
  await reply(requests[1], {}, 500);
  expect(requests).toHaveLength(2);
  expect(screen.getByText(/Couldn’t refresh/)).toBeOnTheScreen();
  expect(said).not.toHaveBeenCalled();
});

test('future dates read as "in ..." and odd numbers as a dash', () => {
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000 + 5000).toISOString();
  const runtime = require('../src/lakon/runtime') as typeof import('../src/lakon/runtime');
  expect(runtime.ago(at(120))).toBe('in 2 hours');
  expect(runtime.ago(at(3 * 24 * 60))).toBe('in 3 days');
  expect(runtime.ago(at(-121))).toBe('2 hours ago');
  expect(runtime.number(0.1 + 0.2)).toBe('0.3');
  expect(runtime.number(1 / 0)).toBe('–');
  expect(runtime.money(0 / 0)).toBe('–');
  expect(runtime.percent(1 / 0)).toBe('–');
  expect(runtime.decimal3(1234.5)).toBe('1234.500');
  expect(runtime.decimal3(-0.0004)).toBe('0.000');
  expect(runtime.decimal3(-0.0005)).toBe('-0.001');
  expect(runtime.decimal3(null)).toBe('');
  expect(runtime.decimal3(Infinity)).toBe('–');
  expect(runtime.money(1)).toBe(formatMoney(1));
});

test('a value checked against `none` and cleared while waiting stops the chain', async () => {
  const requests = await open('Picked');
  await reply(requests[0], [row('1', 'Alpha')]);
  await press('Pick');
  await press('Send');
  await press('Unpick');
  await reply(requests[1]);
  expect(current()).toBe('Picked');
});

const courts = [
  { id: 'c2', name: 'Two', open: true },
  { id: 'c0', name: 'Aaa shut', open: false },
  { id: 'c1', name: 'One', open: true },
];
const pressLabel = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const picker = (label: string) => screen.getByRole('button', { name: new RegExp(`^${label}, `) });
const choose = async (label: string, option: string) => {
  await fireEvent.press(picker(label));
  await fireEvent.press(screen.getByRole('radio', { name: option }));
};

test('a pick starts at the first item of its list, and what needs it loads then', async () => {
  const requests = await open('Courts');
  expect(requests.map((request) => request.path)).toEqual(['/courts']);
  await reply(requests[0], courts);
  const today = toISODate(new Date());
  // The first of the open courts by name, not of the list as it came.
  expect(requests[1].path).toBe(`/courts/c1/day?date=${today}`);
  await reply(requests[1], [row('1', 'Nine', 9)]);
  expect(screen.getByText('09:00')).toBeTruthy();
  expect(picker('Court').props.accessibilityLabel).toBe('Court, One');
  expect(screen.getByText('Nine')).toBeTruthy();

  await choose('Court', 'Two');
  expect(requests[2].path).toBe(`/courts/c2/day?date=${today}`);
  // The rows of one court are never shown as those of another.
  expect(screen.queryByText('Nine')).toBeNull();
  expect(screen.getByLabelText('Loading')).toBeTruthy();
  await reply(requests[2], [row('2', 'Ten')]);

  await pressLabel('Book Ten');
  expect(requests[3]).toMatchObject({ path: '/book', method: 'POST', body: { court: 'c2', day: today } });
  await reply(requests[3]);
  await reply(requests[4], courts);
  await reply(requests[5], [row('2', 'Ten')]);
  expect(current()).toBe('Detail');
  expect(ref.getCurrentRoute()!.params).toEqual({ id: 'c2' });
});

test('a changed pick that fails to load shows the failure and Retry, not the old rows', async () => {
  const requests = await open('Courts');
  await reply(requests[0], courts);
  await reply(requests[1], [row('1', 'Nine', 9)]);
  await choose('Court', 'Two');
  await reply(requests[2], { error: 'Offline' }, 500);
  expect(screen.getByText('Offline')).toBeTruthy();
  expect(screen.queryByText('Nine')).toBeNull();
  await press('Retry');
  // The failure stands where the rows would be, and Retry asks for them alone.
  expect(picker('Court')).toBeTruthy();
  expect(requests.slice(3).map((request) => request.path)).toEqual([requests[2].path]);
  await reply(requests[3], [row('2', 'Ten')]);
  expect(screen.getByText('Ten')).toBeTruthy();
});

test('next week while offline: the buttons stay, and going back shows the week held', async () => {
  const requests = await open('Weeks');
  await reply(requests[0], [row('1', 'This one')]);
  await press('Next');
  expect(screen.getByText('Week 1')).toBeTruthy();
  expect(screen.getByLabelText('Loading')).toBeTruthy();
  expect(screen.queryByText('This one')).toBeNull();
  await reply(requests[1], { error: 'Offline' }, 500);
  expect(screen.getByText('Offline')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  // The answer is held, so it is there while it is asked again, and stays when that fails.
  await press('Back');
  expect(screen.getByText('This one')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(requests[2].path).toBe('/weeks?week=0');
  await reply(requests[2], { error: 'Offline' }, 500);
  expect(screen.getByText('This one')).toBeTruthy();
  expect(screen.getByText(/Couldn’t refresh/)).toBeTruthy();
});

test('of two lines of data, the one that fails says so where it would be', async () => {
  const requests = await open('Lines');
  await reply(requests[0], [row('1', 'Alpha')]);
  await reply(requests[1], [row('2', 'Beta')]);
  await press('More');
  await reply(requests[2], { error: 'Offline' }, 500);
  await reply(requests[3], [row('3', 'Gamma')]);
  expect(screen.getByText('Gamma')).toBeTruthy();
  expect(screen.getByText('Offline')).toBeTruthy();
  expect(screen.queryByText('Alpha')).toBeNull();
  expect(screen.getByText('Second')).toBeTruthy();
  await press('Retry');
  expect(requests.slice(4).map((request) => request.path)).toEqual(['/first?n=1']);
  await reply(requests[4], [row('4', 'Delta')]);
  expect(screen.getByText('Delta')).toBeTruthy();
});

test('data made from other data waits for it, and one failure says so once', async () => {
  const requests = await open('Chain');
  expect(requests.map((request) => request.path)).toEqual(['/head?n=0']);
  await reply(requests[0], row('a', 'Head'));
  expect(requests[1].path).toBe('/tail/a');
  await reply(requests[1], [row('1', 'Tail')]);
  expect(screen.getByText('Tail')).toBeTruthy();
  await press('More');
  await reply(requests[2], { error: 'Offline' }, 500);
  expect(screen.getAllByText('Offline')).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
  expect(screen.queryByText('Tail')).toBeNull();
  await press('Retry');
  await reply(requests[3], row('b', 'Head'));
  expect(requests[4].path).toBe('/tail/b');
  await reply(requests[4], [row('2', 'Next')]);
  expect(screen.getByText('Next')).toBeTruthy();
});

test('`data ... when` turning true loads in place, and its answer is held', async () => {
  const requests = await open('Extra');
  await reply(requests[0], []);
  expect(requests).toHaveLength(1);
  const flip = (on: boolean) => fireEvent(screen.getByLabelText('Show extra'), 'valueChange', on);
  await flip(true);
  expect(screen.getByLabelText('Loading')).toBeTruthy();
  expect(screen.getByLabelText('Show extra')).toBeTruthy();
  await reply(requests[1], [row('1', 'More')]);
  expect(screen.getByText('More')).toBeTruthy();
  await flip(false);
  expect(screen.queryByText('More')).toBeNull();
  expect(screen.queryByLabelText('Loading')).toBeNull();
  await flip(true);
  expect(screen.getByText('More')).toBeTruthy();
  expect(requests[2].path).toBe('/extra');
});

test('a form that reads reloading data keeps what was typed, and waits inside', async () => {
  const requests = await open('Held');
  await reply(requests[0], [row('1', 'Alpha', 2)]);
  await type('Note', 'mine');
  const note = screen.getByLabelText('Note');
  expect(screen.getByLabelText('First').props.value).toBe('Alpha');
  await press('Next week');
  expect(screen.getByLabelText('Note')).toBe(note);
  expect(note.props.value).toBe('mine');
  expect(screen.getAllByLabelText('Loading')).toHaveLength(1);
  expect(screen.queryByLabelText('First')).toBeNull();
  expect(screen.queryByText('Later Alpha')).toBeNull();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await reply(requests[1], { error: 'Offline' }, 500);
  expect(screen.getAllByText('Offline')).toHaveLength(1);
  expect(screen.getByLabelText('Note').props.value).toBe('mine');
  await press('Retry');
  await reply(requests[2], [row('2', 'Beta', 2)]);
  expect(screen.getByLabelText('Note')).toBe(note);
  expect(note.props.value).toBe('mine');
  expect(screen.getByLabelText('First').props.value).toBe('Beta');
  expect(screen.getByText('Later Beta')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled();
});

test('what was typed for one record is not carried over to another', async () => {
  const requests = await open('Record');
  await reply(requests[0], row('a', 'First'));
  await type('Name', 'edited');
  await type('Note', 'mine');
  await press('Other');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await reply(requests[1], row('b', 'Second'));
  expect(screen.getByLabelText('Name').props.value).toBe('Second');
  expect(screen.getByLabelText('Note').props.value).toBe('mine');
  // Two records of the same name are still two records.
  await type('Name', 'edited again');
  await press('Other');
  await reply(requests[2], row('c', 'Second'));
  expect(screen.getByLabelText('Name').props.value).toBe('Second');
});

test('the first load of a screen with a pick shows nothing until all of it is there', async () => {
  const requests = await open('Courts');
  await reply(requests[0], courts);
  expect(screen.getByLabelText('Loading')).toBeTruthy();
  expect(screen.queryByText('No courts yet')).toBeNull();
  expect(() => picker('Court')).toThrow();
  await reply(requests[1], [row('1', 'Nine', 9)]);
  expect(picker('Court')).toBeTruthy();
  expect(screen.getByText('Nine')).toBeTruthy();
});

test('with nothing to pick, what needs the pick neither loads nor fails', async () => {
  const requests = await open('Courts');
  await reply(requests[0], []);
  expect(screen.getByText('No courts yet')).toBeTruthy();
  expect(picker('Court').props.accessibilityLabel).toBe('Court, Nothing to choose');
  expect(requests).toHaveLength(1);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(said).not.toHaveBeenCalled();
});

test('a date input changes a Date state, and can clear an optional one', async () => {
  const requests = await open('Courts');
  await reply(requests[0], courts);
  await reply(requests[1], []);
  await fireEvent.press(picker('Day'));
  await fireEvent(screen.getByTestId('date-picker'), 'valueChange', {}, new Date(2030, 0, 15, 12));
  expect(requests[2].path).toBe('/courts/c1/day?date=2030-01-15');
  await reply(requests[2], []);

  expect(screen.queryByRole('button', { name: 'Clear Day' })).toBeNull();
  await pressLabel('Clear Due');
  expect(picker('Due').props.accessibilityLabel).toBe('Due, Select date');
  expect(screen.queryByRole('button', { name: 'Clear Due' })).toBeNull();
});

test('a form field with `from` picks an item, and sends its id', async () => {
  const requests = await open('Assign');
  await reply(requests[0], courts);
  await pressLabel('Save');
  expect(screen.getAllByRole('alert')).toHaveLength(2);
  expect(requests).toHaveLength(1);
  await choose('Court', 'Two');
  await choose('Backup', 'One');
  await choose('Backup', 'None');
  // A starting value that its list does not offer counts as nothing picked.
  expect(picker('Third').props.accessibilityLabel).toBe('Third, Select');
  await pressLabel('Save');
  expect(requests).toHaveLength(1);
  await choose('Third', 'One');
  await pressLabel('Save');
  expect(requests[1]).toMatchObject({ path: '/assign', body: { court: 'c2', backup: null, third: 'c1' } });
});
