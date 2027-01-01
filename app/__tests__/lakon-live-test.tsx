// What is on a screen is asked for again on a timer, and changes only what has changed. Advance time only between interactions.
import { NavigationContainer } from '@react-navigation/native';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import type { ComponentType } from 'react';
import { AccessibilityInfo, Alert, AppState, type AppStateStatus } from 'react-native';

import { screens } from '../src/lakon/_served';
import { ActionSwitch, FormBlock, useLoadedState, usePickedId } from '../src/lakon/runtime';
import { TypedDate } from '../src/ui/date';
import { typedDay } from '../src/lakon/pure';
import { LakonApp } from '../src/lakon/shell';
import { signOut } from '../src/lakon/session';
import { api } from '../src/shared/api';
import { QueryScreen, showToast, Text, TextField, useMutation, useQuery } from '../src/ui';
import { hold, POLLING } from '../src/ui/query';
import { InNavigator, mockFetch, navigationRef, type Request } from '../test-utils';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => 'token-1'),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

const EVERY = 40;
let requests: Request[];
let appState: ((next: AppStateStatus) => void)[] = [];
const usual = { ...POLLING };

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  requests = mockFetch();
  Object.assign(POLLING, { every: EVERY, spread: 0, longest: EVERY * 4, enabled: () => true });
  appState = [];
  Object.defineProperty(AppState, 'currentState', { configurable: true, writable: true, value: 'active' });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appState.push(listener as (next: AppStateStatus) => void);
    return { remove: () => void (appState = appState.filter((one) => one !== listener)) } as ReturnType<typeof AppState.addEventListener>;
  });
});
afterEach(() => {
  Object.assign(POLLING, usual);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const sleep = (ms: number) => act(async () => jest.advanceTimersByTimeAsync(ms));
/** Until there are `count` requests. */
async function asked(count: number) {
  for (let i = 0; i < 100 && requests.length < count; i++) await sleep(10);
  expect(requests.length).toBeGreaterThanOrEqual(count);
}
const respond = (index: number, body?: unknown, status?: number, headers?: Record<string, string>) =>
  act(async () => requests[index]!.respond(body, status, headers));
const background = (state: AppStateStatus) =>
  act(async () => {
    (AppState as { currentState: AppStateStatus }).currentState = state;
    appState.forEach((listener) => listener(state));
  });

let renders = 0;
const hook = (path = '/a') =>
  renderHook(
    (p: string) => {
      renders++;
      return useQuery<unknown>(p);
    },
    { wrapper: InNavigator, initialProps: path },
  );

describe('asking again', () => {
  test('a changed answer is shown, marked as a poll, with no sign of loading; the same one draws nothing', async () => {
    const { result } = await hook();
    await respond(0, { n: 1 });
    expect(requests[0]!.headers['X-Lakon-Poll']).toBeUndefined();
    await asked(2);
    expect(requests[1]).toMatchObject({ path: '/a', method: 'GET' });
    expect(requests[1]!.headers['X-Lakon-Poll']).toBe('1');
    const first = result.current.data;
    const before = renders;
    await respond(1, { n: 1 });
    expect(result.current.data).toBe(first);
    expect(renders).toBe(before);
    await asked(3);
    await respond(2, { n: 2 });
    expect(result.current).toMatchObject({ data: { n: 2 }, refreshing: false, error: undefined });
  });

  test('a held list keeps its identity through clock ticks and rejects a later silent version change', async () => {
    const { result } = await hook();
    const rows = [{ id: 'a', version: 1 }];
    await respond(0, { clock: 1, rows });
    const original = (result.current.data as { rows: unknown[] }).rows;
    const release = hold([original]);
    try {
      await asked(2);
      await respond(1, { clock: 2, rows });
      expect(result.current.data).toEqual({ clock: 2, rows });
      expect((result.current.data as { rows: unknown[] }).rows).toBe(original);
      await asked(3);
      await respond(2, { clock: 3, rows: [{ id: 'a', version: 2 }] });
      expect(result.current.data).toEqual({ clock: 2, rows });
    } finally {
      release();
    }
    await asked(4);
    await respond(3, { clock: 3, rows: [] });
    expect(result.current.data).toEqual({ clock: 3, rows: [] });
  });

  test('a second form that needs the whole reply still holds the clock', async () => {
    const { result } = await hook();
    await respond(0, { clock: 1, rows: [] });
    const board = result.current.data as { rows: unknown[] };
    const releaseList = hold([board.rows]);
    const releaseBoard = hold([board]);
    try {
      await asked(2);
      await respond(1, { clock: 2, rows: [] });
      expect(result.current.data).toBe(board);
      releaseBoard();
      await asked(3);
      await respond(2, { clock: 2, rows: [{ id: 'new' }] });
      expect(result.current.data).toBe(board);
    } finally {
      releaseBoard();
      releaseList();
    }
  });

  test('a slow answer is waited for, and one older than a load or a value set here is dropped', async () => {
    const { result } = await hook();
    await respond(0, 'one');
    await asked(2);
    await sleep(EVERY * 4);
    expect(requests).toHaveLength(2);
    await act(async () => void result.current.refresh());
    await respond(2, 'newer');
    await respond(1, 'older');
    expect(result.current.data).toBe('newer');
    await asked(4);
    await act(async () => result.current.setData('mine'));
    await respond(3, 'theirs');
    expect(result.current.data).toBe('mine');
  });

  test('a failure changes nothing, says nothing, and the next comes later', async () => {
    const { result } = await hook();
    await respond(0, 'one');
    await asked(2);
    await respond(1, { error: 'Down' }, 500);
    expect(result.current).toMatchObject({ data: 'one', error: undefined, refreshing: false });
    await sleep(EVERY * 1.5);
    expect(requests).toHaveLength(2);
    await asked(3);
    await respond(2, 'two');
    expect(result.current.data).toBe('two');
  });

  test('"Show more" and a search are asked for at the path they have now', async () => {
    const { result, rerender } = await hook('/rows?n=20');
    await respond(0, 'twenty');
    await rerender('/rows?n=40');
    await respond(1, 'forty');
    await asked(3);
    expect(requests[2]!.path).toBe('/rows?n=40');
    await respond(2, 'forty, newer');
    expect(result.current.data).toBe('forty, newer');
  });

  test('not while another screen is on top; on coming back it is loaded at once', async () => {
    await hook();
    await respond(0, 'one');
    await act(async () => navigationRef.navigate('Other'));
    await sleep(EVERY * 3);
    expect(requests).toHaveLength(1);
    await act(async () => navigationRef.goBack());
    expect(requests).toHaveLength(2);
  });

  test('not while the app is in the background; at once on coming back', async () => {
    await hook();
    await respond(0, 'one');
    await background('background');
    await sleep(EVERY * 3);
    expect(requests).toHaveLength(1);
    await background('active');
    expect(requests).toHaveLength(2);
  });

  test('not while something is being changed, and an answer asked for before that is dropped', async () => {
    const { result } = await hook();
    await respond(0, 'one');
    await asked(2);
    await act(async () => void api('/b', { method: 'POST' }));
    await respond(1, 'from before the change');
    expect(result.current.data).toBe('one');
    await sleep(EVERY * 3);
    expect(requests).toHaveLength(3);
    await respond(2);
    await asked(4);
  });

  test('not between the steps of an action, as while it waits for a "yes"', async () => {
    let yes!: () => void;
    const { result } = await renderHook(() => ({ query: useQuery<string>('/a'), action: useMutation(() => new Promise<void>((done) => (yes = done))) }), {
      wrapper: InNavigator,
    });
    await respond(0, 'one');
    await asked(2);
    await act(async () => void result.current.action.run());
    await respond(1, 'changed elsewhere');
    expect(result.current.query.data).toBe('one');
    await sleep(EVERY * 3);
    expect(requests).toHaveLength(2);
    await act(async () => yes());
    await asked(3);
  });

  test('polling defaults off with fake timers so running all timers finishes', async () => {
    POLLING.enabled = usual.enabled;
    await hook();
    await respond(0, 'one');
    await act(async () => void (await jest.runAllTimersAsync()));
    expect(requests).toHaveLength(1);
  });
});

interface Trip {
  place: string;
  version: number;
}

function Edit({ hidden = true }: { hidden?: boolean }) {
  const query = useQuery<Trip>('/trip');
  return (
    <QueryScreen query={query} scroll>
      {(trip) => (
        <>
          <Text>{`Now ${trip.place}`}</Text>
          <FormBlock<{ place: string; why: string; version: string }>
            data={[trip]}
            holds={hidden ? [trip] : undefined}
            button="Save"
            initial={{ place: trip.place, why: '', version: String(trip.version) }}
            rules={() => ({})}
            submit={async (f) => {
              await api('/trip', { method: 'POST', body: f });
            }}
          >
            {(form) => (
              <>
                <TextField label="Where" {...form.field('place')} />
                <TextField label="Why" {...form.field('why')} />
              </>
            )}
          </FormBlock>
        </>
      )}
    </QueryScreen>
  );
}
const edit = async (hidden?: boolean) => {
  await render(
    <NavigationContainer>
      <Edit hidden={hidden} />
    </NavigationContainer>,
  );
  await respond(0, { place: 'Zoo', version: 1 });
};
const box = (label: string) => screen.getByLabelText(label).props.value;
const save = () => fireEvent.press(screen.getByRole('button', { name: 'Save' }));

describe('a form and a poll', () => {
  const said = () => jest.spyOn(AccessibilityInfo, 'announceForAccessibility');

  test('an untouched form takes the new data, hidden values with it, and nothing is announced or alerted', async () => {
    const announced = said();
    const alert = jest.spyOn(Alert, 'alert');
    await edit();
    await asked(2);
    await respond(1, { place: 'Museum', version: 2 });
    expect([box('Where'), screen.getByText('Now Museum') !== null]).toEqual(['Museum', true]);
    expect(screen.queryByLabelText('Loading')).toBeNull();
    expect(announced).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    await save();
    expect(requests[2]!.body).toMatchObject({ place: 'Museum', version: '2' });
    await respond(2);
  });

  test('typed text stays and boxes not typed in follow, where nothing is sent unseen', async () => {
    await edit(false);
    await fireEvent.changeText(screen.getByLabelText('Why'), 'because');
    await asked(2);
    await respond(1, { place: 'Museum', version: 2 });
    expect([box('Where'), box('Why')]).toEqual(['Museum', 'because']);
  });

  test('a hidden version number is not renewed under what is typed: the server is told what was opened', async () => {
    await edit();
    await fireEvent.changeText(screen.getByLabelText('Why'), 'because');
    await asked(2);
    await respond(1, { place: 'Museum', version: 2 });
    expect(box('Why')).toBe('because');
    await save();
    expect(requests[2]).toMatchObject({ method: 'POST', body: { why: 'because', version: '1' } });
    // A refusal may be about something else, so the next is still what was opened.
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await respond(2, { error: 'The date is too soon.' }, 409);
    await asked(4);
    await respond(3, { place: 'Museum', version: 2 });
    expect(screen.getByText('Now Zoo')).toBeOnTheScreen();
    await save();
    expect(requests[4]!.body).toMatchObject({ why: 'because', version: '1' });
    await respond(4, { error: 'The date is too soon.' }, 409);
    // With nothing typed any more, there is nothing to keep.
    await fireEvent.changeText(screen.getByLabelText('Why'), '');
    await asked(6);
    await respond(5, { place: 'Museum', version: 2 });
    await save();
    expect(requests[6]!.body).toMatchObject({ why: '', version: '2' });
    await respond(6);
  });
});

describe('a form the server has refused because what it was opened from has changed', () => {
  const CHANGED = 'This trip has changed. Please reload.';
  /** Typed into, refused, and offered the latest. */
  async function refusedSave() {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await edit();
    await fireEvent.changeText(screen.getByLabelText('Why'), 'because');
    await save();
    await respond(1, { error: CHANGED }, 409);
    return alert;
  }

  test('it offers the latest, which keeps what was typed and renews what is sent unseen', async () => {
    Object.assign(POLLING, { every: 60_000 });
    const alert = await refusedSave();
    expect(alert.mock.calls[0]![0]).toBe(CHANGED);
    expect(requests).toHaveLength(2);
    const buttons = alert.mock.calls[0]![2]!;
    expect(buttons.map((button) => button.text)).toEqual(['Close', 'Load latest']);
    await act(async () => buttons[1]!.onPress!());
    await respond(2, { place: 'Museum', version: 2 });
    expect([screen.getByText('Now Museum') !== null, box('Where'), box('Why')]).toEqual([true, 'Museum', 'because']);
    await save();
    expect(requests[3]!.body).toMatchObject({ place: 'Museum', why: 'because', version: '2' });
    await respond(3);
  });

  test('closing the offer changes nothing', async () => {
    Object.assign(POLLING, { every: 60_000 });
    const alert = await refusedSave();
    await act(async () => alert.mock.calls[0]![2]![0]!.onPress!());
    expect(requests).toHaveLength(2);
    await save();
    expect(requests[2]!.body).toMatchObject({ why: 'because', version: '1' });
    await respond(2);
  });

  test('pulled to refresh, a phone does the same', async () => {
    Object.assign(POLLING, { every: 60_000 });
    await refusedSave();
    const pull = screen.root!.queryAll((node) => !!node.props.refreshControl)[0]!;
    await act(async () => void pull.props.refreshControl.props.onRefresh());
    await respond(2, { place: 'Museum', version: 2 });
    expect([box('Where'), box('Why')]).toEqual(['Museum', 'because']);
    await save();
    expect(requests[3]!.body).toMatchObject({ why: 'because', version: '2' });
    await respond(3);
  });
});

test('a shown pick stays when the list comes back in another order, until it has gone', async () => {
  const { result, rerender } = await renderHook((ids: string[]) => usePickedId(undefined, () => ids.map((id) => ({ id }))), { initialProps: ['b', 'c'] });
  expect(result.current).toBe('b');
  await rerender(['a', 'b', 'c']);
  expect(result.current).toBe('b');
  await rerender(['a', 'c']);
  expect(result.current).toBe('a');
});

test('a month left as it was keeps its stored day; one typed over is the month`s last', () => {
  expect(typedDay('03/2027', 'MM/YYYY', '2027-03-14')).toBe('2027-03-14');
  expect(typedDay('3/2027', 'MM/YYYY', '2027-03-14')).toBe('2027-03-31');
  expect(typedDay('04/2027', 'MM/YYYY', '2027-03-14')).toBe('2027-04-30');
  expect(typedDay('', 'MM/YYYY', '2027-03-14')).toBeNull();
});

test('on a generated screen, ticks and what is searched stay when the list comes back changed', async () => {
  const Post = screens.find((entry) => entry.name === 'Post')!.component as unknown as ComponentType<object>;
  const announced = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
  await render(
    <InNavigator>
      <Post />
    </InNavigator>,
  );
  const parcel = (id: string, name: string) => ({ id, name, done: false });
  await respond(0, [parcel('1', 'Ann'), parcel('2', 'Bob')]);
  await fireEvent.press(screen.getByRole('checkbox', { name: 'Select Bob' }));
  await fireEvent.changeText(screen.getByLabelText('Search'), 'n');
  await respond(1, [parcel('1', 'Ann'), parcel('2', 'Bob')]);
  await asked(3);
  expect(requests[2]!.path).toBe('/parcels?search=n');
  await respond(2, [parcel('3', 'Cyn'), parcel('2', 'Bob'), parcel('1', 'Ann')]);
  expect(screen.getByText('Cyn')).toBeOnTheScreen();
  expect(screen.getByRole('checkbox', { name: 'Select Bob' })).toBeChecked();
  expect(screen.getByRole('button', { name: 'Collect (1)' })).toBeOnTheScreen();
  expect(box('Search')).toBe('n');
  expect(screen.queryByLabelText('Loading')).toBeNull();
  expect(announced).not.toHaveBeenCalled();
});

test('a box for a month that nobody types in gives nothing back, so its stored day stands', async () => {
  const changed = jest.fn();
  await render(<TypedDate label="Expires" format="MM/YYYY" value={new Date(2027, 2, 14, 12)} onChange={changed} />);
  expect(box('Expires')).toBe('03/2027');
  await fireEvent(screen.getByLabelText('Expires'), 'blur');
  expect(changed).not.toHaveBeenCalled();
});

describe('signed in', () => {
  const Home = () => {
    const query = useQuery<string>('/things');
    return <QueryScreen query={query}>{(text) => <Text>{text}</Text>}</QueryScreen>;
  };
  const me = { id: '1', role: 'a', email: 'a@b.c' };
  async function open() {
    await render(<LakonApp name="App" screens={[{ name: 'Home', title: 'Home', component: Home }]} home="Home" roles={['a']} />);
    await asked(1);
    await respond(0, me);
    await asked(2);
    await respond(1, 'things');
    await asked(3);
  }

  test('a poll keeps no session alive, and one refused says why the sign-in screen is back', async () => {
    const SecureStore = jest.requireMock('expo-secure-store') as { setItemAsync: jest.Mock };
    await open();
    expect(requests[2]!.headers).toMatchObject({ 'X-Lakon-Poll': '1', Authorization: 'Bearer token-1' });
    await respond(2, 'things', 200, { 'x-lakon-token': 'token-2' });
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    await asked(4);
    await respond(3, { error: 'Sign in first' }, 401);
    expect(screen.getByText('You have been signed out. Sign in again to carry on.')).toBeOnTheScreen();
    await sleep(EVERY * 3);
    expect(requests).toHaveLength(4);
  });

  test.each(['sign out', 'session expiry'])('a private toast disappears immediately on %s', async (reason) => {
    await open();
    await act(async () => showToast('Private invitation code'));
    expect(screen.getByText('Private invitation code')).toBeOnTheScreen();
    if (reason === 'sign out') {
      await act(async () => void signOut());
      await asked(4);
      await respond(3);
    } else {
      await respond(2, { error: 'Sign in first' }, 401);
    }
    expect(screen.getByText('Send code')).toBeOnTheScreen();
    expect(screen.queryByText('Private invitation code')).toBeNull();
  });

  test('after signing out nothing is asked, and an answer still on its way does not land', async () => {
    await open();
    await act(async () => void signOut());
    await asked(4);
    expect(requests[3]!.path).toBe('/_signout');
    await respond(3);
    await respond(2, { error: 'Sign in first' }, 401);
    expect(screen.queryByText(/You have been signed out/)).toBeNull();
    expect(screen.getByText('Send code')).toBeOnTheScreen();
    await sleep(EVERY * 3);
    expect(requests).toHaveLength(4);
  });
});

test('normal refresh delays leave time for the reply within five seconds', () => {
  expect(usual.every + usual.spread).toBeLessThanOrEqual(4000);
  expect(usual.spread).toBeGreaterThan(0);
});

test('loaded state captures even an absent value once and keeps edits across refreshes', async () => {
  const { result, rerender } = await renderHook((data: { value?: number } | undefined) =>
    useLoadedState<number | undefined>(data !== undefined, () => data!.value),
  );
  await rerender({});
  await rerender({ value: 4 });
  expect(result.current[0]).toBeUndefined();
  await act(async () => result.current[1](7));
  await rerender(undefined);
  await rerender({ value: 9 });
  expect(result.current[0]).toBe(7);
});

test('a switch waits for the write and does not send a second change while busy', async () => {
  let finish!: () => void;
  const save = jest.fn((_value: boolean) => new Promise<void>(resolve => { finish = resolve; }));
  await render(<ActionSwitch label="Publish" value={false} run={save} />);
  const press = () => fireEvent(screen.getByLabelText('Publish'), 'valueChange', true);
  await press();
  expect(save).toHaveBeenCalledWith(true);
  await press();
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  await press();
  expect(save).toHaveBeenCalledTimes(2);
  await act(async () => finish());
});

test('a final load refusal still shows the supplied exit without exposing the page', async () => {
  const Home = () => (
    <QueryScreen query={useQuery<string>('/private')} errorAction={<Text>Leave</Text>}>
      {() => <Text>Private details</Text>}
    </QueryScreen>
  );
  await render(<InNavigator><Home /></InNavigator>);
  await asked(1);
  expect(screen.queryByText('Leave')).toBeNull();
  await respond(0, { error: 'Managers only.' }, 403);
  expect(screen.getByText('Managers only.')).toBeOnTheScreen();
  expect(screen.queryByText('Private details')).toBeNull();
  expect(screen.getByText('Leave')).toBeOnTheScreen();
});

test.each(['poll', 'refresh'])('a 403 on %s discards displayed and cached answers', async mode => {
  const { result, rerender } = await hook();
  await respond(0, 'Private details');
  if (mode === 'refresh') await act(async () => void result.current.refresh());
  await asked(2);
  await respond(1, { error: 'Access ended.' }, 403);
  expect(result.current.data).toBeUndefined();
  expect(result.current.latest()).toEqual({ error: 'Access ended.' });
  expect(result.current.final).toBe(true);
  await rerender('/b');
  await rerender('/a');
  expect(result.current.data).toBeUndefined();
  expect(result.current.latest().data).toBeUndefined();
});

test('a superseded refusal cannot clear a newer answer', async () => {
  const { result } = await hook();
  await respond(0, 'Initial');
  await asked(2);
  await act(async () => void result.current.refresh());
  await respond(2, 'New answer');
  await respond(1, { error: 'Old refusal' }, 403);
  expect(result.current.data).toBe('New answer');
  expect(result.current.latest().data).toBe('New answer');
});
