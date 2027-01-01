// The frame around generated screens: tabs, the stack above them, and the questions flows put to a role.
import { useNavigation, useRoute } from '@react-navigation/native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { signOut } from '../src/lakon/session';
import { LakonApp } from '../src/lakon/shell';
import { api } from '../src/shared/api';
import { Button, QueryScreen, Screen, Text, useQuery } from '../src/ui';
import { mockFetch } from '../test-utils';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-secure-store', () => ({ getItemAsync: async () => 'token', setItemAsync: async () => {}, deleteItemAsync: async () => {} }));

const go = (label: string, to: string) =>
  function Stub() {
    const navigation = useNavigation<{ navigate(name: string): void }>();
    // In a `Screen`, as every screen is: wider than a phone it draws the header.
    return (
      <Screen>
        <Text>{label}</Text>
        <Button title={`to ${to}`} onPress={() => navigation.navigate(to)} />
      </Screen>
    );
  };

const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));

test('a pushed screen can go back to a tab, and a role that is asked finds its questions', async () => {
  const requests = mockFetch();
  await render(
    <LakonApp
      name="Desk"
      screens={[
        { name: 'A', title: 'First', component: go('on A', 'C') },
        { name: 'B', title: 'Second', component: go('on B', 'A') },
        { name: 'C', title: 'Third', component: go('on C', 'B') },
      ]}
      tabs={['A', 'B']}
      roles={['agent']}
      asked={['agent']}
    />,
  );
  requests[0]!.respond({ id: '1', role: 'agent' });
  expect(await screen.findByText('on A')).toBeOnTheScreen();

  await press('to C');
  expect(await screen.findByText('on C')).toBeOnTheScreen();
  await press('to B');
  expect(await screen.findByText('on B')).toBeOnTheScreen();

  await press('Questions');
  await screen.findByRole('progressbar', {}, { timeout: 500 }).catch(() => undefined);
  const asked = requests.at(-1)!;
  expect(asked.path).toBe('/_asks');
  asked.respond([{ id: 'q1', question: 'Close it for good?', flow: 'f', createdAt: '2027-01-01T00:00:00Z' }]);
  expect(await screen.findByText('Close it for good?')).toBeOnTheScreen();
  await press('Yes');
  expect(requests.at(-1)).toMatchObject({ path: '/_asks/q1', method: 'POST', body: { answer: 'yes' } });
});

test('returning to the same screen after saving compares the new revision with fresh data', async () => {
  const requests = mockFetch();
  type RecordVersion = { revision: number };
  function Editor() {
    const navigation = useNavigation<{ navigate(name: string, params: RecordVersion): void }>();
    const { params } = useRoute<{ name: 'Editor'; key: string; params?: RecordVersion }>();
    const query = useQuery<RecordVersion>('/record');
    const save = () => {
      void api<RecordVersion>('/record', { method: 'POST' }).then((saved) => navigation.navigate('Editor', saved));
    };
    return (
      <QueryScreen query={query}>
        {record => (
          <>
            <Text>{params && record.revision !== params.revision ? 'Conflict' : 'Ready ' + record.revision}</Text>
            <Button title="Save" onPress={save} />
          </>
        )}
      </QueryScreen>
    );
  }
  await render(
    <LakonApp
      name="Desk"
      home="Editor"
      screens={[{ name: 'Editor', title: 'Editor', component: Editor, params: ['revision'], optional: ['revision'] }]}
    />,
  );
  requests[0]!.respond({ revision: 1 });
  expect(await screen.findByText('Ready 1')).toBeOnTheScreen();
  await press('Save');
  await act(async () => requests[1]!.respond({ revision: 2 }));
  expect(screen.queryByText('Conflict')).toBeNull();
  expect(requests[2]).toMatchObject({ path: '/record', method: 'GET' });
  requests[2]!.respond({ revision: 2 });
  expect(await screen.findByText('Ready 2')).toBeOnTheScreen();

  // Another writer changes the record between this save and the next read.
  await press('Save');
  await act(async () => requests[3]!.respond({ revision: 3 }));
  requests[4]!.respond({ revision: 4 });
  expect(await screen.findByText('Conflict')).toBeOnTheScreen();
});

test('targeted sign-out starts a clean public stack with a route back to sign-in', async () => {
  const requests = mockFetch();
  function Shelf() {
    const navigation = useNavigation<{ popToTop(): void }>();
    return <Button title="Return to login" onPress={() => navigation.popToTop()} />;
  }
  await render(
    <LakonApp
      name="Books"
      home="Desk"
      roles={['agent']}
      open={['Shelf']}
      screens={[
        { name: 'Desk', title: 'Desk', component: () => <Text>Private records</Text> },
        { name: 'Shelf', title: 'Shelf', component: Shelf },
      ]}
    />,
  );
  requests[0]!.respond({ id: '1', role: 'agent' });
  expect(await screen.findByText('Private records')).toBeOnTheScreen();
  await act(async () => void signOut('Shelf'));
  expect(requests.at(-1)).toMatchObject({ path: '/_signout', method: 'POST' });
  await act(async () => requests.at(-1)!.respond(undefined, 204));
  expect(await screen.findByText('Return to login')).toBeOnTheScreen();
  expect(screen.queryByText('Private records')).toBeNull();
  await press('Return to login');
  expect(await screen.findByText('Send code')).toBeOnTheScreen();
});

test('app sign-out works on a private tab and pushed page without leaking into the visitor stack', async () => {
  const requests = mockFetch();
  await render(
    <LakonApp
      name="Books"
      tabs={['Desk', 'Other']}
      roles={['agent']}
      open={['Shelf']}
      signOutTo="Shelf"
      customSignOut={['Other']}
      screens={[
        { name: 'Desk', title: 'Desk', component: go('Private records', 'Other') },
        { name: 'Other', title: 'Other', component: go('Custom exit', 'Details') },
        { name: 'Details', title: 'Details', component: go('Private details', 'Desk') },
        { name: 'Shelf', title: 'Shelf', component: go('Public shelf', 'Shelf') },
      ]}
    />,
  );
  requests[0]!.respond({ id: '1', role: 'agent' });
  expect(await screen.findByText('Private records')).toBeOnTheScreen();
  expect(screen.getByText('Sign out')).toBeOnTheScreen();
  await press('to Other');
  expect(screen.queryByText('Sign out')).toBeNull();
  await press('to Details');
  expect(await screen.findByText('Private details')).toBeOnTheScreen();
  // The native stack mock also mounts the hidden native header on wide screens.
  await fireEvent.press(screen.getAllByRole('button', { name: 'Sign out' })[0]!);
  expect(requests.at(-1)).toMatchObject({ path: '/_signout', method: 'POST' });
  await act(async () => requests.at(-1)!.respond(undefined, 204));
  expect(await screen.findByText('Public shelf')).toBeOnTheScreen();
  expect(screen.queryByText('Private records')).toBeNull();
  expect(screen.queryByText('Private details')).toBeNull();
  expect(screen.queryByText('Sign out')).toBeNull();
});

test.each([false, true])('a signed-in guest redirect uses only available tabs (hidden %s)', async hidden => {
  const requests = mockFetch();
  const visitor = jest.fn();
  const restricted = jest.fn();
  function Visitor() { visitor(); return <Text>visitor form</Text>; }
  function Restricted() { restricted(); return <Text>staff only</Text>; }
  await render(
    <LakonApp
      name="Library"
      roles={['member', 'staff']}
      tabs={['Desk', 'Catalogue', 'Staff']}
      tabRoles={{ Staff: ['staff'] }}
      open={['Landing']}
      guest={['Landing']}
      guestRedirects={[['Landing', hidden ? 'Staff' : 'Catalogue']]}
      screens={[
        { name: 'Desk', title: 'Desk', component: go('member home', 'Landing') },
        { name: 'Catalogue', title: 'Catalogue', component: go('member catalogue', 'Desk') },
        { name: 'Staff', title: 'Staff', component: Restricted },
        { name: 'Landing', title: 'Welcome', component: Visitor },
      ]}
    />,
  );
  requests[0]!.respond({ id: '1', role: 'member' });
  await screen.findByText('member home');
  await press('to Landing');
  expect(await screen.findByText(hidden ? 'member home' : 'member catalogue')).toBeOnTheScreen();
  expect(visitor).not.toHaveBeenCalled();
  expect(restricted).not.toHaveBeenCalled();
});
