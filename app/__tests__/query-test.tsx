import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { InNavigator, mockFetch, navigationRef, type Request } from '../test-utils';
import { api } from '../src/shared/api';
import { combineQueries, List, ListRow, QueryScreen, useQuery, useWebSocket } from '../src/ui';

let requests: Request[];
beforeEach(() => {
  requests = mockFetch();
});

const hook = (path = '/a') =>
  renderHook((p: string) => useQuery<string>(p), { wrapper: InNavigator, initialProps: path });

const respond = (index: number, body?: unknown, status?: number) =>
  act(async () => requests[index].respond(body, status));

describe('useQuery', () => {
  test('loads on focus and reloads on refocus with the old data visible', async () => {
    const { result } = await hook();
    expect(result.current.data).toBeUndefined();
    await respond(0, 'one');
    expect(result.current.data).toBe('one');

    await act(async () => navigationRef.navigate('Other'));
    expect(requests).toHaveLength(1);
    await act(async () => navigationRef.goBack());
    expect(requests).toHaveLength(2);
    expect(result.current.data).toBe('one');
    expect(result.current.refreshing).toBe(false);
    await respond(1, 'two');
    expect(result.current.data).toBe('two');
  });

  test('a change made while another screen is on top is fetched before this one is shown again', async () => {
    const { result } = await hook();
    await respond(0, 'one');
    await act(async () => navigationRef.navigate('Other'));
    await act(async () => void api('/b', { method: 'POST' }));
    // Once the change is made, not before: the old answer could come back otherwise.
    expect(requests).toHaveLength(2);
    await respond(1, 'done');
    expect(requests).toHaveLength(3);
    await respond(2, 'two');
    expect(result.current.data).toBe('two');
  });

  test('a refusal offers no retry; a failure of the server does', async () => {
    const { result } = await hook();
    await respond(0, undefined, 404);
    expect(result.current.final).toBe(true);
    await act(async () => result.current.retry());
    await respond(1, undefined, 503);
    expect(result.current.final).toBe(false);
  });

  test('clears and reloads on a path change, ignoring the stale response', async () => {
    const { result, rerender } = await hook('/a');
    await respond(0, 'a');
    await rerender('/b');
    expect(result.current.data).toBeUndefined();

    await rerender('/c');
    await respond(2, 'c');
    await respond(1, 'late b');
    expect(result.current.data).toBe('c');
  });

  test('a failed refresh keeps the data and reports the error; refresh never rejects', async () => {
    const { result } = await hook();
    await respond(0, 'one');
    let done: Promise<void>;
    await act(async () => {
      done = result.current.refresh();
    });
    expect(result.current.refreshing).toBe(true);
    await respond(1, undefined, 500);
    await expect(done!).resolves.toBeUndefined();
    expect(result.current).toMatchObject({ data: 'one', error: 'Request failed (500)', refreshing: false });
  });

  test('a superseded refresh settles only with the request that replaced it', async () => {
    const { result } = await hook();
    await respond(0, 'one');
    const settled = jest.fn();
    await act(async () => {
      void result.current.refresh().then(settled);
    });
    await act(async () => {
      void result.current.refresh();
    });
    await respond(1, 'old');
    expect(settled).not.toHaveBeenCalled();
    expect(result.current.data).toBe('one');
    await respond(2, 'new');
    expect(settled).toHaveBeenCalled();
    expect(result.current.data).toBe('new');
  });

  test('setData wins over a request already in flight', async () => {
    const { result } = await hook();
    await respond(0, 'one');
    await act(async () => {
      void result.current.refresh();
    });
    await act(async () => result.current.setData('local'));
    await respond(1, 'server');
    expect(result.current).toMatchObject({ data: 'local', refreshing: false });
  });

  test('a refresh still pending when the screen goes settles', async () => {
    const { result, unmount } = await hook();
    await respond(0, 'one');
    let done: Promise<void>;
    await act(async () => {
      done = result.current.refresh();
    });
    await unmount();
    await respond(1, 'late');
    await expect(done!).resolves.toBeUndefined();
  });

  test('combineQueries is ready only when both are', async () => {
    const { result } = await renderHook(() => combineQueries(useQuery<number>('/a'), useQuery<number>('/b')), {
      wrapper: InNavigator,
    });
    await respond(0, 1);
    expect(result.current.data).toBeUndefined();
    await respond(1, 2);
    expect(result.current.data).toEqual([1, 2]);
  });
});

function Rows({ scroll }: { scroll?: boolean }) {
  const query = useQuery<string[]>('/rows');
  return (
    <QueryScreen query={query} scroll={scroll}>
      {(rows) => (
        <List
          data={rows}
          keyExtractor={(row) => row}
          emptyMessage="None"
          renderItem={(row) => <ListRow title={row} />}
        />
      )}
    </QueryScreen>
  );
}

const Nothing = () => null;
const Page = () => <Rows />;
const refreshControlOf = (testID: string) => screen.getByTestId(testID).props.refreshControl;

describe('QueryScreen', () => {
  test('shows loading, then an error with retry', async () => {
    await render(<Rows />, { wrapper: InNavigator });
    expect(screen.getByLabelText('Loading')).toBeOnTheScreen();
    await respond(0, undefined, 500);
    expect(screen.getByText('Request failed (500)')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByLabelText('Loading')).toBeOnTheScreen();
    await respond(1, ['x']);
    expect(screen.getByText('x')).toBeOnTheScreen();
  });

  test.each([
    [404, 'Back', 'Retry'],
    [503, 'Retry', 'Back'],
  ])('after a %s under another screen offers %s and not %s', async (status, shown, hidden) => {
    const Stack = createNativeStackNavigator();
    await render(
      <NavigationContainer initialState={{ routes: [{ name: 'Home' }, { name: 'Page' }] }}>
        <Stack.Navigator>
          <Stack.Screen name="Home" component={Nothing} />
          <Stack.Screen name="Page" component={Page} />
        </Stack.Navigator>
      </NavigationContainer>,
    );
    await respond(0, undefined, status);
    expect(screen.getByRole('button', { name: shown })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: hidden })).not.toBeOnTheScreen();
  });

  test.each([
    ['list', false],
    ['screen-scroll', true],
  ])('wires pull to refresh into the %s and tells the user when it fails', async (testID, scroll) => {
    await render(<Rows scroll={scroll} />, { wrapper: InNavigator });
    await respond(0, ['x']);
    // Never a virtualised list inside a scroll view.
    expect(screen.queryByTestId(scroll ? 'list' : 'screen-scroll')).not.toBeOnTheScreen();

    await act(async () => refreshControlOf(testID).props.onRefresh());
    expect(refreshControlOf(testID).props.refreshing).toBe(true);
    await respond(1, undefined, 500);
    expect(screen.getByText('x')).toBeOnTheScreen();
    expect(screen.getByText('Couldn’t refresh. Request failed (500)')).toBeOnTheScreen();
    await waitFor(() => expect(refreshControlOf(testID).props.refreshing).toBe(false));
  });
});

test('useWebSocket returns the latest message, reconnects and closes on unmount', async () => {
  jest.useFakeTimers();
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: () => void;
    close = jest.fn(() => this.onclose?.());
    constructor(readonly url: string) {
      sockets.push(this);
    }
  }
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;

  const { result, unmount } = await renderHook(() => useWebSocket<{ n: number }>('/live'));
  expect(sockets[0].url).toBe('ws://localhost:4010/_api/live');
  await act(() => sockets[0].onmessage!({ data: '{"n":1}' }));
  await act(() => sockets[0].onmessage!({ data: 'not json' }));
  expect(result.current).toEqual({ n: 1 });

  await act(() => {
    sockets[0].onclose!();
    jest.advanceTimersByTime(1000);
  });
  expect(sockets).toHaveLength(2);

  await unmount();
  expect(sockets[1].close).toHaveBeenCalled();
  jest.advanceTimersByTime(60_000);
  expect(sockets).toHaveLength(2);
  jest.useRealTimers();
});

test('a known offline state stops a write before sending it', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
    const write = api('/save', { method: 'POST', offline: 'No connection. Nothing was saved.' });
    if (requests.length) requests[0]!.respond({});
    await expect(write).rejects.toMatchObject({ status: 0, message: 'No connection. Nothing was saved.' });
    expect(requests).toHaveLength(0);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'navigator', previous);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});
