// The look: the sidebar of a wide screen, the pictures of `image`, and the app's own colour.
import { useNavigation } from '@react-navigation/native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Dimensions, StyleSheet } from 'react-native';

import { Picture } from '../src/lakon/runtime';
import { LakonApp } from '../src/lakon/shell';
import { Button, Screen, Text } from '../src/ui';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const page = (label: string, to?: string) =>
  function Page() {
    const navigation = useNavigation<{ navigate(name: string): void }>();
    return (
      <Screen scroll>
        <Text>{label}</Text>
        {to && <Button title={`to ${to}`} onPress={() => navigation.navigate(to)} />}
      </Screen>
    );
  };

const screens = [
  { name: 'A', title: 'First', component: page('on A', 'C') },
  { name: 'B', title: 'Second', component: page('on B') },
  { name: 'C', title: 'Third', component: page('on C') },
];

const phone = Dimensions.get('window');
const size = (width: number) => act(() => Dimensions.set({ window: { ...phone, width } }));
afterEach(() => size(phone.width));

test('a wide screen has a sidebar, on pushed screens too, and titles its own pages', async () => {
  await size(1280);
  await render(<LakonApp name="Desk" screens={screens} tabs={['A', 'B']} />);
  expect(screen.getByText('Desk')).toBeOnTheScreen();
  expect(screen.getByRole('tab', { name: 'First', selected: true })).toBeOnTheScreen();
  expect(screen.getByRole('header', { name: 'First' })).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole('button', { name: 'to C' }));
  expect(await screen.findByText('on C')).toBeOnTheScreen();
  expect(screen.getByRole('tab', { name: 'First', selected: true })).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Back' })).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole('tab', { name: 'Second' }));
  expect(await screen.findByText('on B')).toBeOnTheScreen();
  expect(screen.getByRole('tab', { name: 'Second', selected: true })).toBeOnTheScreen();
  expect(screen.queryByText('on C')).toBeNull();
});

test('a phone keeps its tabs along the bottom and has no sidebar', async () => {
  await render(<LakonApp name="Desk" screens={screens} tabs={['A', 'B']} />);
  expect(screen.queryByText('Desk')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  expect(screen.getByText('on A')).toBeOnTheScreen();
});

test('the colour of `theme` is what buttons are filled with', async () => {
  await render(<LakonApp name="Desk" screens={screens} tabs={['A', 'B']} theme={{ color: '#7a1f2b', character: 'sharp' }} />);
  expect(StyleSheet.flatten(screen.getByRole('button', { name: 'to C' }).props.style)).toMatchObject({ backgroundColor: '#7a1f2b', borderRadius: 3 });
});

test('a picture is named for what it shows, and says it where it cannot be had', async () => {
  const { rerender } = await render(<Picture uri={null} label="Ann" />);
  expect(screen.queryByRole('image', { name: 'Ann' })).toBeNull();

  await rerender(<Picture uri="https://example.org/ann.png" label="Ann" round />);
  const box = screen.getByRole('image', { name: 'Ann' });
  expect(StyleSheet.flatten(box.props.style)).toMatchObject({ width: 88, height: 88, borderRadius: 999 });
  expect(screen.queryByText('Ann')).toBeNull();

  // An address that is not https is never asked for.
  await rerender(<Picture uri="http://example.org/ann.png" label="Ann" />);
  expect(screen.getByText('Ann')).toBeOnTheScreen();
  expect(StyleSheet.flatten(screen.getByRole('image', { name: 'Ann' }).props.style)).toMatchObject({ width: 320, aspectRatio: 4 / 3 });
});
