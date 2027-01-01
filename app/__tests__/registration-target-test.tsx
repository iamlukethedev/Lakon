import { useNavigation, useRoute } from '@react-navigation/native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { signInWith, useRegistration } from '../src/lakon/session';
import { LakonApp } from '../src/lakon/shell';
import { Button, Text } from '../src/ui';
import { mockFetch } from '../test-utils';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => {} }));

const Home = () => <Text>First tab</Text>;
const Account = () => <Text>My account</Text>;
const Board = () => <Text>Club notices</Text>;
const Join = () => <Text>Join us</Text>;
function Detail() {
  const navigation = useNavigation();
  const { params } = useRoute();
  return <Button title={'Back from ' + (params as { id: string }).id} onPress={() => navigation.goBack()} />;
}

test.each(['Account', 'Detail'])('registration opens %s only after authentication', async destination => {
  const requests = mockFetch();
  await render(<LakonApp name="Club" tabs={['Home', 'Account']} open={['Join']} roles={['member']} passwords usernames screens={[
    { name: 'Home', title: 'Home', component: Home },
    { name: 'Account', title: 'Account', component: Account },
    { name: 'Join', title: 'Join', component: Join },
    { name: 'Detail', title: 'Item', component: Detail },
  ]} />);
  await screen.findByLabelText('Username');
  await act(async () => signInWith('river', 'ExampleText', { name: destination, params: { id: '42' } }));
  expect(screen.queryByText('Back from 42')).toBeNull();
  expect(screen.queryByText('My account')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Join' })).toBeNull();
  expect(requests.at(-1)?.path).toBe('/_signin/password');
  requests.at(-1)!.respond({ user: { id: 'one', role: 'member' } });
  if (destination === 'Detail') {
    await fireEvent.press(await screen.findByText('Back from 42'));
    expect(await screen.findByText('First tab')).toBeOnTheScreen();
  } else {
    expect(await screen.findByText('My account')).toBeOnTheScreen();
  }
});

test.each([true, false])('registration can open a public screen after sign-in (tab %s)', async tab => {
  const requests = mockFetch();
  await render(<LakonApp name="Club" tabs={tab ? ['Home', 'Board'] : ['Home', 'Account']} open={['Join', 'Board']} roles={['member']} passwords usernames screens={[
    { name: 'Home', title: 'Home', component: Home },
    { name: 'Account', title: 'Account', component: Account },
    { name: 'Join', title: 'Join', component: Join },
    { name: 'Board', title: 'Board', component: Board },
  ]} />);
  await screen.findByLabelText('Username');
  await act(async () => signInWith('river', 'ExampleText', { name: 'Board' }));
  expect(screen.queryByText('Club notices')).toBeNull();
  expect(requests.at(-1)?.path).toBe('/_signin/password');
  requests.at(-1)!.respond({ user: { id: 'one', role: 'member' } });
  expect(await screen.findByText('Club notices')).toBeOnTheScreen();
});

test('a late registration reply cannot open a shared tab after leaving the form', async () => {
  const requests = mockFetch();
  let finish!: () => void;
  function Form() {
    const begin = useRegistration();
    const navigation = useNavigation();
    return <Button title="Send and leave" onPress={() => {
      const handOver = begin();
      finish = () => handOver('river', 'ExampleText', { name: 'Board' });
      navigation.goBack();
    }} />;
  }
  await render(<LakonApp name="Club" tabs={['Home', 'Board']} open={['Join', 'Board']} roles={['member']} passwords usernames screens={[
    { name: 'Home', title: 'Home', component: Home },
    { name: 'Board', title: 'Board', component: Board },
    { name: 'Join', title: 'Join', component: Form },
  ]} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Join' }));
  await fireEvent.press(await screen.findByText('Send and leave'));
  await screen.findByLabelText('Username');
  await act(async () => finish());
  expect(requests.some(request => request.path === '/_signin/password')).toBe(false);
  expect(screen.getByLabelText('Username')).toBeOnTheScreen();
});

test('changing an email while waiting cannot redirect a registration code', async () => {
  const requests = mockFetch();
  await render(<LakonApp name="Club" home="Home" roles={['member']} passwords screens={[
    { name: 'Home', title: 'Home', component: Home },
  ]} />);
  await screen.findByLabelText('Email');
  await act(async () => signInWith('original@club.example', 'ExampleText', { name: 'Home' }));
  await fireEvent.changeText(screen.getByLabelText('Email'), 'later@club.example');
  requests.at(-1)!.respond({ challenge: 'first' });
  await screen.findByLabelText('Code');
  await fireEvent.press(await screen.findByRole('button', { name: 'Email me a code instead' }));
  expect(requests.at(-1)?.body).toEqual({ email: 'original@club.example' });
});
