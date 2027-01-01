// In a browser, a form refused because what it was opened from has changed offers the latest, without a reload.
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

import { FormBlock } from '../src/lakon/runtime';
import { api } from '../src/shared/api';
import { QueryScreen, Text, TextField, useQuery } from '../src/ui';
import { POLLING } from '../src/ui/query';

declare const globalThis: { IS_REACT_ACT_ENVIRONMENT?: boolean; fetch: typeof fetch };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// jsdom lays nothing out.
window.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

interface Trip {
  place: string;
  version: number;
}

function Edit() {
  const query = useQuery<Trip>('/trip');
  return (
    <QueryScreen query={query} scroll>
      {(trip) => (
        <>
          <Text>{`Now ${trip.place}`}</Text>
          <FormBlock<{ why: string; version: string }>
            data={[trip]}
            holds={[trip]}
            button="Save"
            initial={{ why: '', version: String(trip.version) }}
            rules={() => ({})}
            submit={async (f) => {
              await api('/trip', { method: 'POST', body: f });
            }}
          >
            {(form) => <TextField label="Why" {...form.field('why')} />}
          </FormBlock>
        </>
      )}
    </QueryScreen>
  );
}

const Stack = createNativeStackNavigator();
const sleep = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));

test('"Load latest" in the dialog brings the new data, keeps what was typed and renews what is sent unseen', async () => {
  Object.assign(POLLING, { every: 60_000 });
  let trip: Trip = { place: 'Zoo', version: 1 };
  const sent: unknown[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit = {}) => {
    const post = init.method === 'POST';
    if (post) sent.push(JSON.parse(init.body as string));
    const body = post ? { error: 'This trip has changed. Please reload.' } : trip;
    return { ok: !post, status: post ? 409 : 200, headers: { get: () => null }, text: async () => JSON.stringify(body) };
  }) as unknown as typeof fetch;
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () =>
    root.render(
      <NavigationContainer>
        <Stack.Navigator>
          <Stack.Screen name="Edit" component={Edit} />
        </Stack.Navigator>
      </NavigationContainer>,
    ),
  );
  await sleep(20);
  const why = () => document.querySelector<HTMLInputElement>('[aria-label="Why"]')!;
  const press = async (label: string) => {
    const button = [...document.querySelectorAll<HTMLElement>('button, [role="button"]')].find((one) => one.textContent === label)!;
    await act(async () => button.click());
    await sleep(20);
  };
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(why(), 'because');
    why().dispatchEvent(new Event('input', { bubbles: true }));
  });
  trip = { place: 'Museum', version: 2 };
  await press('Save');
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain('This trip has changed');
  await press('Load latest');
  expect(box.textContent).toContain('Now Museum');
  expect(why().value).toBe('because');
  await press('Save');
  expect(sent).toEqual([{ why: 'because', version: '1' }, { why: 'because', version: '2' }]);
  await press('Close');
  await act(async () => root.unmount());
});

function LiveTrip() {
  const query = useQuery<Trip>('/live');
  return <QueryScreen query={query} scroll>{trip => <>
    <Text>{`Now ${trip.place}`}</Text>
    <FormBlock<{ why: string }>
      data={[trip]} holds={[trip]} snapshotSubmit
      button="Save" initial={{ why: '' }} rules={() => ({})}
      submit={async (f, reset) => {
        await api('/live', { method: 'POST', body: { why: f.why, version: trip.version } });
        reset();
      }}
    >{form => <TextField label="Why" {...form.field('why')} />}</FormBlock>
  </>}</QueryScreen>;
}

test('a poll updates the clock beside a draft while the original version stays attached until Load latest', async () => {
  const saved = { ...POLLING };
  Object.assign(POLLING, { every: 25, spread: 0, enabled: () => true });
  let trip = { place: '09:00', version: 1 };
  const sent: unknown[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit = {}) => {
    const post = init.method === 'POST';
    if (post) sent.push(JSON.parse(init.body as string));
    const failed = post && sent.length === 1;
    return { ok: !failed, status: failed ? 409 : 200, headers: { get: () => null },
      text: async () => JSON.stringify(failed ? { error: 'Outdated' } : trip) };
  }) as unknown as typeof fetch;
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  const why = () => box.querySelector<HTMLInputElement>('[aria-label="Why"]')!;
  const press = async (label: string) => {
    const button = [...document.querySelectorAll<HTMLElement>('button, [role="button"]')].find(one => one.textContent === label)!;
    await act(async () => button.click());
    await sleep(30);
  };
  const type = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(why(), value);
    why().dispatchEvent(new Event('input', { bubbles: true }));
  });
  try {
    await act(async () => root.render(<NavigationContainer><Stack.Navigator>
      <Stack.Screen name="Live" component={LiveTrip} />
    </Stack.Navigator></NavigationContainer>));
    await sleep(50);
    await type('draft');
    trip = { place: '09:05', version: 2 };
    await sleep(120);
    expect(box.textContent).toContain('Now 09:05');
    expect(why().value).toBe('draft');
    await type('edited');
    await press('Save');
    expect(sent).toEqual([{ why: 'edited', version: 1 }]);
    await press('Load latest');
    await sleep(60);
    expect(why().value).toBe('edited');
    await press('Save');
    expect(why().value).toBe('');
    trip = { place: '09:10', version: 3 };
    await sleep(120);
    await type('another');
    await press('Save');
    expect(sent).toEqual([{ why: 'edited', version: 1 }, { why: 'edited', version: 2 }, { why: 'another', version: 3 }]);
  } finally {
    await act(async () => root.unmount());
    box.remove();
    Object.assign(POLLING, saved);
  }
});
