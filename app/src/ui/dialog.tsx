// Questions and messages that wait for an answer. A phone has its own; `Alert` does nothing in a browser,
// so there the dialog is made here: focus stays in it, Escape cancels, and focus returns where it was.
import { Alert, Platform } from 'react-native';

export interface Question {
  title: string;
  message?: string;
  /** The label of the button that says yes. */
  confirm: string;
  cancel?: string;
  danger?: boolean;
}

/** Calls `done` with whether they said yes. Dismissing is no. */
export function question({ title, message, confirm, cancel = 'Cancel', danger = false }: Question, done: (yes: boolean) => void): void {
  if (Platform.OS === 'web') return show({ title, message, answer: confirm, cancel, danger, done });
  Alert.alert(
    title,
    message,
    [
      { text: cancel, style: 'cancel', onPress: () => done(false) },
      { text: confirm, style: danger ? 'destructive' : 'default', onPress: () => done(true) },
    ],
    { cancelable: true, onDismiss: () => done(false) },
  );
}

export const ask = (asked: Question): Promise<boolean> => new Promise((resolve) => question(asked, resolve));

/** Says something that has to be seen, such as why a change failed. */
export function tell(title: string, message?: string): void {
  if (Platform.OS === 'web') return show({ title, message, answer: 'OK', done: () => {} });
  if (message === undefined) Alert.alert(title);
  else Alert.alert(title, message);
}

interface Shown {
  title: string;
  message?: string;
  answer: string;
  cancel?: string;
  danger?: boolean;
  done(yes: boolean): void;
}

const waiting: Shown[] = [];
let open = false;
let count = 0;

/** One at a time: the next shows when this one is answered. */
function show(next: Shown): void {
  waiting.push(next);
  if (!open) draw();
}

function styled<K extends keyof HTMLElementTagNameMap>(tag: K, style: Partial<CSSStyleDeclaration>, text?: string) {
  const element = document.createElement(tag);
  Object.assign(element.style, style);
  if (text !== undefined) element.textContent = text;
  return element;
}

/** Values with `var()`, which only `setProperty` is sure to take. */
function paint(element: HTMLElement, style: Record<string, string>): void {
  for (const [name, value] of Object.entries(style)) element.style.setProperty(name, value);
}

/**
 * Focuses what was focused before. A button that waits for the answer cannot take focus until it is done
 * waiting, so then it is given focus when it changes, unless the person has gone elsewhere meanwhile.
 */
function giveBack(before: HTMLElement): void {
  const tried = () => {
    const free = document.activeElement === document.body || document.activeElement === null;
    if (free && before.isConnected) before.focus();
    return !free || !before.isConnected || document.activeElement === before;
  };
  if (tried()) return;
  const watch = new MutationObserver(() => {
    if (tried()) watch.disconnect();
  });
  watch.observe(before, { attributes: true });
}

function draw(): void {
  const next = waiting.shift();
  if (!next) return;
  open = true;
  const before = document.activeElement as HTMLElement | null;
  const id = `lakon-dialog-${++count}`;
  const veil = styled('div', {
    position: 'fixed', top: '0', left: '0', right: '0', bottom: '0', zIndex: '2147483647', display: 'flex',
    alignItems: 'center', justifyContent: 'center', padding: '16px', backgroundColor: 'rgba(0, 0, 0, 0.45)',
  });
  const box = styled('div', {
    boxSizing: 'border-box', width: '100%', maxWidth: '400px', maxHeight: '100%', overflow: 'auto', padding: '24px',
    fontFamily: 'system-ui, sans-serif', boxShadow: '0 10px 40px rgba(0, 0, 0, 0.3)',
  });
  // The app's own colours and corners, which the page declares; a page without them gets the system's.
  paint(box, {
    background: 'var(--lakon-surface, Canvas)',
    color: 'var(--lakon-text, CanvasText)',
    'border-radius': 'var(--lakon-card, 12px)',
    border: '1px solid var(--lakon-border, transparent)',
  });
  box.setAttribute('role', 'alertdialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', `${id}-title`);
  const heading = styled('h2', { margin: '0 0 8px', fontSize: '19px', lineHeight: '25px' }, next.title);
  heading.id = `${id}-title`;
  box.append(heading);
  if (next.message !== undefined) {
    const text = styled('p', { margin: '0 0 8px', whiteSpace: 'pre-line' }, next.message);
    text.id = `${id}-text`;
    box.setAttribute('aria-describedby', text.id);
    box.append(text);
  }
  const row = styled('div', { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' });
  const button = (label: string, yes: boolean) => {
    const made = styled('button', { minHeight: '44px', minWidth: '96px', padding: '0 20px', fontFamily: 'inherit', fontSize: '16px', fontWeight: '600', cursor: 'pointer' }, label);
    const fill = next.danger ? 'danger' : 'fill';
    const line = next.danger ? 'danger' : 'primary';
    paint(made, {
      'border-radius': 'var(--lakon-button, 8px)',
      border: yes ? `1px solid var(--lakon-${line}, ButtonBorder)` : '1px solid var(--lakon-border, ButtonBorder)',
      background: yes ? `var(--lakon-${fill}, ButtonFace)` : 'var(--lakon-surface, ButtonFace)',
      color: yes ? `var(--lakon-on-${fill}, ButtonText)` : 'var(--lakon-text, ButtonText)',
    });
    made.type = 'button';
    if (yes && next.danger) made.style.fontWeight = '700';
    made.addEventListener('click', () => close(yes));
    row.append(made);
    return made;
  };
  const buttons = [...(next.cancel === undefined ? [] : [button(next.cancel, false)]), button(next.answer, true)];
  box.append(row);
  veil.append(box);

  // What is behind can be neither reached nor read out.
  const behind = [...document.body.children].filter((element) => !element.hasAttribute('inert'));
  for (const element of behind) element.setAttribute('inert', '');
  document.body.append(veil);

  const keys = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' && event.key !== 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') return close(false);
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(at + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length]!.focus();
  };
  const hold = (event: FocusEvent) => {
    if (!veil.contains(event.target as Node)) buttons[0]!.focus();
  };
  document.addEventListener('keydown', keys, true);
  document.addEventListener('focusin', hold, true);
  // The first is the one that changes nothing.
  buttons[0]!.focus();

  function close(yes: boolean) {
    document.removeEventListener('keydown', keys, true);
    document.removeEventListener('focusin', hold, true);
    veil.remove();
    for (const element of behind) element.removeAttribute('inert');
    open = false;
    if (before) giveBack(before);
    next!.done(yes);
    draw();
  }
}
