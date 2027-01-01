// Lakon 0.7.0 at runtime: screens generated from lakon/test/fixtures/behaviour.
import { createNavigationContainerRef, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ComponentType } from 'react';
import { Alert, View } from 'react-native';

import { screens } from '../src/lakon/_behaviour';
import { Progress } from '../src/ui';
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
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const value = (label: string) => screen.getByLabelText(label).props.value;
const song = { id: '1', title: 'Tide', length: 225, price: 40, bought: '2027-03-07' };

async function song_() {
  const requests = await open('Formats');
  await reply(requests[0]!, song);
  return requests;
}

test('a stored value shows in the format it is typed in, and what is typed is sent as a number and a day', async () => {
  const requests = await song_();
  expect(screen.getByText('£40, 3:45')).toBeOnTheScreen();
  expect([value('Length'), value('Bought')]).toEqual(['3:45', '07/03/2027']);
  await type('Title', 'Tide');
  await type('Length', '4:05');
  await type('Bought', '1/4/2027');
  await press('Save song');
  expect(requests[1]!.body).toEqual({ title: 'Tide', length: 245, bought: '2027-04-01' });
});

test('what cannot be read is said in the line`s own words and sends nothing, from either button', async () => {
  const requests = await song_();
  await type('Title', 'x');
  await type('Length', '3.45');
  await type('Bought', '31/02/2027');
  await press('Save song');
  expect(screen.getByText('Write it like 3:45.')).toBeOnTheScreen();
  expect(screen.getByText('There is no such day')).toBeOnTheScreen();
  await press('Keep draft');
  expect(requests).toHaveLength(1);
  await type('Length', '0:10');
  expect(screen.getByText('Too short.')).toBeOnTheScreen();
  await type('Title', ' ');
  expect(screen.getByText('Name the song.')).toBeOnTheScreen();
});

test('a value the server refuses is said in the field`s words, and a rule of an api`s own keeps its own', async () => {
  const requests = await song_();
  await type('Title', 'x');
  await press('Save song');
  await reply(requests[1]!, { error: 'Invalid input', fields: { length: 'Must be at least 1' } }, 400);
  expect(screen.getByText('Write it like 3:45.')).toBeOnTheScreen();
  await press('Save song');
  await reply(requests[2]!, { error: 'Already have it', fields: { length: 'Already have it' } }, 409);
  expect(screen.getByText('Already have it')).toBeOnTheScreen();
});

test('`progress` says how far it is, stops at full, and is empty without a goal', async () => {
  await song_();
  expect(screen.getByRole('progressbar', { name: 'Progress' })).toHaveProp('accessibilityValue', { min: 0, max: 100, now: 50 });
  for (const [done, goal, now] of [[9, 3, 100], [1, 0, 0], [null, 10, 0], [5, null, 0], [-4, 10, 0]] as const) {
    await render(<Progress value={done} goal={goal} />);
    expect(screen.getByRole('progressbar')).toHaveProp('accessibilityValue', { min: 0, max: 100, now });
  }
});

test('`confirm` asks with the two labels it is given', async () => {
  const asked = jest.spyOn(Alert, 'alert');
  const requests = await song_();
  await press('Drop');
  const [title, , buttons] = asked.mock.calls[0]!;
  expect([title, ...buttons!.map((button) => button.text)]).toEqual(['Drop it?', 'Keep it', 'Yes, drop']);
  await act(async () => buttons![1]!.onPress!());
  expect(requests[1]!.body).toEqual({ title: 'x', length: 1 });
  asked.mockRestore();
});

test('`rows` take typed formats and their buttons say what they are told to', async () => {
  const requests = await open('Parts');
  expect(screen.getByText('Another part')).toBeOnTheScreen();
  await press('Another part');
  expect(screen.getAllByText('✕')).toHaveLength(2);
  await press('Remove part 2');
  await type('Length, Part 1', '75');
  await type('Due, Part 1', '02/2028');
  await press('Send');
  expect(screen.getByText('Minutes and seconds.')).toBeOnTheScreen();
  expect(requests).toHaveLength(0);
  await type('Length, Part 1', '1:15');
  await press('Send');
  expect(requests[0]!.body).toEqual({ parts: [{ length: 75, due: '2028-02-29' }] });
});

test('a press that reads a typed box, on a day never set, sends nothing while the box shows no day', async () => {
  const requests = await open('Days');
  await type('Day', 'junk');
  await press('Send day');
  expect(requests).toHaveLength(0);
  expect(screen.getByText('Use DD/MM/YYYY, for example 07/03/2027')).toBeOnTheScreen();
  await type('Day', '31/02/2027');
  await press('Send day');
  expect(requests).toHaveLength(0);
  expect(screen.getByText('There is no such day')).toBeOnTheScreen();
  await press('Send copy');
  expect(requests).toHaveLength(0);
  await type('Day', '07/03/2027');
  await press('Send day');
  expect(requests[0]!.body).toEqual({ title: 'a', length: 1, bought: '2027-03-07' });
});

test('a `date` picker is given the days it takes', async () => {
  await open('Days');
  await fireEvent.press(screen.getByRole('button', { name: /^Last,/ }));
  const picker = screen.getByTestId('date-picker');
  const days = (picker.props.maximumDate - picker.props.minimumDate) / 86_400_000;
  expect(Math.round(days)).toBe(7);
});

test('the hidden copy of a chosen day follows edits without a reload', async () => {
  const requests = await open('Days');
  await type('Day', '07/03/2027');
  await type('Day', '09/03/2027');
  await press('Send copy');
  expect(requests[0]!.body).toEqual({ title: 'a', length: 1, bought: '2027-03-09' });
});
