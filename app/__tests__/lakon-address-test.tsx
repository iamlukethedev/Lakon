// A release build that points at the wrong server says so instead of starting.
import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { addressProblem, withServerAddress } from '../src/lakon/address';

test('a release build needs an https address, or one on this machine or a private network', () => {
  for (const url of ['https://api.example.com', 'http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000', 'http://10.0.2.2:3000', 'http://192.168.1.20:3000', 'http://172.20.1.1', 'http://studio.local:3000']) {
    expect([url, addressProblem(url)]).toEqual([url, undefined]);
  }
  expect(addressProblem(undefined)).toMatch(/without EXPO_PUBLIC_API_URL/);
  expect(addressProblem('')).toMatch(/without EXPO_PUBLIC_API_URL/);
  for (const url of ['http://api.example.com', 'http://172.32.0.1', 'http://8.8.8.8:3000', 'http://10.example.com', 'http://localhost.example.com', 'api.example.com']) {
    expect([url, addressProblem(url)]).toEqual([url, expect.stringContaining(url)]);
  }
});

test('in a release the message takes the place of the app; in development the app starts', async () => {
  const app = () => <Text>the app</Text>;
  const Developing = withServerAddress(app);
  await render(<Developing />);
  expect(screen.getByText('the app')).toBeOnTheScreen();

  const flags = globalThis as unknown as { __DEV__: boolean };
  const before = process.env.EXPO_PUBLIC_API_URL;
  flags.__DEV__ = false;
  delete process.env.EXPO_PUBLIC_API_URL;
  try {
    const Released = withServerAddress(app);
    await render(<Released />);
    expect(screen.queryByText('the app')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(/without EXPO_PUBLIC_API_URL/);
  } finally {
    flags.__DEV__ = true;
    process.env.EXPO_PUBLIC_API_URL = before;
    if (before === undefined) delete process.env.EXPO_PUBLIC_API_URL;
  }
});
