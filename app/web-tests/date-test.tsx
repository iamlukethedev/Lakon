// A date box in a browser, and on an iPhone's, which draws it its own way.
import { act } from 'react';
import { createRoot } from 'react-dom/client';

import { DateField } from '../src/ui/date';

declare const globalThis: { IS_REACT_ACT_ENVIRONMENT?: boolean; CSS?: { supports(property: string, value: string): boolean } };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function drawn(apple: boolean, value?: Date) {
  globalThis.CSS = { supports: (property) => apple && property === '-webkit-touch-callout' };
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () => root.render(<DateField label="Day" value={value} onChange={() => {}} />));
  const input = box.querySelector('input')!;
  return { box, input, html: box.innerHTML, style: input.style, done: () => act(async () => root.unmount()) };
}

test('is as wide as the other fields, and leaves other browsers their picker button', async () => {
  const other = await drawn(false);
  expect([other.style.width, other.style.minWidth, other.style.boxSizing]).toEqual(['100%', '0', 'border-box']);
  expect(other.style.getPropertyValue('appearance') || other.style.getPropertyValue('-webkit-appearance')).toBe('');
  expect(other.box.textContent).toBe('Day');
  await other.done();
});

test('on an iPhone has its text on the left and says what to do while empty', async () => {
  const empty = await drawn(true);
  expect(empty.style.textAlign).toBe('left');
  expect(empty.html).toMatch(/appearance: none/);
  expect(empty.box.textContent).toContain('Select date');
  await empty.done();
  const full = await drawn(true, new Date(2026, 4, 1));
  expect(full.box.textContent).not.toContain('Select date');
  await full.done();
});
