// Lakon v0.2 at runtime: screens generated from lakon/test/fixtures/behaviour and lakon/examples.
import { createNavigationContainerRef, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ComponentType } from 'react';
import { Alert, StyleSheet, View, type AlertButton } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { screens } from '../src/lakon/_behaviour';
import Issues from '../src/lakon/generated/Issues';
import Orders from '../src/lakon/generated/Orders';
import { InNavigator, mockFetch } from '../test-utils';
import { dismissToast } from '../src/ui';

afterEach(() => act(async () => dismissToast()));

const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
beforeEach(() => alert.mockClear());

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const value = (label: string) => screen.getByLabelText(label).props.value as unknown;
const answer = (text: string) =>
  act(async () => (alert.mock.calls.at(-1)![2] as AlertButton[]).find((button) => button.text === text)!.onPress!());

const Stack = createNativeStackNavigator<Record<string, object | undefined>>();
const Home = () => <View />;
const ref = createNavigationContainerRef<Record<string, object | undefined>>();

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

test('1: a form resets to its starting values, with no errors, once its action succeeds', async () => {
  const requests = await open('Reset');
  await press('Send');
  expect(screen.getByText('Required')).toBeOnTheScreen();
  await type('Body', ' hello ');
  await type('Qty', '5');
  await fireEvent(screen.getByLabelText('Urgent'), 'valueChange', true);
  await fireEvent.press(screen.getByRole('radio', { name: 'High' }));
  await press('Send');
  expect(requests[0].body).toEqual({ body: 'hello', qty: 5, urgent: true, kind: 'high' });
  expect(value('Body')).toBe('hello');
  await reply(requests[0]);
  expect(value('Body')).toBe('');
  expect(value('Qty')).toBe('1');
  expect(screen.getByLabelText('Urgent').props.value).toBe(false);
  expect(screen.getByRole('radio', { name: 'Low' })).toBeChecked();
  expect(screen.queryByText('Required')).not.toBeOnTheScreen();
  // Typing again does not bring errors back until the next attempt.
  await type('Body', 'x');
  await type('Body', '');
  expect(screen.queryByText('Required')).not.toBeOnTheScreen();
});

test('1: a failed action keeps what was typed', async () => {
  const requests = await open('Reset');
  await type('Body', 'hello');
  await press('Send');
  await reply(requests[0], {}, 500);
  expect(value('Body')).toBe('hello');
});

test('1: a declined confirm and a failed refresh keep what was typed', async () => {
  const requests = await open('Edit');
  await reply(requests[0], { id: '1', name: 'Ann' });
  await type('Name', 'Bob');
  await press('Save');
  await answer('Go back');
  expect(value('Name')).toBe('Bob');
  expect(requests).toHaveLength(1);

  await press('Save');
  await answer('Save');
  await reply(requests[1]);
  await reply(requests[2], {}, 500);
  expect(value('Name')).toBe('Bob');
});

test('1: an edit form shows the saved values after `PUT then refresh`', async () => {
  const requests = await open('Edit');
  await reply(requests[0], { id: '1', name: 'Ann' });
  await type('Name', 'bob');
  await type('Note', 'hi');
  await press('Save');
  await answer('Save');
  await reply(requests[1]);
  // The server tidies the name.
  await reply(requests[2], { id: '1', name: 'Bob', note: 'hi' });
  expect(value('Name')).toBe('Bob');
  expect(value('Note')).toBe('hi');

  // And the form still follows its data afterwards, keeping new edits.
  await type('Note', 'typed');
  await press('Save');
  await answer('Save');
  expect(requests[3].body).toEqual({ name: 'Bob', note: 'typed' });
});

test('1: a form on a screen left underneath is reset when the person comes back', async () => {
  const requests = await open('Away');
  await type('Body', 'hello');
  await press('Go');
  await reply(requests[0]);
  expect(ref.getCurrentRoute()!.name).toBe('Target');
  await act(async () => ref.goBack());
  expect(value('Body')).toBe('');
  expect(screen.queryByText('Required')).not.toBeOnTheScreen();
});

test('3: empty lists and charts with no `empty` show nothing', async () => {
  const requests = await open('Bare');
  await reply(requests[0], []);
  expect(screen.queryByText('Nothing to show')).not.toBeOnTheScreen();
  expect(screen.getByTestId('screen-scroll')).not.toHaveTextContent(/\w/);
});

test('3: a chart of zeros still names its bars', async () => {
  const requests = await open('Bare');
  await reply(requests[0], [{ id: '1', name: 'None sold', qty: 0 }]);
  expect(screen.getByLabelText('None sold: 0')).toBeOnTheScreen();
});

const inset = (node: ReturnType<typeof screen.getByTestId>) => StyleSheet.flatten(node.props.contentContainerStyle as never) as { paddingBottom?: number };
const phone = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
/** The edges the screen keeps clear, as its safe area view was told. */
const bottomKept = () => {
  let node = screen.getByTestId('list').parent;
  while (node && node.props.edges === undefined) node = node.parent;
  const edges = node!.props.edges as string[] | { bottom?: string };
  return Array.isArray(edges) ? edges.includes('bottom') : edges.bottom !== undefined && edges.bottom !== 'off';
};

test('9: a list that ends a screen scrolls under the home indicator', async () => {
  const requests = mockFetch();
  await render(
    <SafeAreaProvider initialMetrics={phone}>
      <InNavigator>
        <Issues navigation={{ setOptions: jest.fn() } as never} route={{} as never} />
      </InNavigator>
    </SafeAreaProvider>,
  );
  await reply(requests[0], []);
  expect(bottomKept()).toBe(false);
  expect(inset(screen.getByTestId('list')).paddingBottom).toBe(34);
});

test('9: controls after a list stay above the home indicator', async () => {
  const requests = mockFetch();
  await render(
    <SafeAreaProvider initialMetrics={phone}>
      <InNavigator>
        <Orders navigation={{ navigate: jest.fn() } as never} route={{} as never} />
      </InNavigator>
    </SafeAreaProvider>,
  );
  await reply(requests[0], []);
  expect(bottomKept()).toBe(true);
  expect(inset(screen.getByTestId('list')).paddingBottom ?? 0).toBe(0);
});

const slot = (label: string, hours: number) => ({ label, hours });
const openViews = async () => {
  const requests = await open('Views');
  await reply(requests[0], { name: 'Oak', price: 10, slots: [slot('Morning', 3), slot('Day', 8)] });
  return requests;
};
const text = (value: string | RegExp) => screen.queryByText(value);

test('2: views between fields read them live and show nothing while a field they need is empty', async () => {
  await openViews();
  expect(text('£20.00')).toBeOnTheScreen();
  expect(text('Short')).toBeOnTheScreen();
  expect(text(/^For/)).not.toBeOnTheScreen();
  expect(text('Morning')).toBeOnTheScreen();
  expect(text(/seats/)).not.toBeOnTheScreen();

  await type('Purpose', '  a party ');
  expect(text('For a party')).toBeOnTheScreen();
  await type('Hours', '5');
  expect(text('£50.00')).toBeOnTheScreen();
  expect(text('Long')).toBeOnTheScreen();
  expect(text('Morning')).not.toBeOnTheScreen();
  await type('People', '4');
  expect(text('20 seats')).toBeOnTheScreen();

  await type('Hours', '');
  for (const gone of [/£/, 'Long', 'Short', /seats/, 'Morning', 'Day', 'No slot long enough', /Slots of/]) expect(text(gone)).not.toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: /Check/ })).not.toBeOnTheScreen();
  expect(text('No hours')).toBeOnTheScreen();
  expect(text('Either')).not.toBeOnTheScreen();
  // A section that holds a field stays, and so does the field.
  expect(screen.getByLabelText('Code')).toBeOnTheScreen();
  await fireEvent(screen.getByLabelText('Extra'), 'valueChange', true);
  expect(text('Either')).toBeOnTheScreen();
  expect(text('Cheap')).not.toBeOnTheScreen();
  await type('Hours', '2');
  expect(text('Cheap')).toBeOnTheScreen();
});

test('2: fields in containers are hidden, checked and sent like any other, and buttons do not submit', async () => {
  const requests = await openViews();
  await press('Book');
  // A `Number` has to have a value, inside a card as much as anywhere.
  expect(screen.getByText('Required')).toBeOnTheScreen();
  await type('People', '1');
  await press('Book');
  expect(requests[1].body).toEqual({ hours: 2, purpose: '', catering: false, people: 1, code: 'x' });
});

test('2: a hidden container hides, skips and leaves out its fields; an inner button only runs its own action', async () => {
  const requests = await openViews();
  await type('People', '2');
  await press('Check 2');
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({ path: '/check' });
  expect(requests[1].body).toEqual({ hours: 2 });
  await reply(requests[1]);
  expect(value('People')).toBe('2');
  // The screen's data loads again after it.
  expect(requests[2]).toMatchObject({ method: 'GET', path: '/room' });

  await fireEvent(screen.getByLabelText('Catering'), 'valueChange', true);
  await press('Book');
  expect(requests).toHaveLength(3);
  expect(screen.getByText('Required')).toBeOnTheScreen();
  await type('Diet', 'vegan');
  expect(text('Diet: vegan')).toBeOnTheScreen();
  await reply(requests[2], { name: 'Oak', price: 10, slots: [slot('Morning', 3)] });
  await press('Book');
  expect(requests[3].body).toEqual({ hours: 2, purpose: '', catering: true, people: 2, diet: 'vegan', code: 'x' });
  await reply(requests[3]);
  await reply(requests[4], { name: 'Oak', price: 10, slots: [slot('Morning', 3)] });
  expect(screen.queryByLabelText('Diet')).not.toBeOnTheScreen();
  expect(value('People')).toBe('');
});

test('a field that starts from loaded data keeps what was sent until new data arrives', async () => {
  const requests = await open('Edit');
  await reply(requests[0], { name: 'Ann', note: null });
  await type('Name', 'Bea');
  await press('Save');
  await answer('Save');
  const put = requests.findIndex((request) => request.method === 'PUT');
  await reply(requests[put]);
  expect(value('Name')).toBe('Bea');
  await reply(requests[put + 1], { name: 'Cee', note: null });
  expect(value('Name')).toBe('Cee');
});
