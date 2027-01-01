// In a browser, a tab that is out of sight asks nothing; coming back, it asks at once.
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

import { Text } from '../src/ui';
import { POLLING, useQuery } from '../src/ui/query';

declare const globalThis: { IS_REACT_ACT_ENVIRONMENT?: boolean; fetch: typeof fetch };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// jsdom lays nothing out.
window.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const Stack = createNativeStackNavigator();
const Things = () => <Text>{useQuery<string>('/things').data ?? ''}</Text>;
const sleep = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));

test('a hidden tab is not asked for; a tab that is seen again asks at once', async () => {
  Object.assign(POLLING, { every: 40, spread: 0 });
  let hidden = false;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  let asked = 0;
  globalThis.fetch = (async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(`answer ${++asked}`) })) as unknown as typeof fetch;
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () =>
    root.render(
      <NavigationContainer>
        <Stack.Navigator>
          <Stack.Screen name="Things" component={Things} />
        </Stack.Navigator>
      </NavigationContainer>,
    ),
  );
  await sleep(100);
  expect(asked).toBeGreaterThan(1);
  hidden = true;
  await sleep(20);
  const before = asked;
  await sleep(150);
  expect(asked).toBe(before);
  Object.assign(POLLING, { every: 60_000 });
  await sleep(100);
  hidden = false;
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  await sleep(10);
  expect(asked).toBe(before + 1);
  expect(box.textContent).toContain(`answer ${asked}`);
  await act(async () => root.unmount());
});
