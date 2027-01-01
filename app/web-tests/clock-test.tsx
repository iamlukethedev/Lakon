// In a browser the clock of a screen waits while the tab is hidden.
import { act, render } from '@testing-library/react-native';

import { useClock } from '../src/lakon/runtime';

test('a hidden tab draws nothing, and catches up at once when it is seen again', async () => {
  jest.useFakeTimers({ now: new Date(2027, 0, 30, 12, 0, 30) });
  let drawn = 0;
  function Clock() {
    useClock();
    drawn++;
    return null;
  }
  const seen = (state: DocumentVisibilityState) =>
    act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    });
  await render(<Clock />);
  await act(() => jest.advanceTimersByTimeAsync(30_000));
  expect(drawn).toBe(2);
  await seen('hidden');
  await act(() => jest.advanceTimersByTimeAsync(10 * 60_000));
  expect(drawn).toBe(2);
  await seen('visible');
  expect(drawn).toBe(3);
  jest.useRealTimers();
});
