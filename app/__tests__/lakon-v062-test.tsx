// Lakon 0.6.2 at runtime: screens generated from lakon/test/fixtures/behaviour.
import { createNavigationContainerRef, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ComponentType } from 'react';
import { View } from 'react-native';

import { screens } from '../src/lakon/_behaviour';
import { mockFetch } from '../test-utils';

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
const pick = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));

test('a `let` is there as soon as the branch it takes is, one answer at a time', async () => {
  const requests = await open('Either');
  await reply(requests[0], { rows: [{ name: 'Ann', n: 1 }], total: 11 });
  expect(screen.getByText('Ann')).toBeOnTheScreen();
  expect(screen.getByText('Total 11')).toBeOnTheScreen();
  expect(screen.getByText('Either 11')).toBeOnTheScreen();
  expect(screen.getByText('11')).toBeOnTheScreen();

  await pick('Week');
  // Nothing of the other period is shown while this one is on its way.
  expect(screen.queryByText('Ann')).not.toBeOnTheScreen();
  expect(screen.queryByText('Total 11')).not.toBeOnTheScreen();
  expect(screen.queryByText('Either 11')).not.toBeOnTheScreen();
  expect(screen.queryByText('Nobody')).not.toBeOnTheScreen();
  await reply(requests[1], { rows: [{ name: 'Bo', n: 2 }], total: 22 });
  expect(screen.getByText('Bo')).toBeOnTheScreen();
  expect(screen.getByText('Total 22')).toBeOnTheScreen();
  expect(screen.getByText('Either 22')).toBeOnTheScreen();
  expect(screen.getByText('22')).toBeOnTheScreen();

  await pick('All');
  expect(screen.queryByText('Bo')).not.toBeOnTheScreen();
  expect(screen.getByText('Total 11')).toBeOnTheScreen();
  expect(screen.getByText('Either 11')).toBeOnTheScreen();
});

test('a preview follows edits, waits for missing cells and totals the visible rows', async () => {
  const requests = await open('Move');
  const total = () => screen.queryByText(/^Units /);
  expect(total()).toBeNull();
  await type('Sku, Line 1', 'A1');
  await type('Quantity, Line 1', '3');
  expect(total()).toHaveTextContent('Units 3');
  await press('Add line');
  expect(total()).toBeNull();
  await type('Sku, Line 2', 'B2');
  await type('Quantity, Line 2', '4');
  expect(total()).toHaveTextContent('Units 7');
  await press('Remove line 1');
  expect(total()).toHaveTextContent('Units 4');
  expect(requests).toHaveLength(0);
});

test('a button of a form sends its rows, once they are filled, and the form starts over', async () => {
  const requests = await open('Move');
  // It is there before anything is typed, and says what it lacks.
  await press('Transfer');
  expect(requests).toHaveLength(0);
  await type('Sku, Line 1', 'A1');
  await type('Quantity, Line 1', '3');
  await type('Note', 'ok');
  await press('Transfer');
  expect(requests[0].body).toEqual({ lines: [{ sku: 'A1', quantity: 3 }], note: 'ok' });
  await reply(requests[0]);
  expect(screen.getByLabelText('Sku, Line 1').props.value).toBe('');
});

test('a form starts from the answer of the branch taken', async () => {
  const requests = await open('Start');
  await reply(requests[0], { rows: [], total: 11 });
  expect(screen.getByLabelText('N').props.value).toBe('11');
  await pick('Week');
  await reply(requests[1], { rows: [], total: 22 });
  expect(screen.getByLabelText('N').props.value).toBe('22');
});

test('a `let` in a path is sent as it stands, and what is typed is kept while its answer is asked for again', async () => {
  const requests = await open('Again');
  expect(requests[0].path).toBe('/board?span=1');
  await reply(requests[0], { rows: [], total: 11 });
  await type('Note', 'typed');
  await pick('Week');
  expect(requests[1].path).toBe('/board?span=7');
  expect(screen.getByLabelText('Note').props.value).toBe('typed');
  await reply(requests[1], { rows: [], total: 22 });
  expect(screen.getByLabelText('Note').props.value).toBe('typed');
});
