// Screens built from lakon/test/fixtures/served: ticks, replies, the reload after a request, and inherited rules.
import { createNavigationContainerRef, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ComponentType } from 'react';
import { AccessibilityInfo, Alert, View } from 'react-native';

import { screens } from '../src/lakon/_served';
import { dismissToast, showToast } from '../src/ui';
import { mockFetch } from '../test-utils';

const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
/** What a toast says to a screen reader, which is every toast. */
const said = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
beforeEach(() => said.mockClear());
beforeEach(() => alert.mockClear());
afterEach(() => act(async () => dismissToast()));

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const tick = (name: string) => fireEvent.press(screen.getByRole('checkbox', { name }));
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const parcel = (id: string, name: string) => ({ id, name, done: false });

const Stack = createNativeStackNavigator<Record<string, object | undefined>>();
const Home = () => <View />;
const ref = createNavigationContainerRef<Record<string, object | undefined>>();

async function open(name: string) {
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
  await act(async () => ref.navigate(name));
  return requests;
}
const reply = (request: { respond(body?: unknown, status?: number): void }, body: unknown = {}, status = 200) =>
  act(async () => request.respond(body, status));
const asked = (requests: { method: string; path: string }[]) => requests.map((request) => `${request.method} ${request.path}`);

test('ticked rows are counted and sent, the reply is read, and the data loads again once', async () => {
  const requests = await open('Post');
  await reply(requests[0], [parcel('1', 'Ann'), parcel('2', 'Bob')]);
  expect(screen.getByRole('button', { name: 'Collect (0)' })).toBeDisabled();
  await tick('Select Ann');
  await tick('Select Bob');
  expect(screen.getByRole('checkbox', { name: 'Select Ann' })).toBeChecked();
  await press('Collect (2)');
  expect(requests[1]).toMatchObject({ method: 'POST', path: '/collect', body: { ids: ['1', '2'] } });
  await reply(requests[1], { count: 2 });
  expect(asked(requests.slice(2))).toEqual(['GET /parcels?search=']);
  await reply(requests[2], []);
  expect(screen.getByRole('button', { name: 'Collect (0)' })).toBeDisabled();
  expect(screen.getByText('said 2')).toBeOnTheScreen();
  expect(screen.getByText('No parcels')).toBeOnTheScreen();
  expect(said).toHaveBeenLastCalledWith('Collected 2');
  // On the screen, with nothing to press.
  expect(screen.getByText('Collected 2')).toBeOnTheScreen();
  expect(alert).not.toHaveBeenCalled();
  expect(requests).toHaveLength(3);
});

test('a row that is searched away is no longer ticked', async () => {
  const requests = await open('Post');
  await reply(requests[0], [parcel('1', 'Ann'), parcel('2', 'Bob')]);
  await tick('Select Ann');
  await tick('Select Bob');
  await type('Search', 'bo');
  // Until the new rows are there, the old ones and their ticks stay.
  expect(screen.getByRole('button', { name: 'Collect (2)' })).toBeOnTheScreen();
  await reply(requests[1], [parcel('2', 'Bob')]);
  expect(screen.getByRole('button', { name: 'Collect (1)' })).toBeOnTheScreen();
});

test('a reload that fails does not stop what follows the request', async () => {
  const requests = await open('Post');
  await reply(requests[0], [parcel('1', 'Ann')]);
  await tick('Select Ann');
  await press('Collect (1)');
  await reply(requests[1], { count: 1 });
  await reply(requests[2], { error: 'Down' }, 500);
  expect(screen.getByText('said 1')).toBeOnTheScreen();
  expect(said).toHaveBeenLastCalledWith('Collected 1');
});

test('a form keeps to the rules of its inputs, and reloads the screen it is on', async () => {
  const requests = await open('Add');
  await reply(requests[0], []);
  await press('Save');
  expect(screen.getAllByText(/required/i)).toHaveLength(2);
  await type('Name', 'toolong');
  await type('Shelf', '12');
  await press('Save');
  expect(requests).toHaveLength(1);
  await type('Name', 'Ann');
  await type('Shelf', '2');
  await press('Save');
  expect(requests[1]).toMatchObject({ method: 'POST', body: { name: 'Ann', shelf: 2 } });
  await reply(requests[1], parcel('1', 'Ann'));
  expect(asked(requests.slice(2))).toEqual(['GET /parcels']);
  await reply(requests[2], [parcel('1', 'Ann')]);
  expect(screen.getByText('Ann')).toBeOnTheScreen();
  expect(screen.getByLabelText('Name')).toHaveProp('value', '');
});

test('another screen loads again when it is seen again', async () => {
  const requests = await open('Post');
  await reply(requests[0], []);
  await act(async () => ref.navigate('Add'));
  await reply(requests[1], []);
  await act(async () => ref.goBack());
  expect(asked(requests.slice(2))).toEqual(['GET /parcels?search=']);
});

test('what is asked for only once there is text shows nothing until it has come', async () => {
  const requests = await open('Find');
  await type('Code', '   ');
  expect(requests).toHaveLength(0);
  await type('Code', 'a ');
  expect(asked(requests)).toEqual(['GET /box?code=a']);
  expect(screen.queryByText(/Box|Nothing in it/)).not.toBeOnTheScreen();
  await reply(requests[0], { id: 'a', items: [] });
  expect(screen.getByText('Box a')).toBeOnTheScreen();
  expect(screen.getByText('Nothing in it')).toBeOnTheScreen();
});

test('rows are added, told apart, checked box by box, sent as a list and reset', async () => {
  const requests = await open('Round');
  await type('Title', 'May');
  expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
  await press('Add product');
  await type('Name, Product 1', 'Oranges and more');
  await type('Price, Product 1', '0.5');
  await press('Create');
  expect(requests).toHaveLength(0);
  expect(screen.getByText('Use 6 characters or fewer')).toBeOnTheScreen();
  expect(screen.getAllByText('Required')).toHaveLength(2);
  await type('Name, Product 1', ' Pear ');
  await type('Price, Product 1', '2');
  await type('Name, Product 2', 'Fig');
  await type('Price, Product 2', '3.5');
  await press('Add product');
  expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull();
  await press('Remove product 3');
  await press('Create');
  expect(requests[0]).toMatchObject({ method: 'POST', path: '/rounds', body: { title: 'May', products: [{ name: 'Pear', price: 2 }, { name: 'Fig', price: 3.5 }] } });
  await reply(requests[0], { count: 2 });
  expect(screen.getByLabelText('Name, Product 1')).toHaveProp('value', '');
  expect(screen.queryByLabelText('Name, Product 2')).toBeNull();
});

test('a list written out in a body leaves out what a hidden field held', async () => {
  const requests = await open('Names');
  await type('First', 'Ann');
  await fireEvent(screen.getByRole('switch', { name: 'More' }), 'valueChange', true);
  await type('Second', 'Bob');
  await fireEvent(screen.getByRole('switch', { name: 'More' }), 'valueChange', false);
  await press('Send');
  expect(requests[0]?.body).toEqual({ names: ['Ann'] });
});

test('a toast fades by itself, and the one said on the way back is on the screen arrived at', async () => {
  jest.useFakeTimers();
  try {
    await act(async () => showToast('Kept'));
    const requests = await open('Add');
    await reply(requests[0], []);
    expect(screen.getByText('Kept')).toBeOnTheScreen();
    await act(async () => ref.goBack());
    await act(async () => jest.advanceTimersByTime(10_000));
    expect(screen.queryByText('Kept')).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

const slot = (id: string, name: string, mine: number | null = null, note = '') => ({ id, name, mine, note });
const shows = (label: string, value: string) => expect(screen.getByLabelText(label)).toHaveProp('value', value);

test('one row for each item starts from it, keeps what was typed when the list loads again, and follows the list', async () => {
  const requests = await open('Order');
  await reply(requests[0], [slot('1', 'Apples', 2), slot('2', 'Pears', null, 'ripe')]);
  shows('Quantity, Apples', '2');
  shows('Quantity, Pears', '');
  shows('Note, Pears', 'ripe');
  expect(screen.queryByRole('button', { name: /Add|Remove/ })).toBeNull();
  await type('Quantity, Pears', '4');
  await press('Reload');
  // Apples changed, and was not typed in; Pears was; Figs are new and come first.
  await reply(requests[1], [slot('3', 'Figs', 1), slot('1', 'Apples', 5), slot('2', 'Pears', 9, 'soft')]);
  shows('Quantity, Figs', '1');
  shows('Quantity, Apples', '5');
  shows('Quantity, Pears', '4');
  shows('Note, Pears', 'soft');
  // A field of the form that changed in the same reload does not make the rows look typed in.
  shows('Slots', '3');
  await press('Reload');
  await reply(requests[2], [slot('3', 'Figs', 1), slot('2', 'Pears', 9, 'soft')]);
  expect(screen.queryByLabelText('Quantity, Apples')).toBeNull();
  await press('Order');
  expect(requests[3]).toMatchObject({
    method: 'POST',
    path: '/orders',
    body: { lines: [{ slotId: '3', quantity: 1, note: null }, { slotId: '2', quantity: 4, note: 'soft' }] },
  });
  await reply(requests[3], { n: 2 });
  // Sent: the boxes start again from what the items now hold.
  // The server kept less than was typed: the box shows what it holds now.
  await reply(requests[4], [slot('3', 'Figs', 1), slot('2', 'Pears', 3, 'soft')]);
  shows('Quantity, Pears', '3');
});

test('one row for each item of an empty list is nothing, and sends an empty list', async () => {
  const requests = await open('Order');
  await reply(requests[0], []);
  expect(screen.queryByLabelText(/Quantity/)).toBeNull();
  await press('Order');
  expect(requests[1]).toMatchObject({ body: { lines: [] } });
});

test('a button of a form sends what was typed, though the screen is not drawn again before the tap', async () => {
  const requests = await open('Plan');
  await type('Title', 'Zo');
  const { onChangeText } = screen.getByLabelText('Title').props;
  const draft = screen.getByRole('button', { name: 'Draft' });
  await act(async () => {
    onChangeText('Zoo');
    void fireEvent.press(draft);
  });
  expect(requests[0].body).toMatchObject({ title: 'Zoo' });
});

test('the form\'s own button too', async () => {
  const requests = await open('Plan');
  await type('Title', 'Zoo');
  await type('Day', '2027-03-07');
  await type('Cost', '10');
  await type('Seats', '2');
  await type('Note', 'fin');
  const { onChangeText } = screen.getByLabelText('Note').props;
  const send = screen.getByRole('button', { name: 'Send' });
  await act(async () => {
    onChangeText('fine');
    void fireEvent.press(send);
  });
  expect(requests[0].body).toMatchObject({ note: 'fine' });
});

test('a button of a form checks what it sends: every fault beside its field, and only what its own request needs', async () => {
  const requests = await open('Plan');
  const draft = () => press('Draft');
  // Blank: only what the draft's api cannot do without is asked for, though the form's own button asks more.
  await act(async () => draft());
  expect(screen.getAllByText('Required')).toHaveLength(1);
  await type('Title', 'too long a title');
  await type('Day', '07/03/2027');
  await type('Cost', '1,000');
  await type('Seats', '0');
  await act(async () => draft());
  expect(screen.getByText('Use 6 characters or fewer')).toBeOnTheScreen();
  expect(screen.getByText('Type the date as YYYY-MM-DD, such as 2026-12-30')).toBeOnTheScreen();
  expect(screen.getByText('Enter a number')).toBeOnTheScreen();
  expect(screen.getByText('Must be at least 1')).toBeOnTheScreen();
  expect(requests).toHaveLength(0);
  await type('Title', 'Zoo');
  await type('Day', '');
  await type('Cost', '');
  await type('Seats', '');
  await act(async () => draft());
  expect(requests[0].body).toEqual({ title: 'Zoo', day: null, cost: null, seats: null, memo: '' });
  // What the server says of an input goes beside the field that was sent under it.
  await reply(requests[0], { error: 'Too short', fields: { memo: 'Say more' } }, 400);
  expect(screen.getByText('Say more')).toBeOnTheScreen();
  expect(alert).not.toHaveBeenCalled();
  // The form's own button still asks for all it needs.
  await act(async () => press('Send'));
  expect(screen.getAllByText('Required')).toHaveLength(3);
  expect(requests).toHaveLength(1);
});
