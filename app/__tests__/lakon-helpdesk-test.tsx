// The help desk of lakon/examples/helpdesk: its generated app, rendered, against its generated server.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { Alert } from 'react-native';

import App from '../src/lakon/_helpdesk/_app';
import { dismissToast } from '../src/ui';
import { startServer } from '../test-utils/server';

afterEach(() => act(async () => dismissToast()));

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-secure-store', () => {
  const items = new Map<string, string>();
  return {
    getItemAsync: async (key: string) => items.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => void items.set(key, value),
    deleteItemAsync: async (key: string) => void items.delete(key),
  };
});

let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  server = await startServer({
    folder: '.helpdesk',
    people: [
      ['ada@desk.test', 'admin', 'Ada'],
      ['cat@home.test', 'customer', 'Cat'],
    ],
  });
  globalThis.fetch = server.fetch;
});
afterAll(() => server.stop());

// Answers a confirmation with the button that goes ahead.
jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => buttons?.at(-1)?.onPress?.());

const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);

async function signIn(email: string) {
  await screen.findByLabelText('Email');
  await type('Email', email);
  const before = server.code(email);
  await press('Send code');
  await screen.findByLabelText('Code');
  // The code is printed after the reply, so an earlier one may still be the last seen.
  await waitFor(() => expect(server.code(email)).not.toBe(before));
  // The eighth digit signs in without the button.
  await type('Code', server.code(email)!);
}

test('a customer signs in, opens a ticket and signs out; an admin then sees it and the stats', async () => {
  const view = await render(<App />);

  await screen.findByLabelText('Email');
  await type('Email', 'nobody');
  await press('Send code');
  expect(await screen.findByText('Enter a valid email address')).toBeOnTheScreen();

  await type('Email', 'cat@home.test');
  await press('Send code');
  await screen.findByLabelText('Code');
  await waitFor(() => expect(server.code('cat@home.test')).toBeDefined());
  const code = server.code('cat@home.test')!;
  await type('Code', code === '00000000' ? '11111111' : '00000000');
  expect(await screen.findByRole('alert')).toBeOnTheScreen();
  await press('Use a different email');
  await signIn('cat@home.test');

  expect(await screen.findByText('No tickets here')).toBeOnTheScreen();
  // Customers have no "Only mine": they see only their own.
  expect(screen.queryByText('Only mine')).toBeNull();

  await press(/New ticket/);
  await screen.findByLabelText('Subject');
  await type('Subject', 'App crashes');
  await type('What happened?', 'It closes on start');
  await press('Send ticket');
  expect(await screen.findByText('App crashes')).toBeOnTheScreen();

  await press(/Account/);
  await screen.findByText('cat@home.test');
  expect(screen.queryByRole('button', { name: 'Team and stats' })).toBeNull();
  await press('Sign out');
  expect(await screen.findByLabelText('Email')).toBeOnTheScreen();

  // The next person starts on the first screen, with what their role may see.
  await signIn('ada@desk.test');
  expect(await screen.findByText('App crashes')).toBeOnTheScreen();
  expect(screen.getByText('Only mine')).toBeOnTheScreen();
  await press(/Account/);
  await fireEvent.press(await screen.findByRole('button', { name: 'Team and stats' }));
  expect(await screen.findByText('Add person')).toBeOnTheScreen();
  expect(screen.getByText('Unresolved tickets by agent')).toBeOnTheScreen();
  await view.unmount();

  // Opened again, the stored token signs straight back in.
  const again = await render(<App />);
  expect(await screen.findByText('App crashes')).toBeOnTheScreen();
  await press(/App crashes/);
  await screen.findByText('It closes on start');
  await fireEvent.press(await screen.findByRole('button', { name: 'Take this ticket' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Take this ticket' })).toBeNull());
  await type('Hours', '2');
  expect(await screen.findByText('New total £120.00')).toBeOnTheScreen();
  await press('Log work');
  expect(await screen.findByText('2 hours logged, £120.00 charged')).toBeOnTheScreen();

  await again.unmount();
});
