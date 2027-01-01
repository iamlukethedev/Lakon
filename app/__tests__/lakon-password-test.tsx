// Sign-in by password: the screen, the step to the emailed code, and going there from registering.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Keyboard, Platform } from 'react-native';

import { FormBlock } from '../src/lakon/runtime';
import { OutsideInline, useRegistration } from '../src/lakon/session';
import { LakonApp } from '../src/lakon/shell';
import { api } from '../src/shared/api';
import { PasswordField, rules, Screen, Text, TextField } from '../src/ui';
import { mockFetch } from '../test-utils';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockStore.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockStore.set(key, value),
  deleteItemAsync: async (key: string) => void mockStore.delete(key),
}));

const Home = () => <Text>inside</Text>;
const screens = [{ name: 'Home', title: 'Home', component: Home }];
const app = <LakonApp name="Desk" screens={screens} home="Home" roles={['member']} passwords />;
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const settle = () => act(async () => {});
const user = { id: '1', role: 'member', email: 'a@b.co' };

test('a password is hidden until asked for, has the names a password manager knows, and is sent as typed', async () => {
  mockStore.clear();
  const requests = mockFetch();
  await render(app);
  await screen.findByLabelText('Email');
  expect(screen.getByLabelText('Email').props.autoComplete).toBe('username');
  const box = () => screen.getByLabelText('Password');
  expect(box().props).toMatchObject({ secureTextEntry: true, autoComplete: 'current-password', autoCapitalize: 'none', autoCorrect: false });
  await press('Show password');
  expect(box().props.secureTextEntry).toBe(false);
  await press('Hide password');
  expect(box().props.secureTextEntry).toBe(true);

  await type('Email', ' a@b.co ');
  await press('Sign in');
  expect(screen.getByText('Enter your password')).toBeOnTheScreen();
  expect(requests).toHaveLength(0);
  await type('Password', ' two words ');
  await press('Sign in');
  expect(requests[0]).toMatchObject({ path: '/_signin/password', body: { email: 'a@b.co', password: ' two words ' } });
  requests[0]!.respond({ token: 't', user });
  expect(await screen.findByText('inside')).toBeOnTheScreen();
});

test('a challenge in place of a token leads to the code, with a way back', async () => {
  mockStore.clear();
  const requests = mockFetch();
  await render(app);
  await screen.findByLabelText('Email').catch(() => {});
  // The token of the test before is gone with its store, so this starts signed out.
  if (requests.length) requests.shift()!.respond({ error: 'Sign in first' }, 401);
  await settle();
  await type('Email', 'a@b.co');
  await type('Password', 'not the one');
  await press('Sign in');
  requests.at(-1)!.respond({ challenge: 'c1' });
  await settle();
  expect(screen.getByText(/don't match, or this is your first time here/)).toBeOnTheScreen();
  expect(screen.queryByLabelText('New password (optional)')).toBeNull();
  await press('Try the password again');
  expect(screen.getByLabelText('Password').props.value).toBe('not the one');

  await press('Email me a code instead');
  expect(requests.at(-1)).toMatchObject({ path: '/_signin', body: { email: 'a@b.co' } });
  requests.at(-1)!.respond({ challenge: 'c2' });
  await settle();
  const fresh = screen.getByLabelText('New password (optional)');
  expect(fresh.props).toMatchObject({ secureTextEntry: true, autoComplete: 'current-password', textContentType: 'password' });
  await type('New password (optional)', 'short');
  await type('Code', '12345678');
  const before = requests.length;
  await press('Sign in');
  expect(screen.getByText(/8 characters or more/)).toBeOnTheScreen();
  expect(requests).toHaveLength(before);
  await type('New password (optional)', 'long enough now');
  await press('Sign in');
  expect(requests.at(-1)).toMatchObject({ path: '/_signin/verify', body: { challenge: 'c2', code: '12345678', password: 'long enough now' } });
  requests.at(-1)!.respond({ token: 't', user });
  expect(await screen.findByText('inside')).toBeOnTheScreen();
});

function Register() {
  const startRegistration = useRegistration();
  return (
    <Screen scroll>
      <FormBlock<{ email: string; password: string }>
        button="Join"
        initial={{ email: '', password: '' }}
        rules={() => ({ email: [rules.required()], password: [rules.required(), rules.password()] })}
        secret={['password']}
        submit={async (f, reset) => {
          const signInWith = startRegistration();
          await api('/register', { method: 'POST', body: { email: f.email, password: f.password } });
          signInWith(f.email, f.password);
          reset();
        }}
      >
        {(form) => (
          <>
            <TextField label="Your email" {...form.field('email')} />
            <PasswordField label="Choose a password" autoComplete="new-password" {...form.field('password')} />
          </>
        )}
      </FormBlock>
    </Screen>
  );
}

test('registering goes on to the code step', async () => {
  mockStore.clear();
  const requests = mockFetch();
  await render(
    <LakonApp name="Desk" screens={[...screens, { name: 'Register', title: 'Register', component: Register }]} home="Home" roles={['member']} open={['Register']} passwords />,
  );
  await settle();
  if (requests.length) requests.shift()!.respond({ error: 'Sign in first' }, 401);
  await settle();
  await press('Register');
  await settle();
  await type('Your email', 'new@b.co');
  await type('Choose a password', ' spaced out words ');
  await press('Join');
  expect(requests.at(-1)).toMatchObject({ path: '/register', body: { email: 'new@b.co', password: ' spaced out words ' } });
  requests.at(-1)!.respond({ ok: true });
  await settle();
  await settle();
  expect(requests.at(-1)).toMatchObject({ path: '/_signin/password', body: { email: 'new@b.co', password: ' spaced out words ' } });
  requests.at(-1)!.respond({ challenge: 'c3' });
  await settle();
  expect(screen.getByLabelText('Code')).toBeOnTheScreen();
  // Nothing they did was wrong, and no code is said to be sure to come: the address may be taken.
  expect(screen.getByText('Almost done. If new@b.co is new here, an 8-digit code is on its way to it.')).toBeOnTheScreen();
  expect(screen.queryByText(/don't match/)).toBeNull();
  // A new attempt of their own is told of as any other.
  await press('Try the password again');
  expect(screen.getByLabelText('Password').props.value).toBe('');
  await type('Password', 'second attempt');
  await press('Sign in');
  await act(async () => void requests.at(-1)!.respond({ challenge: 'c4' }));
  expect(screen.getByText(/don't match, or this is your first time here/)).toBeOnTheScreen();
  expect(screen.queryByText(/Almost done/)).toBeNull();

  // And again, in the same sitting.
  await press('Register');
  await settle();
  await type('Your email', 'two@b.co');
  await type('Choose a password', 'another long one');
  await press('Join');
  requests.at(-1)!.respond({ ok: true });
  await settle();
  await settle();
  expect(requests.at(-1)).toMatchObject({ path: '/_signin/password', body: { email: 'two@b.co', password: 'another long one' } });
});

test('where someone else set the password, the first code asks for one of their own, and is not used up', async () => {
  mockStore.clear();
  const requests = mockFetch();
  await render(app);
  await screen.findByLabelText('Email');
  await type('Email', 'a@b.co');
  await type('Password', 'the given one');
  await press('Sign in');
  await act(async () => void requests.at(-1)!.respond({ challenge: 'c1' }));
  expect(screen.queryByLabelText('Your own password')).toBeNull();
  await type('Code', '12345678');
  await act(async () => void requests.at(-1)!.respond({ error: 'Choose your own password to finish signing in', fields: { password: 'Choose your own password' } }, 400));
  expect(screen.getByText('Your code is right. Choose your own password to finish signing in.')).toBeOnTheScreen();
  expect(screen.getByLabelText('Your own password').props).toMatchObject({ secureTextEntry: true, autoComplete: 'current-password' });

  // Too short is said at the box, and nothing is sent.
  const before = requests.length;
  await type('Your own password', 'short');
  await press('Sign in');
  expect(requests).toHaveLength(before);
  expect(screen.getByText('A password has 8 characters or more.')).toBeOnTheScreen();
  await type('Your own password', 'the given one');
  await press('Sign in');
  await act(async () => void requests.at(-1)!.respond({ error: 'Invalid input', fields: { password: 'Choose a different one from the one you were given' } }, 400));
  expect(screen.getByText('Choose a different one from the one you were given')).toBeOnTheScreen();
  await type('Your own password', 'one of my own 1');
  await press('Sign in');
  expect(requests.at(-1)).toMatchObject({ path: '/_signin/verify', body: { challenge: 'c1', code: '12345678', password: 'one of my own 1' } });
  await act(async () => void requests.at(-1)!.respond({ token: 't', user }));
  expect(await screen.findByText('inside')).toBeOnTheScreen();
});

test('a refusal asks again who they are, where a role can change: another window may have changed it', async () => {
  mockStore.set('lakon.token', 'kept');
  const requests = mockFetch();
  await render(<LakonApp name="Desk" screens={screens} home="Home" roles={['member', 'manager']} rolesMove />);
  await settle();
  requests[0]!.respond(user);
  expect(await screen.findByText('inside')).toBeOnTheScreen();
  const refused = api('/people').catch(() => {});
  await act(async () => {
    requests.at(-1)!.respond({ error: 'You may not do this' }, 403);
    await refused;
  });
  expect(requests.at(-1)).toMatchObject({ path: '/_me' });

  // The same person, refused again and again: one question each time, and nothing is loaded anew.
  const before = requests.length;
  await act(async () => void requests.at(-1)!.respond(user));
  await settle();
  expect(requests).toHaveLength(before);
  // Nor is a refusal of the question itself asked about.
  const again = api('/people').catch(() => {});
  await act(async () => {
    requests.at(-1)!.respond({ error: 'You may not do this' }, 403);
    await again;
  });
  const asked = requests.length;
  await act(async () => void requests.at(-1)!.respond({ error: 'No' }, 403));
  await settle();
  expect(requests).toHaveLength(asked);
});

test.each([
  ['ios', 'current-password', 'password'],
  ['android', 'new-password', 'newPassword'],
  ['web', 'new-password', 'newPassword'],
] as const)('on %s a new password is named so that typing it works', async (os, autoComplete, textContentType) => {
  jest.replaceProperty(Platform, 'OS', os);
  await render(<PasswordField label="New" value="" onChange={() => {}} autoComplete="new-password" />);
  expect(screen.getByLabelText('New').props).toMatchObject({ autoComplete, textContentType });
  jest.restoreAllMocks();
});

// Return can come before the screen has been drawn with the last letter, and a tap too: both are sent here
// before any redraw.
describe('what is sent is what was typed, though the screen is not drawn again in between', () => {
  const at = (label: string) => screen.getByLabelText(label).props;
  const returned = (label: string, text: string) => {
    const { onChangeText, onSubmitEditing } = at(label);
    return act(async () => {
      onChangeText(text);
      onSubmitEditing({ nativeEvent: { text } });
    });
  };
  const tapped = (label: string, text: string, button: string) => {
    const { onChangeText } = at(label);
    const pressed = screen.getByRole('button', { name: button });
    return act(async () => {
      onChangeText(text);
      void fireEvent.press(pressed);
    });
  };
  async function signedOut() {
    mockStore.clear();
    const requests = mockFetch();
    await render(app);
    await settle();
    if (requests.length) requests.shift()!.respond({ error: 'Sign in first' }, 401);
    await screen.findByLabelText('Email');
    return requests;
  }
  async function atCode() {
    const requests = await signedOut();
    await type('Email', 'a@b.co');
    await press('Email me a code instead');
    await act(async () => void requests.at(-1)!.respond({ challenge: 'c1' }));
    return requests;
  }

  test.each([
    ['Return in the email box', 'Email', 'a@b.co', 'a@b.c'],
    ['Return in the password box', 'Password', 'the password', 'the passwor'],
  ])('%s', async (_, box, whole, part) => {
    const requests = await signedOut();
    if (box === 'Email') await type('Password', 'the password');
    else await type('Email', 'a@b.co');
    await type(box, part);
    await returned(box, whole);
    expect(requests.at(-1)).toMatchObject({ path: '/_signin/password', body: { email: 'a@b.co', password: 'the password' } });
  });

  test('a tap on Sign in', async () => {
    const requests = await signedOut();
    await type('Email', 'a@b.co');
    await type('Password', 'the passwor');
    await tapped('Password', 'the password', 'Sign in');
    expect(requests.at(-1)).toMatchObject({ body: { email: 'a@b.co', password: 'the password' } });
  });

  test('a tap on Email me a code instead', async () => {
    const requests = await signedOut();
    await type('Email', 'a@b.c');
    await tapped('Email', 'a@b.co', 'Email me a code instead');
    expect(requests.at(-1)).toMatchObject({ path: '/_signin', body: { email: 'a@b.co' } });
  });

  test('Return in the new password box', async () => {
    const requests = await atCode();
    await type('New password (optional)', 'startingher');
    await type('Code', '12345678');
    await returned('New password (optional)', 'startinghere');
    expect(requests.at(-1)).toMatchObject({ path: '/_signin/verify', body: { code: '12345678', password: 'startinghere' } });
  });

  test('Return in the code box, and a code typed to the end, beside a password', async () => {
    const requests = await atCode();
    await type('New password (optional)', 'startingher');
    const before = requests.length;
    const fresh = at('New password (optional)');
    const code = at('Code');
    await act(async () => {
      fresh.onChangeText('startinghere');
      code.onChangeText('12345678');
      code.onSubmitEditing({ nativeEvent: { text: '12345678' } });
    });
    // With a password typed, eight digits alone send nothing: Return does, once.
    expect(requests).toHaveLength(before + 1);
    expect(requests.at(-1)).toMatchObject({ path: '/_signin/verify', body: { code: '12345678', password: 'startinghere' } });
  });

  test('a tap on Sign in beside the code', async () => {
    const requests = await atCode();
    await type('New password (optional)', 'startingher');
    await type('Code', '1234567');
    const fresh = at('New password (optional)');
    const code = at('Code');
    const pressed = screen.getByRole('button', { name: 'Sign in' });
    await act(async () => {
      fresh.onChangeText('startinghere');
      code.onChangeText('12345678');
      void fireEvent.press(pressed);
    });
    expect(requests.at(-1)).toMatchObject({ path: '/_signin/verify', body: { code: '12345678', password: 'startinghere' } });
  });
});

test('once the code is right, the screen says only what is left to do', async () => {
  mockStore.clear();
  const requests = mockFetch();
  await render(app);
  await screen.findByLabelText('Email');
  await type('Email', 'a@b.co');
  await type('Password', 'the given one');
  await press('Sign in');
  await act(async () => void requests.at(-1)!.respond({ challenge: 'c1' }));
  await type('Code', '12345678');
  await act(async () => void requests.at(-1)!.respond({ error: 'Choose your own password to finish signing in', fields: { password: 'Choose your own password' } }, 400));
  expect(screen.getAllByText(/Choose your own password to finish/)).toHaveLength(1);
  expect(screen.getByText('Your code is right. Choose your own password to finish signing in.')).toBeOnTheScreen();
  expect(screen.queryByText(/don't match/)).toBeNull();
  expect(screen.getByLabelText('Code').props.value).toBe('12345678');
  // Of another code, it is not said.
  await type('Code', '1234567');
  expect(screen.queryByText(/Your code is right/)).toBeNull();
  expect(screen.getByText('Choose your own password to finish signing in.')).toBeOnTheScreen();
  expect(screen.queryByText(/don't match/)).toBeNull();
});

test('a failed sign-in that stays on the screen puts the keyboard away, and Return keeps it for the code', async () => {
  const dismiss = jest.spyOn(Keyboard, 'dismiss');
  mockStore.clear();
  const requests = mockFetch();
  await render(app);
  await settle();
  if (requests.length) requests.shift()!.respond({ error: 'Sign in first' }, 401);
  await screen.findByLabelText('Email');
  for (const label of ['Email', 'Password']) expect(screen.getByLabelText(label).props.submitBehavior).toBe('submit');
  dismiss.mockClear();
  await press('Sign in');
  expect(dismiss).toHaveBeenCalledTimes(1);
  await press('Sign in');
  expect(dismiss).toHaveBeenCalledTimes(2);
  await type('Email', 'a@b.co');
  await type('Password', 'the password');
  await press('Sign in');
  expect(dismiss).toHaveBeenCalledTimes(2);
  await act(async () => void requests.at(-1)!.respond({ error: 'Too many tries. Wait a while' }, 429));
  expect(dismiss).toHaveBeenCalledTimes(3);
  await press('Sign in');
  await act(async () => void requests.at(-1)!.respond({ challenge: 'c1' }));
  expect(screen.getByLabelText('Code').props.autoFocus).toBe(true);
  expect(dismiss).toHaveBeenCalledTimes(3);
  dismiss.mockRestore();
});

test('username sign-in keeps the username and drops a rejected password without email recovery', async () => {
  mockStore.clear();
  const requests = mockFetch();
  await render(<LakonApp name="Desk" screens={screens} home="Home" roles={['member']} passwords usernames signInError="Wrong details." />);
  if (requests.length) requests.shift()!.respond({ error: 'Sign in first' }, 401);
  await screen.findByLabelText('Username');
  expect(screen.queryByText('Email me a code instead')).toBeNull();
  await type('Username', ' Sky ');
  await type('Password', 'test sample only');
  await press('Sign in');
  expect(requests[0]).toMatchObject({ path: '/_signin/password', body: { username: 'Sky', password: 'test sample only' } });
  requests[0]!.respond({ error: 'Sign-in failed' }, 401);
  expect(await screen.findByText('Wrong details.')).toBeOnTheScreen();
  expect(screen.getByLabelText('Username').props.value).toBe(' Sky ');
  expect(screen.getByLabelText('Password').props.value).toBe('');
  expect(screen.queryByLabelText('Code')).toBeNull();
});

test('a password-only email login sends a username without offering email recovery', async () => {
  mockStore.clear();
  const requests = mockFetch();
  await render(<LakonApp name="Club" screens={screens} home="Home" roles={['member']} passwords usernames="email" />);
  if (requests.length) requests.shift()!.respond({ error: 'Sign in first' }, 401);
  await screen.findByLabelText('Email');
  expect(screen.queryByText('Email me a code instead')).toBeNull();
  await type('Email', 'sky@example.org');
  await type('Password', 'test sample only');
  await press('Sign in');
  expect(requests[0]).toMatchObject({ path: '/_signin/password', body: { username: 'sky@example.org', password: 'test sample only' } });
  requests[0]!.respond({ error: 'Sign-in failed' }, 401);
  expect(await screen.findByText('Sign-in failed.')).toBeOnTheScreen();
  expect(screen.getByLabelText('Email').props.value).toBe('sky@example.org');
  expect(screen.getByLabelText('Password').props.value).toBe('');
});

test('custom password minimum wording never describes an overlong password as short', () => {
  const check = rules.password(12, 'Too short.', 'Invalid password.');
  expect(check('small')).toBe('Too short.');
  expect(check('a'.repeat(12))).toBeUndefined();
  expect(check('a'.repeat(201))).toBe('Invalid password.');
  expect(rules.password(10, 'Too short.')('b'.repeat(201))).toBe('Use 200 characters or fewer');
});

test.each([true, 'email'] as const)('custom failure text also covers invalid local credentials for %s', async usernames => {
  mockStore.clear();
  const requests = mockFetch();
  await render(<LakonApp name="Club" screens={screens} home="Home" roles={['member']} passwords usernames={usernames} signInError="Wrong details." />);
  if (requests.length) requests.shift()!.respond({ error: 'Sign in first' }, 401);
  const label = usernames === true ? 'Username' : 'Email';
  await screen.findByLabelText(label);
  await press('Sign in');
  expect(screen.getAllByText('Wrong details.')).toHaveLength(1);
  await type(label, usernames === true ? 'reader' : 'reader@example.org');
  expect(screen.queryByText('Wrong details.')).toBeNull();
  await press('Sign in');
  expect(screen.getAllByText('Wrong details.')).toHaveLength(1);
  await type('Password', 'Sample value');
  await type(label, usernames === true ? '  ' : 'invalid');
  await press('Sign in');
  expect(screen.getAllByText('Wrong details.')).toHaveLength(1);
  expect(requests).toHaveLength(0);
});

test.each([true, false])('inline registration keeps secrets out of manual login (manual attempt %s)', async (manual) => {
  mockStore.clear();
  const requests = mockFetch();
  await render(
    <LakonApp name="Desk" screens={[...screens, { name: 'Register', title: 'Register', component: Register }]} home="Home" roles={['member']} open={['Register']} inlineJoin="Register" passwords />,
  );
  await settle();
  if (requests.length) requests.shift()!.respond({ error: 'Sign in first' }, 401);
  await settle();
  await type('Your email', 'new@b.co');
  await type('Choose a password', 'registration only');
  await press('Join');
  const join = requests.at(-1)!;
  expect(join.path).toBe('/register');
  if (manual) {
    await type('Email', 'other@b.co');
    await type('Password', 'manual only');
    await press('Sign in');
  }
  join.respond({ ok: true });
  await settle();
  expect(screen.getByLabelText('Password').props.value).toBe(manual ? 'manual only' : '');
  expect(requests.at(-1)?.body).toMatchObject({ email: manual ? 'other@b.co' : 'new@b.co' });
  expect(screen.getByLabelText('Email').props.value).toBe(manual ? 'other@b.co' : 'new@b.co');
});

test('password minimum message names the field and respects custom wording', () => {
  expect(rules.password()('short')).toBe('Use 8 characters or more');
  expect(rules.password(12)('short')).toBe('Password must be at least 12 characters.');
  expect(rules.password(10, undefined, 'Check your password.')('short')).toBe('Check your password.');
  expect(rules.password(10, 'Too short.')('short')).toBe('Too short.');
});

test('registration caps count normalized characters and use the upper bound message', () => {
  const check = rules.password(10, 'Short', 'Invalid', 12, 'Long');
  expect(check('😀'.repeat(13))).toBe('Long');
  expect(check('e\u0301'.repeat(12))).toBeUndefined();
  expect(check('😀'.repeat(9))).toBe('Short');
  expect(rules.password(10, undefined, 'Invalid', 12)('a'.repeat(13))).toBe('Invalid');
});

test('the optional registration rule rejects whitespace without changing the password', () => {
  for (const space of [' ', '\t', '\n', '\u00a0']) {
    expect(rules.noSpaces('Remove spaces.')('Map' + space + '22#Wave')).toBe('Remove spaces.');
  }
  expect(rules.noSpaces()('Map22#Wave')).toBeUndefined();
  expect(rules.noSpaces()('')).toBeUndefined();
  expect(rules.password()('Map 22#Wave')).toBeUndefined();
});

test('password alphabet checks use literal characters before normalization', () => {
  for (const bad of ['a b','aK','aé','a\n','a\x7f']) {
    expect(rules.passwordChars(true, 'Invalid')(bad)).toBe('Invalid');
    expect(rules.passwordChars('!?', 'Invalid')(bad)).toBe('Invalid');
  }
  expect(rules.passwordChars(true)('!xZ~')).toBeUndefined();
  expect(rules.passwordChars('')('A9z')).toBeUndefined();
  expect(rules.passwordChars('')('A9z!')).toBeTruthy();
  expect(rules.passwordChars('-]^')('A9z-]^')).toBeUndefined();
  expect(rules.passwordChars('-]^')('A9z.')).toBeTruthy();
});

test.each([true, false])('registration links disappear from both embedded menus but stay on public pages (standalone %s)', async standalone => {
  mockStore.clear();
  const requests = mockFetch();
  function Menu() {
    return <OutsideInline><Text>Open registration</Text></OutsideInline>;
  }
  function Join() {
    return <><Menu /><Register /></>;
  }
  const pages = [
    ...screens,
    { name: 'Join', title: 'Join', component: Join },
    { name: 'Summary', title: 'Summary', component: Menu, standalone },
    { name: 'Shelf', title: 'Shelf', component: Menu },
  ];
  await render(
    <LakonApp name="Desk" screens={pages} home="Home" roles={['member']} open={['Join', 'Shelf', 'Summary']}
      signInPage="Summary" inlineJoin="Join" passwords />,
  );
  await settle();
  if (requests.length) requests.shift()!.respond({ error: 'Sign in first' }, 401);
  await screen.findByLabelText('Your email');
  expect(screen.queryByText('Open registration')).toBeNull();
  if (standalone) return;
  await press('Shelf');
  expect(await screen.findByText('Open registration')).toBeOnTheScreen();
});

test.each([false, true])('shared sign-in sends only credentials and clears passwords on refusal (clear invitation %s)', async clear => {
  mockStore.clear();
  const requests = mockFetch();
  const Join = () => (
    <FormBlock button="Register" initial={{ handle: '', key: '', repeat: '', invite: '' }}
      rules={() => ({ invite: [rules.required()] })} secret={['key', 'repeat']} registration="key" sharedUsername="handle" clearOnFailure={clear ? ['invite'] : []}
      submit={async f => { await api('/register', { method: 'POST', body: f }); }}>
      {form => <>
        <TextField label="Handle" {...form.field('handle')} />
        <PasswordField label="Password" autoComplete="new-password" {...form.field('key')} />
        <PasswordField label="Repeat" autoComplete="new-password" {...form.field('repeat')} />
        <TextField label="Invitation" {...form.field('invite')} />
      </>}
    </FormBlock>
  );
  await render(<LakonApp name="Desk" screens={[...screens, { name: 'Join', title: 'Join', component: Join }]}
    home="Home" roles={['member']} open={['Join']} inlineJoin="Join" sharedLogin passwords usernames signInError="Wrong details." />);
  await settle();
  if (requests.length) requests.shift()!.respond({ error: 'Sign in first' }, 401);
  await screen.findByLabelText('Handle');
  expect(screen.getAllByLabelText('Password')).toHaveLength(1);
  await type('Handle', ' reader ');
  await type('Password', ' short ');
  await type('Repeat', 'unused');
  await type('Invitation', 'not for login');
  await press('Sign in');
  expect(requests).toHaveLength(1);
  expect(requests[0]!.path).toBe('/_signin/password');
  expect(requests[0]!.body).toEqual({ username: 'reader', password: ' short ' });
  requests[0]!.respond({ error: 'Refused' }, 401);
  await screen.findByText('Wrong details.');
  for (const label of ['Password', 'Repeat']) expect(screen.getByLabelText(label).props.value).toBe('');
  expect(screen.getByLabelText('Invitation').props.value).toBe(clear ? '' : 'not for login');
  expect(screen.getByLabelText('Handle').props.value).toBe(' reader ');
  await type('Invitation', 'ticket');
  expect(screen.queryByText('Wrong details.')).toBeNull();
  await type('Password', 'another attempt');
  await press('Register');
  await press('Sign in');
  expect(requests).toHaveLength(2);
  expect(requests[1]!.path).toBe('/register');
  requests[1]!.respond({ ok: true });
  await settle();
});

test('switching registration keeps credentials in place, drops hidden secrets and never submits on a switch', async () => {
  mockStore.clear();
  const requests = mockFetch();
  const Join = () => (
    <FormBlock button="Create account" initial={{ handle: '', key: '', repeat: '', invite: '' }}
      switchLabels={['Join now', 'Cancel']} registration="key" sharedUsername="handle" secret={['key', 'repeat']}
      rules={() => ({ invite: [rules.required()] })} submit={async (f, reset) => { await api('/register', { method: 'POST', body: f }); reset(); }}>
      {form => <>
        <TextField label="Handle" {...form.field('handle')} />
        <PasswordField label="Password" autoComplete={form.registering ? 'new-password' : 'current-password'} {...form.field('key')} />
        {form.registering && <PasswordField label="Repeat" autoComplete="new-password" {...form.field('repeat')} />}
        {form.registering && <TextField label="Invitation" {...form.field('invite')} />}
      </>}
    </FormBlock>
  );
  await render(<LakonApp name="Desk" screens={[...screens, { name: 'Join', title: 'Join', component: Join }]}
    home="Home" roles={['member']} open={['Join']} inlineJoin="Join" sharedLogin passwords usernames />);
  await settle();
  if (requests.length) requests.shift()!.respond({ error: 'Sign in first' }, 401);
  await screen.findByLabelText('Handle');
  expect(screen.queryByText('Create account')).toBeNull();
  expect(screen.queryByLabelText('Invitation')).toBeNull();
  await type('Handle', ' reader ');
  await type('Password', 'sample value');
  await press('Join now');
  expect(screen.queryByText('Sign in')).toBeNull();
  expect(screen.getByLabelText('Password').props.value).toBe('sample value');
  expect(screen.getByLabelText('Handle').props.value).toBe(' reader ');
  await type('Repeat', 'sample value');
  await type('Invitation', 'code');
  await press('Cancel');
  expect(screen.queryByLabelText('Repeat')).toBeNull();
  expect(screen.getByLabelText('Password').props.value).toBe('sample value');
  await press('Join now');
  expect(screen.getByLabelText('Repeat').props.value).toBe('');
  expect(screen.getByLabelText('Invitation').props.value).toBe('code');
  expect(requests).toHaveLength(0);
  await type('Repeat', 'sample value');
  await press('Create account');
  expect(requests).toHaveLength(1);
  expect(requests[0]!.path).toBe('/register');
  requests[0]!.respond({ error: 'Unknown invitation', fields: { invite: 'Unknown invitation' } }, 400);
  await settle();
  await press('Cancel');
  expect(screen.getByLabelText('Password').props.value).toBe('');
  expect(screen.queryByText('Unknown invitation')).toBeNull();
  await press('Join now');
  await type('Password', 'new sample');
  await type('Repeat', 'new sample');
  await press('Create account');
  requests[1]!.respond({ ok: true });
  await settle();
  expect(screen.queryByLabelText('Invitation')).toBeNull();
  expect(screen.getByLabelText('Password').props.value).toBe('');
  expect(screen.getByText('Sign in')).toBeOnTheScreen();
});
