// Lakon 0.6.3 at runtime: screens generated from lakon/test/fixtures/behaviour.
import { createNavigationContainerRef, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import type { ComponentType } from 'react';
import { StyleSheet, View } from 'react-native';

import { screens } from '../src/lakon/_behaviour';
import { ItemRows, Rows } from '../src/lakon/runtime';
import { ApiError } from '../src/shared/api';
import { SegmentedControl, useForm } from '../src/ui';
import { mockFetch } from '../test-utils';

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
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const free = { times: ['09:00'], usual: 'Rex' };

test('one of two forms side by side leaves the screen, and the other keeps what is typed', async () => {
  const requests = await open('Siblings', { id: '7' });
  await reply(requests[0], free);
  await type('Beta', 'kept');
  await press('Close');
  expect(screen.getByText('Closed')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'First' })).not.toBeOnTheScreen();
  expect(screen.queryByLabelText('Alpha')).not.toBeOnTheScreen();
  expect(screen.getAllByRole('button', { name: 'Second' })).toHaveLength(1);
  expect(screen.getByLabelText('Beta').props.value).toBe('kept');
});

test('a form whose own button asks for what it reads is there to press', async () => {
  const requests = await open('Ask');
  expect(requests).toHaveLength(0);
  expect(screen.getByRole('button', { name: 'Show times' })).toBeEnabled();
  expect(screen.getByLabelText('Pet').props.value).toBe('');
  await press('Show times');
  // While it is on its way the form stays, and cannot be sent again. The box that starts from it waits.
  expect(screen.queryByLabelText('Pet')).not.toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Show times' })).toBeDisabled();
  await reply(requests[0], free);
  expect(screen.getByText('09:00')).toBeOnTheScreen();
  expect(screen.getByLabelText('Pet').props.value).toBe('Rex');
  expect(screen.getByRole('button', { name: 'Show times' })).toBeEnabled();
});

test('a form shows what it has while the rest has not been asked for', async () => {
  const requests = await open('Mixed');
  await reply(requests[0], free);
  expect(screen.getByText('Usual Rex')).toBeOnTheScreen();
  await type('Note', 'hello');
  await press('Look');
  expect(screen.getByText('Usual Rex')).toBeOnTheScreen();
  await reply(requests[1], { times: ['10:00'], usual: '' });
  expect(screen.getByText('10:00')).toBeOnTheScreen();
  await type('Note', 'again');
  await press('Hide');
  expect(screen.queryByText('10:00')).not.toBeOnTheScreen();
  expect(screen.getByLabelText('Note').props.value).toBe('again');
});

test('a form that starts from what has not been asked for waits for it', async () => {
  const requests = await open('Later');
  expect(screen.queryByRole('button', { name: 'Keep' })).not.toBeOnTheScreen();
  await press('Open');
  await reply(requests[0], free);
  expect(screen.getByLabelText('Pet').props.value).toBe('Rex');
});

test('a path made from what has loaded is asked for once it has', async () => {
  const requests = await open('Chained');
  expect(requests).toHaveLength(1);
  await reply(requests[0], free);
  expect(requests[1].path).toBe('/free?at=09%3A00');
  await reply(requests[1], { times: [], usual: 'Nine' });
  expect(screen.getByText('Nine')).toBeOnTheScreen();
});

const animals = [{ id: 'a1', name: 'Rex', visit: 'check-up' }, { id: 'a2', name: 'Tam', visit: 'vaccination' }];

test('a label shows wherever its word does, and the word itself is what is sent', async () => {
  const requests = await open('Labelled');
  await reply(requests[0], animals);
  expect(screen.getByText('Rex: check-up')).toBeOnTheScreen();
  expect(screen.getByText('Tam: Jab')).toBeOnTheScreen();
  // The badge, and the choice of the form.
  expect(screen.getAllByText('Jab').length).toBeGreaterThanOrEqual(2);
  expect(screen.getByText('Surgery')).toBeOnTheScreen();
  expect(screen.queryByText('Check-up')).not.toBeOnTheScreen();
  expect(screen.queryByText('Vaccination')).not.toBeOnTheScreen();
  await press('Book');
  expect(requests[1]).toMatchObject({ body: { visit: 'vaccination' } });
});

test('a typed date is a plain box: what is no day is said and not sent', async () => {
  const requests = await open('Typed');
  await type('From', '2027-09-03');
  expect(screen.getByText('From 2027-09-03')).toBeOnTheScreen();
  await type('From', '2027-02-30');
  expect(screen.getByText('There is no such day')).toBeOnTheScreen();
  // What is no day is never taken for none: the day typed before it stays.
  expect(screen.getByText('From 2027-09-03')).toBeOnTheScreen();
  expect(screen.getByLabelText('From').props.value).toBe('2027-02-30');
  await type('From', '');
  expect(screen.queryByText('There is no such day')).not.toBeOnTheScreen();

  // A state that cannot be empty keeps its day: the emptied box shows it again once left.
  const day = screen.getByLabelText('Until').props.value as string;
  expect(day).toMatch(/^\d{4}-\d\d-\d\d$/);
  await type('Until', '');
  expect(screen.getByText(`Until ${day}`)).toBeOnTheScreen();
  await fireEvent(screen.getByLabelText('Until'), 'blur');
  expect(screen.getByLabelText('Until').props.value).toBe(day);

  await type('Day', '3/9/2027');
  await press('Save day');
  expect(screen.getByText('Type the date as YYYY-MM-DD, such as 2026-12-30')).toBeOnTheScreen();
  await type('Day', '2020-12-31');
  expect(screen.getByText('Date cannot be in the past')).toBeOnTheScreen();
  expect(requests).toHaveLength(0);
  await type('Day', ' 2999-09-03 ');
  await press('Save day');
  expect(requests[0]).toMatchObject({ body: { visit: 'surgery', day: '2999-09-03' } });
  await reply(requests[0]);
  expect(screen.getByLabelText('Day').props.value).toBe('');
});

test('`rows ... required` sends nothing until something is chosen, and says so', async () => {
  const requests = await open('Picks');
  await reply(requests[0], animals);
  const said = 'Nothing chosen yet, so nothing was sent';
  const tick = () => fireEvent(screen.getByLabelText('Seen, Rex'), 'valueChange', true);
  await press('Save picks');
  expect(screen.getByText(said)).toBeOnTheScreen();
  expect(requests).toHaveLength(1);
  await press('Send picks');
  expect(screen.getByText(said)).toBeOnTheScreen();
  expect(requests).toHaveLength(1);
  await tick();
  expect(screen.queryByText(said)).not.toBeOnTheScreen();
  await press('Send picks');
  expect(requests[1]).toMatchObject({ path: '/picked', body: { ids: ['a1'] } });
});

test('choices with long labels take the width they need over more rows', async () => {
  const styleOf = async (label: string, options: string[]) => {
    await render(<SegmentedControl label={label} options={options.map((word) => ({ value: word, label: word }))} value={options[0]!} onChange={() => {}} />);
    return StyleSheet.flatten(screen.getByLabelText(label).props.style).flexWrap;
  };
  expect(await styleOf('Short', ['Coach', 'Train', 'Walk'])).toBeUndefined();
  await screen.unmount();
  expect(await styleOf('Long', ['Coach', 'Public transport', 'Parents’ cars (needs consent forms)'])).toBe('wrap');
});

test('a refusal about one row of a sent list is said under that row', async () => {
  const { result } = await renderHook(() => useForm({ initialValues: { lines: [{ n: '1' }, { n: '2' }] }, onSubmit: async () => Promise.reject(new ApiError('Not that many', 409, { 'lines.1': 'Not that many' })) }));
  result.current.field('lines');
  await act(async () => result.current.submit());
  expect(result.current.field('lines').row).toEqual({ index: 1, problem: 'Not that many' });
  await act(async () => result.current.field('lines').onChange([{ n: '1' }, { n: '1' }]));
  expect(result.current.field('lines').row).toBeUndefined();
});

test('rows draw what was refused under the row it is about', async () => {
  const value = [{ $key: 'a' }, { $key: 'b' }];
  const at = { index: 1, problem: 'Not that many' };
  const under = () => screen.getByText('Not that many');
  await render(<Rows label="Line" min={1} blank={{ $key: 'c' }} check={{}} value={value} row={at} onChange={() => {}}>{() => null}</Rows>);
  expect(under()).toBeOnTheScreen();
  await screen.unmount();
  await render(<ItemRows items={[{ key: 'a', title: 'Tea' }, { key: 'b', title: 'Cake' }]} check={{}} value={value} row={at} onChange={() => {}}>{() => null}</ItemRows>);
  expect(under()).toBeOnTheScreen();
});
