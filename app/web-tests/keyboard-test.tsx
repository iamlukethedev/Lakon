// The keyboard a browser's user expects of a group of choices and of a tick box.
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { Checkbox, PickField, SegmentedControl } from '../src/ui/controls';

declare const globalThis: { IS_REACT_ACT_ENVIRONMENT?: boolean };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const options = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C' }];

function Form({ start }: { start: string }) {
  const [value, setValue] = useState(start);
  const [on, setOn] = useState(false);
  return (
    <>
      <SegmentedControl label="Size" value={value} onChange={setValue} options={options} />
      <Checkbox label="Done" checked={on} onChange={setOn} />
    </>
  );
}

async function drawn(start: string) {
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () => root.render(<Form start={start} />));
  const radios = () => [...box.querySelectorAll<HTMLElement>('[role=radio]')];
  return {
    radios,
    tick: () => box.querySelector<HTMLElement>('[role=checkbox]')!,
    checked: () => radios().map((radio) => radio.getAttribute('aria-checked')),
    stops: () => radios().map((radio) => radio.tabIndex),
    press: async (on: HTMLElement, key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      await act(async () => {
        on.focus();
        on.dispatchEvent(event);
        on.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
      });
      return event.defaultPrevented;
    },
    done: () => act(async () => root.unmount()),
  };
}

test('says which choice is made and makes the group one Tab stop', async () => {
  const form = await drawn('b');
  expect(form.checked()).toEqual(['false', 'true', 'false']);
  expect(form.stops()).toEqual([-1, 0, -1]);
  await form.done();
  const none = await drawn('');
  expect(none.stops()).toEqual([0, -1, -1]);
  await none.done();
});

test('chooses with Space, and moves and chooses with the arrows, round the ends', async () => {
  const form = await drawn('');
  expect(await form.press(form.radios()[1]!, ' ')).toBe(true);
  expect(form.checked()).toEqual(['false', 'true', 'false']);
  for (const [key, at] of [['ArrowRight', 2], ['ArrowDown', 0], ['ArrowLeft', 2], ['ArrowUp', 1]] as const) {
    expect(await form.press(document.activeElement as HTMLElement, key)).toBe(true);
    expect(document.activeElement).toBe(form.radios()[at]);
    expect(form.checked()[at]).toBe('true');
    expect(form.stops()[at]).toBe(0);
  }
  await form.done();
});

test('still chooses once with Enter', async () => {
  const form = await drawn('a');
  await form.press(form.radios()[2]!, 'Enter');
  expect(form.checked()).toEqual(['false', 'false', 'true']);
  await form.done();
});

test('ticks and unticks with Space, once each', async () => {
  const form = await drawn('a');
  expect(form.tick().getAttribute('aria-checked')).toBe('false');
  expect(await form.press(form.tick(), ' ')).toBe(true);
  expect(form.tick().getAttribute('aria-checked')).toBe('true');
  await form.press(form.tick(), ' ');
  expect(form.tick().getAttribute('aria-checked')).toBe('false');
  await form.press(form.tick(), 'Enter');
  expect(form.tick().getAttribute('aria-checked')).toBe('true');
  await form.done();
});

test('chooses in the sheet of a long list with Space, where the arrows would shut it', async () => {
  const chosen: string[] = [];
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () => root.render(<PickField label="Kind" value="a" onChange={(value) => chosen.push(value)} options={options} />));
  await act(async () => box.querySelector<HTMLElement>('[role=button]')!.click());
  const radios = [...document.querySelectorAll<HTMLElement>('[role=dialog] [role=radio], [role=radio]')];
  expect(radios.map((radio) => radio.getAttribute('aria-checked')).slice(0, 3)).toEqual(['true', 'false', 'false']);
  await act(async () => void radios[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  expect(chosen).toEqual([]);
  await act(async () => void radios[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })));
  expect(chosen).toEqual(['b']);
  await act(async () => root.unmount());
});
