// The look in a browser: a toast is put where a screen reader watches.
import { dismissToast, showToast } from '../src/ui/toast';

test('a toast is announced by a region that was on the page before it', () => {
  const region = document.querySelector('[role="status"][aria-live="polite"]')!;
  expect(region.textContent).toBe('');
  showToast('Ticket sent');
  expect(region.textContent).toBe('Ticket sent');
  dismissToast();
  expect(region.textContent).toBe('');
});
