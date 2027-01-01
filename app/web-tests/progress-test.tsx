// `progress` and a `date` with `min` and `max` in a browser.
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';

import { DateField, type DateBox, Progress } from '../src/ui';

declare const globalThis: { IS_REACT_ACT_ENVIRONMENT?: boolean };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function drawn(node: React.ReactNode) {
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () => root.render(node));
  return { box, done: () => act(async () => root.unmount()) };
}

test('`progress` is a progress bar with its value', async () => {
  const { box, done } = await drawn(<Progress value={3} goal={4} tone="danger" />);
  const bar = box.querySelector('[role=progressbar]')!;
  expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax'), bar.getAttribute('aria-label')]).toEqual(['75', '100', 'Progress']);
  await done();
});

test('a day typed outside what the box takes is said, and holds the press', async () => {
  const held = createRef<DateBox>();
  const { box, done } = await drawn(<DateField label="Day" value={new Date(2027, 0, 1)} onChange={() => {}} maximumDate={new Date(2026, 11, 31)} ref={held} />);
  expect(box.querySelector('input')!.max).toBe('2026-12-31');
  expect(box.textContent).toContain('Choose 31 Dec 2026 or earlier');
  expect(held.current!.ok()).toBe(false);
  await done();
});
