// Screens anyone may see, tabs some roles do not, the back button above tabs, and the app's currency.
import { useNavigation } from '@react-navigation/native';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { money } from '../src/lakon/runtime';
import { LakonApp, showSidebar, tabsFor, tabTitle, type AppProps } from '../src/lakon/shell';
import { Button, setCurrency, Text } from '../src/ui';
import { mockFetch } from '../test-utils';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockStore.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockStore.set(key, value),
  deleteItemAsync: async (key: string) => void mockStore.delete(key),
}));

afterEach(() => {
  mockStore.clear();
  setCurrency('GBP');
});

const Home = () => <Text>inside</Text>;
const Join = () => {
  const navigation = useNavigation<{ navigate(name: string): void }>();
  return (
    <>
      <Text>{money(5)}</Text>
      <Button title="Done" onPress={() => navigation.navigate('Thanks')} />
    </>
  );
};
const Thanks = () => <Text>thank you</Text>;

const app: AppProps = {
  name: 'Desk',
  screens: [
    { name: 'A', title: 'First', component: Home },
    { name: 'B', title: 'Second', component: Home },
    { name: 'C', title: 'Third', component: Home },
    { name: 'Join', title: 'Join us', component: Join },
    { name: 'Thanks', title: 'Thanks', component: Thanks },
  ],
  tabs: ['A', 'B', 'C'],
  tabRoles: { B: ['admin'] },
  roles: ['admin', 'member'],
  open: ['Join', 'Thanks'],
  currency: 'EUR',
};

test('the sign-in screen links to the public screens, which show the app currency', async () => {
  const requests = mockFetch();
  await render(<LakonApp {...app} />);
  await screen.findByLabelText('Email');
  expect(screen.queryByRole('button', { name: 'Thanks' })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Join us' }));
  expect(await screen.findByText('€5.00')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
  expect(await screen.findByText('thank you')).toBeOnTheScreen();
  expect(requests).toHaveLength(0);
});

test('a role sees its own tabs, and the back button names the tab left', () => {
  expect(tabsFor(app, 'member')).toEqual(['A', 'C']);
  expect(tabsFor(app, 'admin')).toEqual(['A', 'B', 'C']);
  expect(tabTitle(app, 'member', 'C')).toBe('Third');
  expect(tabTitle(app, 'member', undefined)).toBe('First');
  const custom = { ...app, home: 'C', roleHomes: [['admin', 'B']] as const };
  expect(tabTitle(custom, 'member', undefined)).toBe('Third');
  expect(tabTitle(custom, 'admin', undefined)).toBe('Second');
  expect(tabTitle(custom, 'admin', 'A')).toBe('First');
});

test('standalone pages hide the sidebar only while active, including nested tabs', () => {
  const gallery = { ...app, screens: app.screens.map(s => ({ ...s, standalone: ['B', 'Join'].includes(s.name) })) };
  const routes = [{ name: '_tabs', state: { index: 1, routes: [{ name: 'A' }, { name: 'B' }] } }, { name: 'Thanks' }, { name: 'Join' }];
  expect(showSidebar(gallery, { routes, index: 0 })).toBe(false);
  expect(showSidebar(gallery, { routes, index: 1 })).toBe(true);
  expect(showSidebar(gallery, { routes, index: 2 })).toBe(false);
  expect(showSidebar(app, { routes, index: 2 })).toBe(true);
});
