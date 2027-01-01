// The client's side of sign-in: the bearer token, its renewal, refusals and asking for another code.
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { useUser } from '../src/lakon/session';
import { LakonApp } from '../src/lakon/shell';
import { api } from '../src/shared/api';
import { Text } from '../src/ui';
import { mockFetch } from '../test-utils';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockStore.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockStore.set(key, value),
  deleteItemAsync: async (key: string) => void mockStore.delete(key),
}));

const Home = () => <Text>inside</Text>;
const app = <LakonApp name="Desk" screens={[{ name: 'Home', title: 'Home', component: Home }]} home="Home" roles={['agent']} />;
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const settle = () => act(async () => {});

test('the token is sent, renewed when the server says, and dropped once when refused', async () => {
  const requests = mockFetch();
  await render(app);
  await screen.findByLabelText('Email');
  expect(requests).toHaveLength(0);

  await fireEvent.changeText(screen.getByLabelText('Email'), 'a@b.co');
  await press('Send code');
  requests[0]!.respond({ challenge: 'one' });
  await settle();
  await press('Resend code');
  requests[1]!.respond({ challenge: 'two' });
  expect(await screen.findByText('A new code is on its way.')).toBeOnTheScreen();
  await fireEvent.changeText(screen.getByLabelText('Code'), '12345678');
  expect(requests[2]).toMatchObject({ path: '/_signin/verify', body: { challenge: 'two', code: '12345678' } });
  requests[2]!.respond({ token: 'first', user: { id: '1', role: 'agent' } });
  expect(await screen.findByText('inside')).toBeOnTheScreen();

  const one = api('/a');
  expect(requests[3]!.headers).toEqual({ Authorization: 'Bearer first' });
  requests[3]!.respond({}, 200, { 'x-lakon-token': 'second' });
  await one;
  expect(mockStore.get('lakon.token')).toBe('second');

  const refused = [api('/b'), api('/c')].map((call) => call.catch((error: Error) => error.message));
  expect(requests[4]!.headers).toEqual({ Authorization: 'Bearer second' });
  await act(async () => {
    requests[4]!.respond({ error: 'Sign in again' }, 401);
    requests[5]!.respond({ error: 'Sign in again' }, 401);
    await Promise.all(refused);
  });
  expect(screen.getByLabelText('Email')).toBeOnTheScreen();
  expect(mockStore.has('lakon.token')).toBe(false);
  expect(requests).toHaveLength(6);
});

const Me = () => <Text>{`hello ${useUser(['agent'], true).name}`}</Text>;
const own = <LakonApp name="Desk" screens={[{ name: 'Home', title: 'Home', component: Me }]} home="Home" roles={['agent']} />;

test('a screen that shows their name asks for it when focused and after a change', async () => {
  mockStore.set('lakon.token', 'kept');
  const requests = mockFetch();
  const person = (name: string) => ({ id: '1', role: 'agent', email: 'a@b.co', name });
  await render(own);
  await settle();
  requests[0]!.respond(person('Ann'));
  expect(await screen.findByText('hello Ann')).toBeOnTheScreen();
  await settle();
  expect(requests[1]).toMatchObject({ path: '/_me' });
  requests[1]!.respond(person('Ann'));
  await settle();

  const saved = api('/people/1', { method: 'PUT', body: { name: 'Bea' } });
  requests[2]!.respond({});
  await saved;
  await settle();
  expect(requests[3]).toMatchObject({ path: '/_me' });
  requests[3]!.respond(person('Bea'));
  expect(await screen.findByText('hello Bea')).toBeOnTheScreen();
  await settle();
  expect(requests).toHaveLength(4);
});

test('Return sends what the box holds, though the last letter has not been drawn yet, and once', async () => {
  mockStore.clear();
  const requests = mockFetch();
  await render(app);
  await settle();
  // The token of the test above is still held; refused, it signs out.
  await act(async () => requests.splice(0).forEach((request) => request.respond({ error: 'Sign in again' }, 401)));
  await screen.findByLabelText('Email');
  const box = () => screen.getByLabelText('Email');
  await fireEvent.changeText(box(), 'a@b.c');
  await fireEvent(box(), 'submitEditing', { nativeEvent: { text: 'a@b.co' } });
  expect(requests[0]).toMatchObject({ path: '/_signin', body: { email: 'a@b.co' } });
  requests[0]!.respond({ challenge: 'one' });
  await settle();

  const code = screen.getByLabelText('Code');
  await act(async () => {
    void fireEvent.changeText(code, '12345678');
    void fireEvent(code, 'submitEditing', { nativeEvent: { text: '12345678' } });
  });
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({ body: { code: '12345678' } });
});
