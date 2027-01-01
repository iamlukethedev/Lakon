import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert, Platform, StyleSheet } from 'react-native';
import {
  BarChart,
  Button,
  DateField,
  formatDate,
  formatMoney,
  formatPercent,
  formatWeekday,
  rules,
  SwitchField,
  timeAgo,
  toISODate,
} from '../src/ui';

test('dates are local calendar days and money is GBP', () => {
  const justAfterMidnight = new Date(2026, 0, 5, 0, 30);
  expect(justAfterMidnight.toISOString()).toContain('2026-01-04');
  expect(toISODate(justAfterMidnight)).toBe('2026-01-05');
  expect(formatDate('2026-01-05')).toBe('5 Jan 2026');
  expect(formatWeekday('2026-01-05')).toBe('Mon');
  expect(formatMoney(1234.5)).toBe('£1,234.50');
  expect(formatPercent(0.923)).toBe('92%');
  expect(timeAgo(new Date(Date.now() - 2 * 3600_000).toISOString())).toBe('2 hours ago');
});

test('notInPast accepts today and rejects yesterday', () => {
  const check = rules.notInPast('Past');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  expect(check(today)).toBeUndefined();
  expect(check(new Date(today.getTime() - 1))).toBe('Past');
});

test('Button with confirm asks before calling onPress', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const onPress = jest.fn();
  await render(
    <Button title="Delete" variant="danger" onPress={onPress} confirm={{ title: 'Sure?', confirmLabel: 'Yes' }} />,
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
  expect(onPress).not.toHaveBeenCalled();
  const buttons = alert.mock.calls[0][2]!;
  expect(buttons.map((button) => button.text)).toEqual(['Cancel', 'Yes']);
  buttons[1].onPress!();
  expect(onPress).toHaveBeenCalled();
  alert.mockRestore();
});

test('a loading Button is disabled and busy', async () => {
  const onPress = jest.fn();
  await render(<Button title="Save" loading onPress={onPress} />);
  const button = screen.getByRole('button', { name: 'Save' });
  expect(button).toBeDisabled();
  expect(button).toBeBusy();
  await fireEvent.press(button);
  expect(onPress).not.toHaveBeenCalled();
});

test('SwitchField works with a plain value and onChange', async () => {
  const onChange = jest.fn();
  await render(<SwitchField label="Available only" value={false} onChange={onChange} />);
  await fireEvent(screen.getByRole('switch', { name: 'Available only' }), 'valueChange', true);
  expect(onChange).toHaveBeenCalledWith(true);
});

describe('DateField', () => {
  const os = Platform.OS;
  afterEach(() => {
    Platform.OS = os;
  });

  test('opens the Android dialog and reports the picked day', async () => {
    Platform.OS = 'android';
    const open = jest.spyOn(DateTimePickerAndroid, 'open').mockImplementation(() => {});
    const onChange = jest.fn();
    await render(<DateField label="Date" value={undefined} onChange={onChange} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Date, Select date' }));
    const picked = new Date(2027, 0, 2);
    await act(() => open.mock.calls[0][0].onValueChange!({ nativeEvent: { timestamp: 0, utcOffset: 0 } }, picked));
    expect(onChange).toHaveBeenCalledWith(picked);
    open.mockRestore();
  });

  test('shows the inline picker on iOS and Done accepts the highlighted day', async () => {
    const onChange = jest.fn();
    await render(<DateField label="Date" value={undefined} onChange={onChange} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Date, Select date' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
    expect(toISODate(onChange.mock.calls[0][0])).toBe(toISODate(new Date()));
  });
});

test('a lone bar is no wider than 48 points, and stands in the middle of its slot', async () => {
  await render(<BarChart data={[{ label: 'Mon', value: 3 }]} />);
  const column = screen.getByLabelText('Mon: 3');
  const found = column.queryAll((node) => StyleSheet.flatten(node.props.style as never)?.['maxWidth' as never] === 48);
  expect(found).toHaveLength(1);
  expect(StyleSheet.flatten(found[0]!.props.style as never)).toMatchObject({ width: '100%', alignSelf: 'center' });
});
