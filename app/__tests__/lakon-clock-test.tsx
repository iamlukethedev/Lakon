// A screen that reads `now` or `today` stays true while it is open. `_clock` is generated from `lakon/test/fixtures/clock`.
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import type { ComponentType } from 'react';
import { Alert, AppState, type AppStateStatus } from 'react-native';

import { screens } from '../src/lakon/_clock';
import { useClock } from '../src/lakon/runtime';
import { InNavigator, mockFetch, type Request } from '../test-utils';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => 'token-1'),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

const the = (name: string) => screens.find((entry) => entry.name === name)!.component as unknown as ComponentType<object>;
let requests: Request[];
let appState: ((next: AppStateStatus) => void)[] = [];

/** Half a minute before the end of 30 January 2027, where the test runs. */
const EVENING = new Date(2027, 0, 30, 23, 59, 30);

beforeEach(() => {
  jest.useFakeTimers({ now: EVENING });
  requests = mockFetch();
  appState = [];
  Object.defineProperty(AppState, 'currentState', { configurable: true, writable: true, value: 'active' });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appState.push(listener as (next: AppStateStatus) => void);
    return { remove: () => void (appState = appState.filter((one) => one !== listener)) } as ReturnType<typeof AppState.addEventListener>;
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const pass = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
const background = (state: AppStateStatus) =>
  act(async () => {
    (AppState as { currentState: AppStateStatus }).currentState = state;
    appState.forEach((listener) => listener(state));
  });

/** A task due today, logged nine and a half minutes ago. */
const task = () => ({ id: 't1', name: 'Bins', due: '2027-01-30', at: new Date(EVENING.getTime() - 9.5 * 60_000).toISOString() });

async function open(name = 'Board') {
  const Subject = the(name);
  await render(
    <InNavigator>
      <Subject />
    </InNavigator>,
  );
  await pass(0);
  await act(async () => requests[0]!.respond([task()]));
  await pass(0);
}

test('one timer for each screen, which goes when the screen does', async () => {
  jest.setSystemTime(new Date(2027, 0, 30, 12, 0, 0));
  const set = jest.spyOn(globalThis, 'setTimeout');
  const cleared = jest.spyOn(globalThis, 'clearTimeout');
  const ours = () => set.mock.calls.flatMap(([, after], at) => (after === 60_000 ? [set.mock.results[at]!.value as unknown] : []));
  const { unmount } = await renderHook(() => useClock());
  expect(ours()).toHaveLength(1);
  await pass(5 * 60_000);
  // Each minute sets the next one, and nothing else does.
  expect(ours()).toHaveLength(6);
  await unmount();
  expect(cleared).toHaveBeenCalledWith(ours().at(-1));
  await pass(5 * 60_000);
  expect(ours()).toHaveLength(6);
  expect(appState).toHaveLength(0);
});

test('with days only, it draws again when the day has turned and not before', async () => {
  jest.setSystemTime(new Date(2027, 0, 30, 23, 57, 30));
  let drawn = 0;
  await renderHook(() => {
    useClock('days');
    drawn++;
  });
  await pass(2 * 60_000);
  expect(drawn).toBe(1);
  await pass(60_000);
  expect(drawn).toBe(2);
});

test('at midnight what is shown follows, and nothing typed, ticked or chosen is changed or loaded again', async () => {
  await open();
  expect(screen.getByText('Today is 2027-01-30')).toBeOnTheScreen();
  expect(screen.queryByText('Overdue')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('Name'), 'Milk');
  await fireEvent.press(screen.getByRole('checkbox', { name: 'Bins' }));
  const scroll = screen.getByTestId('screen-scroll');
  const box = screen.getByLabelText('Name');

  await pass(30_000);

  expect(screen.getByText('Today is 2027-01-31')).toBeOnTheScreen();
  expect(screen.getByText('Overdue')).toBeOnTheScreen();
  // The same scroll view and box, so where the page was and the keyboard stay.
  expect(screen.getByTestId('screen-scroll')).toBe(scroll);
  expect(screen.getByLabelText('Name')).toBe(box);
  expect(box.props.value).toBe('Milk');
  expect(screen.getByRole('checkbox', { name: 'Bins', checked: true })).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: /^Shown, .*30 Jan 2027/ })).toBeOnTheScreen();
  // The default was tomorrow when the form opened, and still is that day.
  expect(screen.getByRole('button', { name: /^Due, .*31 Jan 2027/ })).toBeOnTheScreen();
  expect(requests).toHaveLength(1);
});

test('a form emptied on a screen that loads nothing starts from the clock as it is then', async () => {
  const Blank = the('Blank');
  await render(
    <InNavigator>
      <Blank />
    </InNavigator>,
  );
  await pass(0);
  await pass(60_000);
  expect(screen.getByRole('button', { name: /^Due, .*30 Jan 2027/ })).toBeOnTheScreen();
  await fireEvent.changeText(screen.getByLabelText('Name'), 'Milk');
  await fireEvent.press(screen.getByRole('button', { name: 'Add' }));
  await act(async () => requests[0]!.respond({}));
  await pass(0);
  expect(requests[0]!.body).toEqual({ name: 'Milk', due: '2027-01-30' });
  expect(screen.getByRole('button', { name: /^Due, .*31 Jan 2027/ })).toBeOnTheScreen();
});

test('a form emptied after sending starts from the clock as it is then', async () => {
  await open();
  await pass(30_000);
  await fireEvent.changeText(screen.getByLabelText('Name'), 'Milk');
  await fireEvent.press(screen.getByRole('button', { name: 'Add' }));
  await act(async () => requests[1]!.respond({}));
  await act(async () => requests[2]!.respond([task()]));
  await pass(0);
  expect(requests[1]!.body).toEqual({ name: 'Milk', due: '2027-01-31' });
  expect(screen.getByRole('button', { name: /^Due, .*1 Feb 2027/ })).toBeOnTheScreen();
});

test('a button goes at the minute its time is up, and a question it asked stays to be answered', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await open();
  await fireEvent.press(screen.getByRole('button', { name: 'Remove' }));
  await pass(60_000 + 30_000);
  expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  expect(alert).toHaveBeenCalledTimes(1);
  await act(async () => alert.mock.calls[0]![2]![1]!.onPress!());
  expect(requests[1]).toMatchObject({ method: 'DELETE', path: '/tasks/t1' });
});

test('nothing is drawn while the app is away, and it catches up at once on return', async () => {
  await open();
  await background('background');
  const timers = jest.getTimerCount();
  await pass(60 * 60_000);
  expect(jest.getTimerCount()).toBeLessThanOrEqual(timers);
  expect(screen.getByRole('button', { name: 'Remove' })).toBeOnTheScreen();
  expect(screen.getByText('Today is 2027-01-30')).toBeOnTheScreen();
  await background('active');
  expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  expect(screen.getByText('Today is 2027-01-31')).toBeOnTheScreen();
});

test('a path that reads `today` is not asked again while the screen is in front', async () => {
  await open('Daily');
  expect(requests[0]!.path).toBe('/tasks/on?day=2027-01-30');
  await pass(5 * 60_000);
  expect(screen.getByText('On 2027-01-31')).toBeOnTheScreen();
  expect(requests).toHaveLength(1);
});

test('back to the app on another day, the path is asked for that day, with what was there and typed staying', async () => {
  await open('Daily');
  await fireEvent.changeText(screen.getByLabelText('Name'), 'Milk');
  await background('background');
  await pass(60_000);
  await background('active');
  await pass(0);
  const newest = requests.at(-1)!;
  expect(newest.path).toBe('/tasks/on?day=2027-01-31');
  expect(screen.getByText('Bins')).toBeOnTheScreen();
  expect(screen.getByLabelText('Name').props.value).toBe('Milk');
  await act(async () => newest.respond([{ ...task(), id: 't2', name: 'Post' }]));
  await pass(0);
  expect(screen.getByText('Post')).toBeOnTheScreen();
  expect(screen.getByLabelText('Name').props.value).toBe('Milk');
});
