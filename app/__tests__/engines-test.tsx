// Faults found on real phones, tablets and browsers.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as ReactNative from 'react-native';
import { Keyboard, StyleSheet, Text } from 'react-native';

import { ActionButton, Row, Stat, Tag } from '../src/lakon/runtime';
import { isMoney, isNumber, isWhole, readInteger, toNumber } from '../src/lakon/pure';
import { StatTile, useForm } from '../src/ui';
import { ListPlaceContext } from '../src/ui/display';
import { Button, Checkbox, SegmentedControl } from '../src/ui/controls';
import { makeTheme, MIN_TOUCH, spacing } from '../src/ui/theme';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const style = (node: { props: { style?: unknown } }) => StyleSheet.flatten(node.props.style as never) as Record<string, unknown>;

test('the segments of a choice have a width on a tablet: no `flex` to be read as a basis of nothing', async () => {
  await act(() => ReactNative.Dimensions.set({ window: { ...ReactNative.Dimensions.get('window'), width: 1000 } }));
  await render(<SegmentedControl label="Size" value="a" onChange={() => {}} options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} />);
  for (const segment of screen.getAllByRole('radio')) {
    expect(style(segment)).not.toHaveProperty('flex');
    expect(style(segment)).toMatchObject({ flexGrow: 0, flexBasis: 'auto' });
  }
});

test('scaled integer input keeps every typed digit until the precision check', () => {
  expect(readInteger('1.005', 3)).toBe(1005);
  expect(readInteger('2.52', 3)).toBe(2520);
  expect(readInteger('2.5200', 3)).toBeNull();
  expect(readInteger('0.1', 1)).toBe(1);
  expect(readInteger('0.000000000000001', 15)).toBe(1);
  expect(readInteger('123')).toBe(123);
  expect(readInteger('123.0')).toBeNull();
});

test('one comma is the decimal sign, unless it could be read another way', () => {
  for (const [text, value] of [['11,5', 11.5], [' -3,25 ', -3.25], [',5', 0.5], ['1,2345', 1.2345]] as const) expect(toNumber(text)).toBe(value);
  for (const text of ['1,234', '11,', ',', '1,2,3', '1.000,5', '1,000.5', '1 0,5', 'a,5', '1,5e3']) expect(toNumber(text)).toBeNull();
  expect(isNumber()('11,5')).toBeUndefined();
  expect(isMoney()('11,50')).toBeUndefined();
  expect(isMoney()('11,5050')).toBe('At most 2 decimal places');
  expect(isMoney()('5.1200000001')).toBe('At most 2 decimal places');
  expect(isMoney()('0.0000000001')).toBe('At most 2 decimal places');
  expect(isWhole()('11,5')).toBe('Must be a whole number');
});

test('a short button beside long text keeps its words whole', async () => {
  await render(
    <Row spread>
      <Text>Morwenna Pascoe, 14 minutes ago and then some more words than fit</Text>
      <ActionButton label="Delete" danger run={async () => {}} />
      <Tag value="Easy" />
    </Row>,
  );
  const cells = screen.getByTestId('row').children.map((one) => style(one as never));
  expect(cells[0]).toMatchObject({ flexShrink: 1 });
  expect(cells[1]).toMatchObject({ flexShrink: 0 });
});

test('buttons that do not fit a row go on the next line', async () => {
  await render(
    <Row>
      <Button title="Approve" onPress={() => {}} />
      <Button title="Reject" onPress={() => {}} />
      <Button title="Cancel the order" onPress={() => {}} />
    </Row>,
  );
  expect(style(screen.getByTestId('row'))).toMatchObject({ flexWrap: 'wrap' });
});

test('a form that was sent puts the keyboard away, one that was refused does not', async () => {
  const dismiss = jest.spyOn(Keyboard, 'dismiss');
  let fail = true;
  function Form() {
    const form = useForm({ initialValues: { note: 'x' }, onSubmit: async () => { if (fail) throw new Error('no'); } });
    return <Button title="Send" onPress={form.submit} />;
  }
  jest.spyOn(ReactNative.Alert, 'alert').mockImplementation(() => {});
  await render(<Form />);
  await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
  expect(dismiss).not.toHaveBeenCalled();
  fail = false;
  await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
  expect(dismiss).toHaveBeenCalled();
});

test('a form emptied by a button of its own puts the keyboard away too', async () => {
  const dismiss = jest.spyOn(Keyboard, 'dismiss').mockClear();
  function Form() {
    const form = useForm({ initialValues: { note: 'x' }, onSubmit: async () => {} });
    return <Button title="Send" onPress={() => form.reset()} />;
  }
  await render(<Form />);
  await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
  expect(dismiss).toHaveBeenCalledTimes(1);
});

test('the line round a tile in the dark takes nothing from the room for its words', async () => {
  const dark = jest.spyOn(ReactNative, 'useColorScheme').mockReturnValue('dark');
  await render(<StatTile label="Water this week, °C" value="11.5" />);
  const tile = style(screen.getByLabelText('Water this week, °C: 11.5'));
  expect((tile.padding as number) + (tile.borderWidth as number)).toBe(spacing.lg);
  dark.mockRestore();
});

test('a phone is given nothing of the browser keyboard on choices and tick boxes', async () => {
  await render(
    <>
      <SegmentedControl label="Size" value="a" onChange={() => {}} options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} />
      <Checkbox label="Done" checked={false} onChange={() => {}} />
    </>,
  );
  for (const one of [...screen.getAllByRole('radio'), screen.getByRole('checkbox')]) {
    expect(Object.keys(one.props)).not.toEqual(expect.arrayContaining(['tabIndex']));
    expect(one.props['aria-checked']).toBeUndefined();
    expect(one.props.ref).toBeUndefined();
  }
});

test('cards side by side draw their shadows under all of them, and none of their own', async () => {
  await render(
    <Row>
      <Stat label="Swims" value="47" />
      <Stat label="Minutes" value="1044" />
    </Row>,
  );
  const shadows = screen.getAllByTestId('shadow', { includeHiddenElements: true });
  expect(shadows).toHaveLength(2);
  for (const shadow of shadows) expect(style(shadow)).toMatchObject({ zIndex: -1, boxShadow: makeTheme({ color: '#2a55c9' }).shape.shadow });
  for (const tile of screen.getAllByLabelText(/: /)) expect(style(tile)).not.toHaveProperty('boxShadow');
});

test('rows written with a button are one height, and the words before the button stand beside it', async () => {
  const row = (name?: string, button?: boolean) => (
    <ListPlaceContext value={{ first: false, last: false }}>
      <Row spread buttons>
        <Text>Morning</Text>
        {name !== undefined && <Text>{name}</Text>}
        {button && <ActionButton label="Give up" bare quiet small run={async () => {}} />}
      </Row>
    </ListPlaceContext>
  );
  await render(
    <>
      {row('Ann', true)}
      {row('Dee')}
    </>,
  );
  const [mine, theirs] = screen.getAllByTestId('row');
  for (const one of [mine!, theirs!]) expect(style(one)).toMatchObject({ minHeight: MIN_TOUCH, marginVertical: -spacing.xs });
  const cells = mine!.children.map((one) => style(one as never));
  expect(cells[0]).toMatchObject({ flexGrow: 1 });
  expect(cells[1]).not.toHaveProperty('flexGrow');
  expect(cells[2]).toMatchObject({ marginRight: -(spacing.xs + 1) });
  expect(style(theirs!.children[0] as never)).not.toHaveProperty('flexGrow');
});

test('compact symbol buttons keep full touch targets and fit across a narrow list', async () => {
  await render(
    <ListPlaceContext value={{ first: false, last: false }}>
      <Row buttons>
        {['A', 'B', 'C', 'D', 'E', 'F'].map(label =>
          <ActionButton key={label} label={label} small run={async () => {}} />)}
      </Row>
    </ListPlaceContext>,
  );
  const row = style(screen.getByTestId('row'));
  const button = style(screen.getByRole('button', { name: 'A' }));
  expect(button).toMatchObject({ minWidth: MIN_TOUCH, minHeight: MIN_TOUCH });
  expect(button.paddingHorizontal).toBeLessThanOrEqual(spacing.sm);
  // Two 16-point insets on each side and the list border.
  const inside = 320 - 4 * spacing.lg - 2;
  expect(6 * MIN_TOUCH + 5 * Number(row.gap)).toBeLessThanOrEqual(inside - 2 * Number(row.marginHorizontal));
});
