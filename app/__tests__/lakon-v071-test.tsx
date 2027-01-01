// Lakon 0.7.1 at runtime: what is typed stays with its row, a `quiet danger` button is red, a line in a section
// keeps its own edges, and the tabs follow a role that a request changes.
import { useNavigation } from '@react-navigation/native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';
import { StyleSheet, TextInput } from 'react-native';

import { ActionButton, Item, Rows } from '../src/lakon/runtime';
import { LakonApp } from '../src/lakon/shell';
import { api } from '../src/shared/api';
import { Button, List, Screen, Section, Text } from '../src/ui';
import { DEFAULT_COLOR, makeTheme } from '../src/ui/theme';
import { mockFetch } from '../test-utils';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-secure-store', () => ({ getItemAsync: async () => 'token', setItemAsync: async () => {}, deleteItemAsync: async () => {} }));

/** A box that holds its own text, as a form's or a typed day's does. */
function Box({ label }: { label: string }) {
  const [text, setText] = useState('');
  return <TextInput accessibilityLabel={label} value={text} onChangeText={setText} />;
}
const typed = (label: string) => screen.queryByLabelText(label)?.props.value;

test('two rows with one key do not pass what is typed from one to the other', async () => {
  type Row = { id: string; name: string };
  const list = (rows: Row[]) => <List scrollable={false} data={rows} keyExtractor={(row) => row.id} renderItem={(row) => <Box label={row.name} />} />;
  const ann = { id: 'court', name: 'Ann' };
  const ben = { id: 'court', name: 'Ben' };
  const view = await render(list([ann, ben]));
  await fireEvent.changeText(screen.getByLabelText('Ann'), 'late');
  await view.rerender(list([ben]));
  expect(typed('Ben')).toBe('');
});

test('a row of `rows` keeps its own box when one above it is removed', async () => {
  function Form() {
    const [value, setValue] = useState([{ n: 'a' }, { n: 'b' }]);
    return (
      <Rows label="Stop" min={1} blank={{ n: '' }} check={{}} value={value} onChange={setValue}>
        {() => <Box label="note" />}
      </Rows>
    );
  }
  await render(<Form />);
  await fireEvent.changeText(screen.getAllByLabelText('note')[1]!, 'second');
  await fireEvent.press(screen.getByRole('button', { name: 'Remove stop 1' }));
  expect(typed('note')).toBe('second');
});

test('a `quiet danger` button is written in red', async () => {
  await render(<ActionButton label="Remove" bare danger run={async () => {}} />);
  const ink = StyleSheet.flatten(screen.getByText('Remove').props.style).color;
  expect(ink).toBe(makeTheme({ color: DEFAULT_COLOR }).light.danger);
});

test('a line in a section takes no edges from a row of the list around the section', async () => {
  await render(
    <List
      scrollable={false}
      data={['Morning', 'Midday']}
      keyExtractor={(part) => part}
      renderItem={(part) => (
        <Section title={part}>
          <Item>
            <Text>{`${part} visitor`}</Text>
          </Item>
        </Section>
      )}
    />,
  );
  const edges = (name: string) => {
    let node = screen.getByText(name).parent;
    while (node && !('borderBottomWidth' in (StyleSheet.flatten(node.props.style) ?? {}))) node = node.parent;
    const { borderTopWidth, borderBottomWidth, borderLeftWidth } = StyleSheet.flatten(node!.props.style);
    return { borderTopWidth, borderBottomWidth, borderLeftWidth };
  };
  expect(edges('Midday visitor')).toEqual(edges('Morning visitor'));
});

test('the tabs follow a role that a request changes', async () => {
  const requests = mockFetch();
  // As `POST /accept then go Plot` does: to the other screen before anyone knows the new role.
  function Ask() {
    const navigation = useNavigation<{ navigate(name: string): void }>();
    return (
      <Screen>
        <Text>asking</Text>
        <Button title="Accept" onPress={() => void api('/accept', { method: 'POST' }).then(() => navigation.navigate('Plot'))} />
      </Screen>
    );
  }
  const Plot = () => (
    <Screen>
      <Text>the plot</Text>
    </Screen>
  );
  await render(
    <LakonApp
      name="Plots"
      screens={[
        { name: 'Ask', title: 'Ask', component: Ask },
        { name: 'Plot', title: 'Plot', component: Plot },
      ]}
      tabs={['Ask', 'Plot']}
      tabRoles={{ Ask: ['applicant'], Plot: ['tenant'] }}
      roles={['applicant', 'tenant']}
      rolesMove
    />,
  );
  await act(async () => requests[0]!.respond({ id: '1', role: 'applicant' }));
  expect(await screen.findByText('asking')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Accept' }));
  await act(async () => requests.at(-1)!.respond({}));
  expect(requests.at(-1)!.path).toBe('/_me');
  // The screen is up already, pushed; then it becomes a tab and stays, and the old tab goes.
  expect(await screen.findByText('the plot')).toBeOnTheScreen();
  await act(async () => requests.at(-1)!.respond({ id: '1', role: 'tenant' }));
  expect(await screen.findByText('the plot')).toBeOnTheScreen();
  expect(screen.queryByText('asking')).not.toBeOnTheScreen();
});

test.each([true, false])('a section colours only the heading, with icon %s', async (withIcon) => {
  await render(
    <Section title="Missing details" icon={withIcon ? 'warning' : undefined} tone="warning">
      <Text>Needs review</Text>
    </Section>,
  );
  const colors = makeTheme({ color: DEFAULT_COLOR }).light;
  const ink = (name: string) => StyleSheet.flatten(screen.getByText(name).props.style).color;
  expect(ink('Missing details')).toBe(colors.tone.warning.fg);
  expect(ink('Needs review')).toBe(colors.text);
});
