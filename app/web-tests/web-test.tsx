// The Helpdesk example in a browser: sign-in by cookie, addresses, dialogs and date boxes.
import { getPathFromState, getStateFromPath, useNavigation } from '@react-navigation/native';
import { act, useState, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import App from '../src/lakon/_helpdesk/_app';
import { addresses, linking, publicAddresses } from '../src/lakon/linking';
import { RegistrationGate, SignedOutOnly, signInWith, signOut } from '../src/lakon/session';
import { LakonApp, useRefusalExit } from '../src/lakon/shell';
import { ActionButton, FormBlock, useLoadedState, useSharedChoice, useVisitState } from '../src/lakon/runtime';
import { ApiError } from '../src/shared/api';
import { QueryScreen, Screen, TextField, useQuery } from '../src/ui';
import { DateField } from '../src/ui/date';
import { ask, tell } from '../src/ui/dialog';

declare const globalThis: { IS_REACT_ACT_ENVIRONMENT?: boolean; fetch: typeof fetch };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// jsdom lays nothing out.
window.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const agent = { id: 'u1', role: 'agent', email: 'ann@example.com', name: 'Ann' };
const ticket = {
  id: 't1', subject: 'Printer on fire', body: 'Smoke', status: 'open', priority: 'normal', authorName: 'Bo', assignee: null,
  createdAt: '2026-05-01T10:00:00Z', dueAt: '2026-05-02T10:00:00Z', hours: 0, charge: 0, invoice: null, steps: null, reason: null,
};

let signedIn: boolean;
let bookCount: number;
let calls: { path: string; method: string; headers: Record<string, string> }[];
let root: Root | undefined;
let box: HTMLElement;

beforeEach(() => {
  signedIn = false;
  bookCount = 5;
  calls = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    // On its own origin, under the prefix of the apis.
    const path = url.replace(/^\/_api/, '?').replace(/^\?/, '');
    expect(url).toBe(`/_api${path}`);
    const method = init.method ?? 'GET';
    calls.push({ path, method, headers: init.headers as Record<string, string> });
    const reply = (status: number, body?: unknown) =>
      ({ ok: status < 300, status, headers: new Headers(), text: async () => (body === undefined ? '' : JSON.stringify(body)) }) as Response;
    if (path === '/_signin/password' && JSON.parse(String(init.body)).username === 'ann@example') {
      signedIn = true;
      return reply(200, { user: agent });
    }
    if (path === '/book-count') return reply(200, bookCount);
    if (path === '/_signin' || path === '/_signin/password') return reply(200, { challenge: 'c' });
    if (path === '/_signin/verify') {
      signedIn = true;
      return reply(200, { user: agent });
    }
    if (!signedIn) return reply(401, { error: 'Sign in' });
    if (path === '/_me') return reply(200, agent);
    if (path === '/_signout') {
      signedIn = false;
      return reply(204);
    }
    if (path === '/tickets') return reply(200, [ticket]);
    if (path === '/tickets/t1') return reply(200, ticket);
    return reply(200, []);
  }) as typeof fetch;
  window.history.replaceState(null, '', '/');
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 50))));

async function show(element: ReactElement) {
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
  await act(async () => root!.render(element));
  await settle();
}

const open = async (path: string) => {
  window.history.replaceState(null, '', path);
  await show(<App />);
};

const text = () => document.body.textContent ?? '';
const named = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button, [role="button"], [role="tab"], input, textarea, a')].find(
    (element) => (element.getAttribute('aria-label') ?? element.textContent) === name,
  )!;

async function press(name: string) {
  await act(async () => named(name).click());
  await settle();
}

async function type(name: string, value: string) {
  const input = named(name) as HTMLInputElement;
  if (!input) throw new Error(`no ${name} among ${[...document.querySelectorAll('input, textarea')].map((e) => e.getAttribute('aria-label')).join(' | ')}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

async function comeBack() {
  await act(async () => void window.dispatchEvent(new Event('focus')));
  await settle();
}

async function signIn() {
  await type('Email', 'ann@example.com');
  await press('Send code');
  await type('Code', '12345678');
}

test('a reload stays signed in, by the cookie alone', async () => {
  signedIn = true;
  await open('/');
  expect(text()).toContain('Printer on fire');
  expect(calls[0]).toMatchObject({ path: '/_me' });
  expect(calls.every((call) => call.headers['X-Lakon-Client'] === 'web' && !call.headers.Authorization)).toBe(true);
  expect(window.location.pathname).toBe('/tickets');
});

test('an address opened signed out is returned to after signing in', async () => {
  await open('/ticket-detail/t1');
  expect(text()).toContain('Sign in with a code');
  expect(window.location.pathname).toBe('/ticket-detail/t1');
  await signIn();
  expect(text()).toContain('Smoke');
  expect(window.location.pathname).toBe('/ticket-detail/t1');
});

test('coming back to the window keeps a sign-in in progress, and reloads data', async () => {
  await open('/');
  await type('Email', 'ann@example.com');
  await press('Send code');
  await comeBack();
  expect(named('Code')).toBeDefined();
  await type('Code', '12345678');
  expect(text()).toContain('Printer on fire');
  const asked = calls.filter((call) => call.path === '/tickets').length;
  await comeBack();
  expect(calls.filter((call) => call.path === '/tickets').length).toBe(asked + 1);
});

test('a refusal signs out, and signing out goes to the first address', async () => {
  signedIn = true;
  await open('/account');
  await press('Sign out');
  const sure = [...document.querySelectorAll('[role="alertdialog"] button')];
  if (sure.length) await act(async () => (sure.at(-1) as HTMLElement).click());
  await settle();
  expect(text()).toContain('Sign in with a code');
  expect(window.location.pathname).toBe('/');
  await signIn();
  signedIn = false;
  await comeBack();
  expect(text()).toContain('Sign in with a code');
});

test('screens have addresses, and Back returns', async () => {
  signedIn = true;
  await open('/tickets');
  await act(async () => (document.querySelector('[tabindex="0"]:not([role="tab"])') as HTMLElement | null)?.focus());
  const row = [...document.querySelectorAll<HTMLElement>('[tabindex="0"]')].find((element) => element.textContent!.startsWith('Printer on fire'))!;
  await act(async () => row.click());
  await settle();
  expect(window.location.pathname).toBe('/ticket-detail/t1');
  await act(async () => window.history.back());
  await settle();
  await settle();
  expect(window.location.pathname).toBe('/tickets');
});

test('an unknown address, or one without what its screen needs, goes home', async () => {
  signedIn = true;
  for (const path of ['/nothing/here', '/ticket-detail']) {
    await open(path);
    expect(window.location.pathname).toBe('/tickets');
    expect(text()).toContain('Printer on fire');
    await act(async () => root!.unmount());
    document.body.innerHTML = '';
  }
});

test('required parameters are in the path, optional ones by name', () => {
  const { config } = addresses(
    { home: 'Start', screens: [{ name: 'Start' }, { name: 'OrderList', params: ['shop', 'from', 'to', 'page'], optional: ['from', 'to'] }] },
    undefined,
    false,
  );
  const settings = config as Parameters<typeof getStateFromPath>[1];
  const read = (path: string) => getStateFromPath(path, settings)!.routes.at(-1)!;
  expect(read('/order-list/s1/~3?to=b').params).toEqual({ shop: 's1', page: 3, to: 'b' });
  const written = getPathFromState({ routes: [{ name: 'OrderList', params: { shop: 'a b', to: 'z', page: 2 } }] }, settings);
  expect(written).toBe('/order-list/a%20b/~2?to=z');
});

test('the dialog holds focus, cancels on Escape and gives focus back', async () => {
  const opener = document.body.appendChild(document.createElement('button'));
  const behind = opener;
  opener.focus();
  let answer: boolean | undefined;
  void ask({ title: 'Delete?', message: 'It cannot be undone', confirm: 'Delete', danger: true }).then((yes) => (answer = yes));
  const dialog = document.querySelector('[role="alertdialog"]')!;
  const [cancel, confirm] = [...dialog.querySelectorAll('button')];
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)!.textContent).toBe('Delete?');
  expect(behind.hasAttribute('inert')).toBe(true);
  const key = (name: string, shiftKey = false) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, shiftKey, bubbles: true }));
  expect(document.activeElement).toBe(cancel);
  key('Tab');
  expect(document.activeElement).toBe(confirm);
  key('Tab');
  expect(document.activeElement).toBe(cancel);
  key('Tab', true);
  expect(document.activeElement).toBe(confirm);
  tell('Saved');
  expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(1);
  key('Escape');
  await Promise.resolve();
  expect(answer).toBe(false);
  // What was waiting shows next.
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toBe('SavedOK');
  (document.querySelector('[role="alertdialog"] button') as HTMLElement).click();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(behind.hasAttribute('inert')).toBe(false);
  expect(document.activeElement).toBe(opener);
});

test('focus returns to a button that was waiting for the answer', async () => {
  const opener = document.body.appendChild(document.createElement('div'));
  opener.tabIndex = 0;
  opener.focus();
  void ask({ title: 'Resolve?', confirm: 'Resolve' });
  // As a button does while it waits.
  opener.removeAttribute('tabindex');
  opener.blur();
  (document.querySelector('[role="alertdialog"] button') as HTMLElement).click();
  expect(document.activeElement).toBe(document.body);
  opener.tabIndex = 0;
  await new Promise((done) => setTimeout(done, 0));
  expect(document.activeElement).toBe(opener);
});

test('a toast shows in the page after a change', async () => {
  signedIn = true;
  await open('/new-ticket');
  await type('Subject', 'Printer on fire');
  await type('What happened?', 'Smoke everywhere in the office');
  await press('Send ticket');
  expect(calls.some((call) => call.path === '/tickets' && call.method === 'POST')).toBe(true);
  expect(text()).toContain('Ticket sent');
  expect(window.location.pathname).toBe('/tickets');
});

test('a public screen has an address signed out, and another is kept for after signing in', () => {
  const app = { open: ['Menu'], screens: [{ name: 'Menu' }, { name: 'Order', params: ['id'] }] };
  const shown = publicAddresses(app);
  const settings = shown.config as Parameters<typeof getStateFromPath>[1];
  expect(shown.getStateFromPath!('/menu', settings)!.routes.at(-1)!.name).toBe('Menu');
  expect(shown.getStateFromPath!('/order/o1', settings)).toBeUndefined();
  // As react-navigation leaves it, on the sign-in screen.
  window.history.replaceState(null, '', '/');
  linking(app, undefined, false);
  expect(window.location.pathname).toBe('/order/o1');
});

test('date boxes are the browser’s, and keep the day where the person is', async () => {
  const changed = jest.fn();
  await show(<DateField label="Due" value={new Date(2026, 0, 31, 23, 30)} minimumDate={new Date(2026, 0, 2)} clearable onChange={changed} />);
  const input = named('Due') as HTMLInputElement;
  expect(input).toMatchObject({ type: 'date', value: '2026-01-31', min: '2026-01-02' });
  await type('Due', '2026-03-08');
  expect(changed).toHaveBeenLastCalledWith(new Date(2026, 2, 8, 12));
  await type('Due', '');
  expect(changed).toHaveBeenLastCalledWith(undefined);
  await press('Clear Due');
  expect(changed).toHaveBeenCalledTimes(3);
});

test('date and time boxes', async () => {
  const changed = jest.fn();
  await show(<DateField label="At" time value={new Date(2026, 4, 1, 9, 5)} onChange={changed} />);
  expect(named('At')).toMatchObject({ type: 'datetime-local', value: '2026-05-01T09:05' });
  await type('At', '2026-05-02T17:45');
  expect(changed).toHaveBeenLastCalledWith(new Date(2026, 4, 2, 17, 45));
});

test('a sign-out destination forgets private addresses and never carries over to a forced sign-out', async () => {
  signedIn = true;
  function Shelf() {
    const navigation = useNavigation<{ popToTop(): void }>();
    return <button onClick={() => navigation.popToTop()}>Public books</button>;
  }
  window.history.replaceState(null, '', '/details/private-id');
  await show(
    <LakonApp
      name="Books"
      roles={['agent']}
      home="Desk"
      open={['Shelf']}
      screens={[
        { name: 'Desk', title: 'Desk', component: () => <div>Fresh desk</div> },
        { name: 'Details', title: 'Details', params: ['id'], component: () => <div>Private record</div> },
        { name: 'Shelf', title: 'Shelf', component: Shelf },
      ]}
    />,
  );
  expect(text()).toContain('Private record');
  // A focus check started before signing out still knows the old user.
  const original = globalThis.fetch;
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  globalThis.fetch = async (...args) => {
    const response = await original(...args);
    if (String(args[0]).endsWith('/_me')) await wait;
    return response;
  };
  await comeBack();
  expect(calls.at(-1)?.path).toBe('/_me');
  await act(async () => signOut('Shelf'));
  await settle();
  expect(signedIn).toBe(false);
  expect(text()).toContain('Public books');
  expect(text()).not.toContain('Private record');
  expect(window.location.pathname).toBe('/shelf');
  await act(async () => release());
  await settle();
  expect(text()).toContain('Public books');
  expect(text()).not.toContain('Fresh desk');
  await press('Public books');
  await signIn();
  expect(text()).toContain('Fresh desk');
  expect(text()).not.toContain('Private record');
  signedIn = false;
  await comeBack();
  expect(text()).toContain('Sign in with a code');
  expect(text()).not.toContain('Public books');
  expect(window.location.pathname).toBe('/');
});

test.each([['agent', 'Agent queue', '/desk'], ['reader', 'Reader loans', '/books']])('opening the app selects the home for %s', async (role, visible, address) => {
  const previous = agent.role;
  agent.role = role;
  try {
    signedIn = true;
    window.history.replaceState(null, '', '/');
    await show(<Library />);
    expect(text()).toContain(visible);
    expect(window.location.pathname).toBe(address);
  } finally {
    agent.role = previous;
  }
});

const Books = () => <div>Reader loans</div>;
const Desk = () => <div>Agent queue</div>;

async function openStock(Stock: () => ReactElement | null, Book = Books) {
  signedIn = true;
  await show(<LakonApp name="Library" roles={['agent']} tabs={['Books', 'Desk']}
    screens={[
      { name: 'Books', title: 'Books', component: Stock },
      { name: 'Desk', title: 'Desk', component: Desk },
      { name: 'Book', title: 'Book', component: Book },
    ]} />);
}

test.each(['loaded', 'local'])('a tab keeps its revision until a %s state edit is undone', async kind => {
  function Stock() {
    const count = useQuery<number>('/book-count');
    const [opened] = useLoadedState(count.data !== undefined, () => count.data!);
    const loaded = useLoadedState(count.data !== undefined, () => count.data!);
    const local = useVisitState(5);
    const [edited, setEdited] = kind === 'loaded' ? loaded : local;
    return <>
      <div>Opened {opened}, edit {edited}, live {count.data}</div>
      <button onClick={() => setEdited(n => n + 1)}>Add one</button>
      <button onClick={() => setEdited(opened!)}>Undo</button>
    </>;
  }
  await openStock(Stock);
  await press('Add one');
  await press('Desk');
  bookCount = 9;
  await press('Books');
  expect(text()).toContain('Opened 5, edit 6, live 9');
  await press('Undo');
  await press('Desk');
  await press('Books');
  expect(text()).toContain(`Opened 9, edit ${kind === 'loaded' ? 9 : 5}, live 9`);
});

test('a read-only tab keeps its opening reply under a detail but starts fresh after switching tabs', async () => {
  function Stock() {
    const nav = useNavigation<{ navigate(name: string): void }>();
    const count = useQuery<number>('/book-count');
    const [opened] = useLoadedState(count.data !== undefined, () => count.data!);
    return <>
      <div>Opened {opened}, live {count.data}</div>
      <button onClick={() => nav.navigate('Book')}>Read more</button>
      <button onClick={() => nav.navigate('Desk')}>Go to desk</button>
    </>;
  }
  function Book() {
    const nav = useNavigation<{ goBack(): void }>();
    return <button onClick={() => nav.goBack()}>Close book</button>;
  }
  await openStock(Stock, Book);
  await press('Read more');
  bookCount = 6;
  await press('Close book');
  expect(text()).toContain('Opened 5, live 6');
  await press('Go to desk');
  bookCount = 7;
  await press('Books');
  expect(text()).toContain('Opened 7, live 7');
});

test.each([360, 1280])('returning to a tab at %i opens fresh data unless editing the original', async size => {
  const save = jest.fn();
  function Stock() {
    const count = useQuery<number>('/book-count');
    const [opened] = useLoadedState(count.data !== undefined, () => count.data!);
    if (opened === undefined) return null;
    return <>
      <div>Opened {opened}, live {count.data}</div>
      <FormBlock button="Save" initial={{ title: 'Edition ' + opened }} rules={() => ({})}
        submit={async ({ title }) => save(title, opened)}>
        {form => <TextField label="Title" {...form.field('title')} />}
      </FormBlock>
    </>;
  }
  const width = jest.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(size);
  try {
    window.dispatchEvent(new Event('resize'));
    await openStock(Stock);
    expect(text()).toContain('Opened 5, live 5');
    bookCount = 6;
    await comeBack();
    expect(text()).toContain('Opened 5, live 6');
    await press('Desk');
    expect(window.location.pathname).toBe('/desk');
    bookCount = 7;
    await press('Books');
    expect(text()).toContain('Opened 7, live 7');
    expect((named('Title') as HTMLInputElement).value).toBe('Edition 7');
    await type('Title', 'Draft');
    await press('Desk');
    bookCount = 8;
    await press('Books');
    expect(text()).toContain('Opened 7, live 8');
    expect((named('Title') as HTMLInputElement).value).toBe('Draft');
    await press('Save');
    expect(save).toHaveBeenCalledWith('Draft', 7);
  } finally {
    width.mockRestore();
    await act(async () => void window.dispatchEvent(new Event('resize')));
  }
});

function Library() {
  return (
    <LakonApp
      name="Library"
      roles={['agent', 'reader']}
      home="Books"
      roleHomes={[['agent', 'Desk']]}
      screens={[
        { name: 'Books', title: 'Books', component: Books },
        { name: 'Desk', title: 'Desk', component: Desk },
      ]}
    />
  );
}

test.each([true, false])('a late session check cannot replace the remounted account (previously signed in: %s)', async (wasIn) => {
  const original = globalThis.fetch;
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  signedIn = wasIn;
  globalThis.fetch = async (...args) => {
    const response = await original(...args);
    const body = await response.text();
    await wait;
    return Object.assign(response, { text: async () => body });
  };
  try {
    await show(<Library />);
    expect(calls.at(-1)?.path).toBe('/_me');
    await act(async () => root!.unmount());
    globalThis.fetch = original;
    signedIn = true;
    agent.id = 'u2';
    agent.role = 'reader';
    await show(<Library />);
    expect(text()).toContain('Reader loans');
    await act(async () => release());
    await settle();
    expect(text()).toContain('Reader loans');
    expect(text()).not.toContain('Agent queue');
  } finally {
    globalThis.fetch = original;
    release();
    agent.id = 'u1';
    agent.role = 'agent';
  }
});

test('a role change opens the new home without carrying over the old address', async () => {
  signedIn = true;
  await show(<Library />);
  expect(window.location.pathname).toBe('/desk');
  try {
    agent.role = 'reader';
    await comeBack();
    expect(text()).toContain('Reader loans');
    expect(text()).not.toContain('Agent queue');
    expect(window.location.pathname).toBe('/books');
    agent.role = 'agent';
    await comeBack();
    expect(text()).toContain('Agent queue');
    expect(text()).not.toContain('Reader loans');
    expect(window.location.pathname).toBe('/desk');
  } finally {
    agent.role = 'agent';
  }
});

test('sign-in links only to public screens that can open without arguments', async () => {
  const Desk = () => <div>Private desk</div>;
  const Book = () => <div>Public book</div>;
  const Chapter = () => <div>Chapter</div>;
  function Shelf() {
    const nav = useNavigation<{ navigate(name: string, params: { id: string }): void }>();
    return <button onClick={() => nav.navigate('Book', { id: 'b1' })}>Read book</button>;
  }
  await show(
    <LakonApp
      name="Library"
      roles={['agent']}
      home="Desk"
      open={['Book', 'Shelf', 'Chapter']}
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Book', title: 'Book', params: ['id'], component: Book },
        { name: 'Shelf', title: 'Shelf', params: ['filter'], optional: ['filter'], component: Shelf },
        { name: 'Chapter', title: 'Chapter', params: ['id', 'page'], optional: ['page'], component: Chapter },
      ]}
    />,
  );
  expect(named('Book')).toBeUndefined();
  expect(named('Chapter')).toBeUndefined();
  await press('Shelf');
  await press('Read book');
  expect(text()).toContain('Public book');
  expect(window.location.pathname).toBe('/book/b1');
});

test('an inline public form and private-link notice never show the requested private data', async () => {
  const Desk = () => <div>Secret loan</div>;
  const Join = () => <button>Create a new membership</button>;
  window.history.replaceState(null, '', '/desk');
  await show(
    <LakonApp
      name="Books"
      roles={['agent']}
      home="Desk"
      open={['Join']}
      privateNotice="Please sign in first."
      inlineJoin="Join"
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Join', title: 'Join by invitation', component: Join },
      ]}
    />,
  );
  expect(text()).toContain('Please sign in first.');
  expect(text()).toContain('Create a new membership');
  expect(text()).toContain('Join by invitation');
  expect(named('Join by invitation')).toBeUndefined();
  expect(named('Join')).toBeUndefined();
  expect(text()).not.toContain('Secret loan');
  await signIn();
  expect(text()).toContain('Secret loan');
  expect(text()).not.toContain('Create a new membership');
  expect(text()).not.toContain('Join by invitation');
});

test('inline registration leaves no secret in the sign-in stack when a visitor opens another screen', async () => {
  const Desk = () => <div>Private</div>;
  const Join = () => <input aria-label="Join secret" type="password" />;
  const Shelf = () => {
    const nav = useNavigation<{ popToTop(): void }>();
    return <button onClick={() => nav.popToTop()}>Back to entry</button>;
  };
  await show(
    <LakonApp
      name="Library"
      roles={['agent']}
      home="Desk"
      open={['Join', 'Shelf']}
      inlineJoin="Join"
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Join', title: 'Join', component: Join },
        { name: 'Shelf', title: 'Shelf', component: Shelf },
      ]}
    />,
  );
  await type('Join secret', 'Temporary test value');
  expect((named('Join secret') as HTMLInputElement).value).not.toBe('');
  await press('Shelf');
  await press('Back to entry');
  expect((named('Join secret') as HTMLInputElement).value).toBe('');
});

test('signed-in visitors can sign out on a public screen without losing their place', async () => {
  function Desk() { return <div>Private desk</div>; }
  function Shelf() {
    return <div>Public books<RegistrationGate><button>Register</button></RegistrationGate></div>;
  }
  signedIn = true;
  window.history.replaceState(null, '', '/shelf');
  await show(
    <LakonApp
      name="Books"
      roles={['agent']}
      home="Desk"
      open={['Shelf']}
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Shelf', title: 'Shelf', component: Shelf },
      ]}
    />,
  );
  expect(text()).toContain('Public books');
  expect(text()).toContain('Sign out to create an account.');
  expect(named('Register')).toBeUndefined();
  await press('Sign out');
  expect(signedIn).toBe(false);
  expect(named('Register')).toBeDefined();
  expect(text()).toContain('Public books');
  expect(text()).not.toContain('Sign out');
  expect(window.location.pathname).toBe('/shelf');
});

test('an app can discard a private link and open the role home after login', async () => {
  function Shelf() { return <div>Public books</div>; }
  window.history.replaceState(null, '', '/books');
  await show(
    <LakonApp
      name="Library"
      roles={['agent', 'reader']}
      home="Books"
      roleHomes={[['agent', 'Desk']]}
      homeAfterLogin
      open={['Shelf']}
      screens={[
        { name: 'Shelf', title: 'Shelf', component: Shelf },
        { name: 'Books', title: 'Books', component: Books },
        { name: 'Desk', title: 'Desk', component: Desk },
      ]}
    />,
  );
  expect(text()).not.toContain('Reader loans');
  await signIn();
  expect(text()).toContain('Agent queue');
  expect(window.location.pathname).toBe('/desk');
});

test('a shared public tab has sign-out only for members and no private tabs for visitors', async () => {
  signedIn = true;
  function News() { return <div>Public notices</div>; }
  window.history.replaceState(null, '', '/news');
  await show(
    <LakonApp
      name="Library"
      roles={['agent']}
      tabs={['News', 'Desk']}
      open={['News']}
      screens={[
        { name: 'News', title: 'News', component: News },
        { name: 'Desk', title: 'Desk', component: Desk },
      ]}
    />,
  );
  expect(text()).toContain('Public notices');
  expect(text()).toContain('Desk');
  await press('Sign out');
  expect(signedIn).toBe(false);
  expect(text()).toContain('Public notices');
  expect(text()).not.toContain('Desk');
  expect(text()).not.toContain('Sign out');
});

test.each(['role', 'default'])('a member starts on their %s tab without reordering the tabs', async (kind) => {
  signedIn = true;
  window.history.replaceState(null, '', '/');
  await show(
    <LakonApp
      name="Library"
      roles={['reader', 'agent']}
      tabs={['Books', 'Desk']}
      home={kind === 'default' ? 'Desk' : undefined}
      roleHomes={kind === 'role' ? [['agent', 'Desk']] : [['reader', 'Books']]}
      screens={[
        { name: 'Books', title: 'Books', component: Books },
        { name: 'Desk', title: 'Desk', component: Desk },
      ]}
    />,
  );
  expect(text()).toContain('Agent queue');
  expect(window.location.pathname).toBe('/desk');
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  expect(tabs[0]?.textContent).toContain('Books');
  expect(tabs[1]?.textContent).toContain('Desk');
});

test('a visitor redirect shows the notice without forwarding the private URL or resuming it', async () => {
  const Desk = () => <div>Desk home</div>;
  const Loan = () => <div>Secret loan</div>;
  const Shelf = () => {
    const nav = useNavigation<{ popToTop(): void }>();
    return <button onClick={() => nav.popToTop()}>Public shelf</button>;
  };
  window.history.replaceState(null, '', '/loan/private-id?account=private-account');
  await show(
    <LakonApp
      name="Books"
      roles={['agent']}
      home="Desk"
      open={['Shelf']}
      visitorHome="Shelf"
      privateNotice="Please ask at the desk."
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Loan', title: 'Loan', params: ['id'], component: Loan },
        { name: 'Shelf', title: 'Shelf', component: Shelf },
      ]}
    />,
  );
  expect(text()).toContain('Public shelf');
  expect(text()).toContain('Please ask at the desk.');
  expect(text()).not.toMatch(/Secret loan|private-id|private-account/);
  expect(window.location.pathname + window.location.search).toBe('/shelf');
  await press('Public shelf');
  expect(text()).not.toContain('Please ask at the desk.');
  await signIn();
  expect(text()).toContain('Desk home');
  expect(text()).not.toContain('Secret loan');
});

test.each(['/', '/shelf', '/desk'])('a public summary shares sign-in at %s and disappears after login', async (path) => {
  function Shelf() {
    const count = useQuery<number>('/book-count');
    return <QueryScreen query={count}>{books => <div>{books} books available<SignedOutOnly><button>Open sign-in</button></SignedOutOnly></div>}</QueryScreen>;
  }
  const Join = () => <div>Join the library</div>;
  const Desk = () => <div>Private desk</div>;
  window.history.replaceState(null, '', path);
  await show(
    <LakonApp
      name="Books"
      roles={['agent']}
      home="Desk"
      open={['Shelf', 'Join']}
      signInPage="Shelf"
      inlineJoin="Join"
      visitorHome="Shelf"
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Shelf', title: 'Shelf', component: Shelf },
        { name: 'Join', title: 'Join', component: Join },
      ]}
    />,
  );
  expect(text()).toContain('5 books available');
  expect(named('Open sign-in')).toBeUndefined();
  expect(text()).toContain('Join the library');
  expect(text()).not.toContain('Private desk');
  expect(named('Shelf')).toBeUndefined();
  await signIn();
  expect(text()).toContain('Private desk');
  expect(text()).not.toContain('5 books available');
});

test('registration on a public sign-in page keeps the email challenge on the canonical sign-in route', async () => {
  function Shelf() { return <div>Public list</div>; }
  function Join() { return <button onClick={() => signInWith('ann@example.com', 'fictional-example')}>Create account</button>; }
  function Desk() { return <div>Signed in</div>; }
  window.history.replaceState(null, '', '/shelf');
  await show(
    <LakonApp name="Books" roles={['agent']} passwords home="Desk" open={['Shelf', 'Join']} signInPage="Shelf" inlineJoin="Join"
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Shelf', title: 'Shelf', component: Shelf },
        { name: 'Join', title: 'Join', component: Join },
      ]}
    />,
  );
  await press('Create account');
  expect(named('Code')).toBeDefined();
  expect(window.location.pathname).toBe('/');
  expect(calls.filter(call => call.path === '/_signin/password')).toHaveLength(1);
  await type('Code', '12345678');
  expect(text()).toContain('Signed in');
});

test('leaving the email challenge after registering on another page keeps the sign-in password empty', async () => {
  function Shelf() { return <div>Public list</div>; }
  function Join() { return <button onClick={() => signInWith('ann@example.com', 'fictional-example')}>Create account</button>; }
  function Desk() { return <div>Signed in</div>; }
  await show(
    <LakonApp name="Books" roles={['agent']} passwords home="Desk" open={['Shelf', 'Join']} signInPage="Shelf"
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Shelf', title: 'Shelf', component: Shelf },
        { name: 'Join', title: 'Join', component: Join },
      ]}
    />,
  );
  await press('Join');
  await press('Create account');
  expect(named('Code')).toBeDefined();
  expect(calls.filter(call => call.path === '/_signin/password')).toHaveLength(1);
  await press('Use a different email');
  expect(box.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe('');
});

test.each([
  ['/', 'Shelf', undefined],
  ['/shelf', 'Shelf', undefined],
  ['/office', 'Detail', 'Shelf'],
] as const)('wide visitor home at %s keeps one usable way to sign in', async (path, start, fallback) => {
  function Shelf() {
    const nav = useNavigation<{ popToTop(): void; navigate(name: string): void }>();
    const [mode, setMode] = useState(0);
    return <Screen>
      {mode !== 2 && <SignedOutOnly><button disabled={mode === 1} onClick={() => nav.popToTop()}>Member entry</button></SignedOutOnly>}
      <button onClick={() => setMode((mode + 1) % 3)}>Change links</button>
      <button onClick={() => nav.navigate('Detail')}>Read more</button>
    </Screen>;
  }
  function Detail() {
    const nav = useNavigation<{ navigate(name: string): void }>();
    return <Screen><button onClick={() => nav.navigate('Shelf')}>Open shelf</button></Screen>;
  }
  function Office() { return <button onClick={() => void signOut('Shelf')}>Leave office</button>; }
  const width = jest.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280);
  try {
    window.dispatchEvent(new Event('resize'));
    window.history.replaceState(null, '', path);
    await show(
      <LakonApp name="Library" roles={['agent']} home="Office" open={['Shelf', 'Detail']}
        visitorStart={start} visitorHome={fallback}
        screens={[
          { name: 'Shelf', title: 'Shelf', component: Shelf },
          { name: 'Detail', title: 'Details', component: Detail },
          { name: 'Office', title: 'Office', component: Office },
        ]}
      />,
    );
    expect(named('Member entry')).toBeDefined();
    expect(named('Back')).toBeUndefined();
    await press('Change links');
    expect(named('Back')).toBeDefined();
    await press('Change links');
    expect(named('Member entry')).toBeUndefined();
    expect(named('Back')).toBeDefined();
    await press('Change links');
    expect(named('Back')).toBeUndefined();
    await press('Read more');
    await press('Open shelf');
    expect(window.location.pathname).toBe('/shelf');
    await press('Back');
    expect(window.location.pathname).toBe('/detail');
    await press('Back');
    expect(window.location.pathname).toBe('/shelf');
    expect(named('Back')).toBeUndefined();
    await press('Member entry');
    await signIn();
    await press('Leave office');
    expect(window.location.pathname).toBe('/shelf');
    expect(named('Member entry')).toBeDefined();
    expect(named('Back')).toBeUndefined();
  } finally {
    width.mockRestore();
    await act(async () => void window.dispatchEvent(new Event('resize')));
  }
});

test('a public default opens once, then ordinary sign-out returns to sign-in', async () => {
  function Shelf() {
    const nav = useNavigation<{ popToTop(): void }>();
    return <button onClick={() => nav.popToTop()}>Member entry</button>;
  }
  function Office() { return <button onClick={() => void signOut()}>Leave office</button>; }
  window.history.replaceState(null, '', '/');
  await show(
    <LakonApp name="Library" roles={['agent']} home="Office" visitorStart="Shelf" open={['Shelf']}
      screens={[
        { name: 'Shelf', title: 'Shelf', component: Shelf },
        { name: 'Office', title: 'Office', component: Office },
      ]}
    />,
  );
  expect(window.location.pathname).toBe('/shelf');
  await press('Member entry');
  await signIn();
  await press('Leave office');
  expect(text()).toContain('Sign in with a code');
  expect(window.location.pathname).toBe('/');
});

test.each([true, false])('a visitor-only registration link follows the session (signed in %s)', async (active) => {
  signedIn = active;
  window.history.replaceState(null, '', '/join');
  function Desk() { return <div>Agent desk</div>; }
  function Books() { return <div>Other home</div>; }
  const join = jest.fn(() => <div>Guest registration</div>);
  await show(
    <LakonApp name="Books" roles={['agent']} home="Books" roleHomes={[['agent', 'Desk']]}
      open={['Join']} guest={['Join']}
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Books', title: 'Books', component: Books },
        { name: 'Join', title: 'Join', component: join },
      ]}
    />,
  );
  expect(text()).toContain(active ? 'Agent desk' : 'Guest registration');
  if (active) {
    expect(join).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/desk');
  }
});

test.each([
  [360, true, false],
  [1280, true, false],
  [360, true, true],
  [1280, true, true],
  [360, false, false],
] as const)('detail link at %i, signed in %s, standalone %s keeps the right navigation', async (size, active, standalone) => {
  function Detail() { return <Screen><div>Access denied.</div></Screen>; }
  const width = jest.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(size);
  try {
    window.dispatchEvent(new Event('resize'));
    signedIn = active;
    window.history.replaceState(null, '', '/detail');
    await show(
      <LakonApp name="Library" roles={['agent', 'reader']} tabs={['Books', 'Desk', 'Reports']}
        tabRoles={{ Reports: ['reader'] }} labels={{ Books: 'Catalogue', Desk: 'My queue' }} open={['Detail']}
        screens={[
          { name: 'Books', title: 'Books', component: Books },
          { name: 'Desk', title: 'Desk', component: Desk },
          { name: 'Reports', title: 'Reports', component: Books },
          { name: 'Detail', title: 'Detail', component: Detail, standalone },
        ]}
      />,
    );
    expect(text()).toContain('Access denied.');
    const tabs = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].filter(tab => !tab.closest('[aria-hidden=true]'));
    expect(tabs.map(tab => tab.textContent)).toEqual(active && !standalone ? ['Catalogue', 'My queue'] : []);
    if (!active || standalone) return;
    if (size === 1280) {
      await press('Back');
      expect(window.location.pathname).toBe('/books');
    } else {
      await act(async () => tabs[1]!.click());
      await settle();
      expect(window.location.pathname).toBe('/desk');
      expect(document.querySelector('[aria-label="Available tabs"]')).toBeNull();
    }
  } finally {
    width.mockRestore();
    await act(async () => void window.dispatchEvent(new Event('resize')));
  }
});

test('opening a hidden tab by link keeps only the current role’s navigation available', async () => {
  function Private() { return <div>Access denied</div>; }
  signedIn = true;
  window.history.replaceState(null, '', '/private');
  await show(
    <LakonApp name="Library" roles={['agent', 'reader']} tabs={['Books', 'Desk', 'Private']}
      tabRoles={{ Private: ['reader'] }} labels={{ Books: 'Catalogue', Desk: 'My queue' }}
      screens={[
        { name: 'Books', title: 'Books', component: Books },
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Private', title: 'Private', component: Private },
      ]}
    />,
  );
  expect(text()).toContain('Access denied');
  expect(text()).not.toContain('Private');
  const bar = document.querySelector('[role="tablist"][aria-label="Available tabs"]');
  const tabs = [...(bar?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
  expect(tabs.map(t => t.textContent)).toEqual(['Catalogue', 'My queue']);
  await act(async () => tabs[1]!.click());
  await settle();
  expect(window.location.pathname).toBe('/desk');
  expect(text()).toContain('Agent queue');
});

test('a standalone sign-in page supplies its own public links once', async () => {
  function Links() {
    const nav = useNavigation<{ navigate(name: string): void }>();
    return <button onClick={() => nav.navigate('Shelf')}>Catalogue</button>;
  }
  function Shelf() { return <div>Public shelf</div>; }
  await show(
    <LakonApp name="Books" roles={['agent']} home="Desk" open={['Shelf', 'Links']} signInPage="Links"
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Shelf', title: 'Catalogue', component: Shelf },
        { name: 'Links', title: 'Links', component: Links, standalone: true },
      ]}
    />,
  );
  expect(text().match(/Catalogue/g)).toHaveLength(1);
  await type('Email', 'ann@example.com');
  await press('Send code');
  expect(named('Code')).toBeDefined();
  expect(text().match(/Catalogue/g)).toHaveLength(1);
  await press('Catalogue');
  expect(text()).toContain('Public shelf');
});

test('errors above puts a single validation or server refusal before the form', async () => {
  function Edit() {
    return (
      <FormBlock button="Save" firstOnly initial={{ title: '' }}
        rules={() => ({ title: [value => value ? undefined : 'Title required'] })}
        submit={async ({ title }) => {
          if (title === 'old') throw new ApiError('Already exists', 409, { title: 'Already exists' });
          throw new ApiError('Record closed', 409);
        }}>
        {form => <TextField label="Title" {...form.field('title')} />}
      </FormBlock>
    );
  }
  await show(<LakonApp name="Books" home="Edit" errorsAbove screens={[{ name: 'Edit', title: 'Edit', component: Edit }]} />);
  for (const [value, message] of [['', 'Title required'], ['old', 'Already exists'], ['closed', 'Record closed']] as const) {
    if (value) await type('Title', value);
    await press('Save');
    const alert = box.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(message);
    expect(alert!.compareDocumentPosition(named('Title')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(text().split(message)).toHaveLength(2);
    expect((named('Title') as HTMLInputElement).value).toBe(value);
  }
});

test('errors above puts the sign-in refusal before the username', async () => {
  await show(<LakonApp name="Books" roles={['agent']} passwords usernames errorsAbove home="Desk"
    screens={[{ name: 'Desk', title: 'Desk', component: Desk }]} />);
  await press('Sign in');
  const alert = box.querySelector('[role="alert"]');
  expect(alert?.textContent).toBeTruthy();
  expect(alert!.compareDocumentPosition(named('Username')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('a standalone sign-in header precedes credentials and keeps registration below them', async () => {
  function Header() { return <button>Working date</button>; }
  function Join() { return <button>Join now</button>; }
  await show(
    <LakonApp name="Books" roles={['agent']} home="Desk" open={['Header', 'Join']} signInPage="Header" inlineJoin="Join"
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Header', title: 'Welcome', component: Header, standalone: true },
        { name: 'Join', title: 'Registration', component: Join },
      ]}
    />,
  );
  expect(named('Working date').compareDocumentPosition(named('Email')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(named('Send code').compareDocumentPosition(named('Join now')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await type('Email', 'ann@example.com');
  await press('Send code');
  expect(named('Code')).toBeDefined();
  expect(named('Working date')).toBeUndefined();
  expect(named('Join now')).toBeUndefined();
});

test('a registration email label still signs in with a plain text username', async () => {
  await show(<LakonApp name="Books" roles={['agent']} passwords usernames emailLabel home="Desk" open={['Shelf']}
    screens={[{ name: 'Desk', title: 'Desk', component: Desk }, { name: 'Shelf', title: 'Shelf', component: Desk }]} />);
  expect(text()).toContain('Sign in with your email and password.');
  await press('Sign in');
  expect(text()).toContain('Enter your email');
  expect(named('Email me a code instead')).toBeUndefined();
  await type('Email', 'ann@example');
  await type('Password', 'fictional-example');
  await press('Sign in');
  expect(calls.filter(call => call.path === '/_signin/password')).toHaveLength(1);
  expect(signedIn).toBe(true);
});

test('exact username sign-in sends the original spelling and spaces', async () => {
  const fetch = globalThis.fetch;
  let sent: string | undefined;
  globalThis.fetch = (async (url, init) => {
    if (String(url).endsWith('/_signin/password')) {
      sent = JSON.parse(String(init?.body)).username;
      return { ok: false, status: 401, headers: new Headers(), text: async () => '{"error":"Sign-in failed"}' } as Response;
    }
    return fetch(url, init);
  }) as typeof fetch;
  await show(<LakonApp name="Books" roles={['agent']} passwords usernames="exact" home="Desk"
    screens={[{ name: 'Desk', title: 'Desk', component: Desk }]} />);
  await type('Username', ' Sky ');
  await type('Password', 'fictional-example');
  await press('Sign in');
  expect(sent).toBe(' Sky ');
  expect((named('Password') as HTMLInputElement).value).toBe('');
});

test('an inline exit replaces just its own automatic link until the code prompt', async () => {
  function Join() {
    const nav = useNavigation<{ navigate(name: string): void }>();
    return <button onClick={() => nav.navigate('Shelf')}>Browse</button>;
  }
  function Shelf() { return <div>Public shelf</div>; }
  await show(
    <LakonApp name="Books" roles={['agent']} home="Desk" open={['Shelf', 'Join', 'Help']}
      inlineJoin="Join" inlineLinks={['Shelf']}
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Shelf', title: 'Catalogue', component: Shelf },
        { name: 'Join', title: 'Register', component: Join },
        { name: 'Help', title: 'Help', component: Shelf },
      ]}
    />,
  );
  expect(text()).toContain('Browse');
  expect(text()).not.toContain('Catalogue');
  expect(text()).toContain('Help');
  await type('Email', 'ann@example.com');
  await press('Send code');
  expect(named('Code')).toBeDefined();
  expect(text()).not.toContain('Browse');
  expect(text()).toContain('Help');
  await press('Catalogue');
  expect(text()).toContain('Public shelf');
});

test('standalone inline registration supplies visitor exits until a code is requested', async () => {
  function Join() {
    const nav = useNavigation<{ navigate(name: string): void }>();
    return <><div>Register</div><button onClick={() => nav.navigate('Shelf')}>Catalogue</button></>;
  }
  function Shelf() { return <div>Public shelf</div>; }
  await show(
    <LakonApp name="Books" roles={['agent']} home="Desk" open={['Shelf', 'Join', 'Denied']} inlineJoin="Join"
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Shelf', title: 'Catalogue', component: Shelf },
        { name: 'Join', title: 'Register', component: Join, standalone: true },
        { name: 'Denied', title: 'Restricted', component: Shelf },
      ]}
    />,
  );
  expect(text().match(/Register/g)).toHaveLength(1);
  expect(text().match(/Catalogue/g)).toHaveLength(1);
  expect(text()).not.toContain('Restricted');
  await type('Email', 'ann@example.com');
  await press('Send code');
  expect(named('Code')).toBeDefined();
  expect(text().match(/Catalogue/g)).toHaveLength(1);
  await press('Catalogue');
  expect(text()).toContain('Public shelf');
});

for (const visitor of [true, false]) {
  test('empty login fields get their own message before any request, public links ' + visitor, async () => {
    await show(<LakonApp name="Books" roles={['agent']} passwords usernames signInBlank="Fill both." signInError="Try again."
      home="Desk" open={visitor ? ['Shelf'] : undefined}
      screens={[{ name: 'Desk', title: 'Desk', component: Desk }, { name: 'Shelf', title: 'Shelf', component: Desk }]} />);
    await type('Password', 'fictional-example');
    await press('Sign in');
    expect(text()).toContain('Fill both.');
    expect((named('Password') as HTMLInputElement).value).toBe('');
    await type('Username', 'Sky');
    expect(text()).not.toContain('Fill both.');
    await press('Sign in');
    expect(text()).toContain('Fill both.');
    expect(text()).not.toContain('Try again.');
    expect(calls.filter(call => call.path === '/_signin/password')).toHaveLength(0);
  });
}

test.each([true, false])('a guest page can use a separate signed-in refusal (signed in %s)', async (active) => {
  signedIn = active;
  window.history.replaceState(null, '', '/join');
  const join = jest.fn();
  function Join() { join(); return <div>Guest registration</div>; }
  function Refusal() { return <div>Access denied.</div>; }
  await show(
    <LakonApp name="Books" roles={['agent']} home="Desk" open={['Join', 'Refusal']} guest={['Join']}
      guestRedirects={[['Join', 'Refusal']]}
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Join', title: 'Join', component: Join },
        { name: 'Refusal', title: 'Refusal', component: Refusal, standalone: true },
      ]}
    />,
  );
  expect(text()).toContain(active ? 'Access denied.' : 'Guest registration');
  if (active) {
    expect(join).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/refusal');
    expect(text()).not.toContain('Sign out');
  }
});

test.each([360, 1280])('visitor tabs at %i link only public destinations and keep private pages closed', async size => {
  const width = jest.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(size);
  const secret = jest.fn(() => <div>Staff only</div>);
  function Shelf() { return <Screen><div>Public shelf</div></Screen>; }
  function Info() { return <Screen><div>Library info</div></Screen>; }
  try {
    window.dispatchEvent(new Event('resize'));
    window.history.replaceState(null, '', '/shelf');
    await show(
      <LakonApp name="Library" roles={['agent']} tabs={['Shelf', 'Desk']} open={['Shelf', 'Info', 'Entry']}
        visitorTabs={['Shelf', 'Info', 'Entry', 'Desk']} signInPage="Entry" labels={{ Shelf: 'Catalogue', Entry: 'Account' }}
        screens={[
          { name: 'Shelf', title: 'Shelf', component: Shelf },
          { name: 'Info', title: 'Help', component: Info },
          { name: 'Entry', title: 'Entry', component: Books },
          { name: 'Desk', title: 'Staff', component: secret },
        ]}
      />,
    );
    const visible = () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].filter(tab => !tab.closest('[aria-hidden=true]'));
    const select = async (i: number) => {
      await act(async () => visible()[i]!.click());
      await settle();
    };
    expect(visible().map(tab => tab.textContent)).toEqual(['Catalogue','Help','Account']);
    expect(visible()[0]?.getAttribute('aria-selected')).toBe('true');
    await select(1);
    expect(visible()[1]?.getAttribute('aria-selected')).toBe('true');
    expect(text()).toContain('Library info');
    await select(2);
    expect(named('Email')).toBeDefined();
    expect(visible().map(tab => tab.textContent)).toEqual(['Catalogue','Help','Account']);
    await select(0);
    expect(text()).toContain('Public shelf');
    expect(secret).not.toHaveBeenCalled();
  } finally {
    width.mockRestore();
    await act(async () => void window.dispatchEvent(new Event('resize')));
  }
});

test.each([true, false])('custom username labels on login with public links %s', async visitor => {
  await show(<LakonApp name="Books" roles={['agent']} passwords usernames="exact" signInLabels={['Handle', 'Enter']}
    home="Desk" open={visitor ? ['Shelf'] : undefined}
    screens={[{ name: 'Desk', title: 'Desk', component: Desk }, { name: 'Shelf', title: 'Shelf', component: Desk }]} />);
  expect(text()).not.toMatch(/username/i);
  expect(named('Username')).toBeUndefined();
  expect(named('Handle')).toBeDefined();
  await type('Password', 'fictional-example');
  await press('Enter');
  expect(text()).toContain('Enter your handle');
  expect((named('Password') as HTMLInputElement).value).toBe('');
  expect(calls.some(call => call.path === '/_signin/password')).toBe(false);
  await type('Handle', 'ann@example');
  await type('Password', 'fictional-example');
  await press('Enter');
  expect(calls.filter(call => call.path === '/_signin/password')).toHaveLength(1);
  expect(signedIn).toBe(true);
});

test.each([
  { size: 360, tabs: true }, { size: 1280, tabs: true },
  { size: 360, tabs: false }, { size: 1280, tabs: false },
])('a redirect destination stays out of sign-in links at $size with visitor tabs $tabs', async ({ size, tabs }) => {
  const width = jest.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(size);
  try {
    function Shelf() { return <div>Public shelf</div>; }
    function Refusal() { return <div>Access denied.</div>; }
    await show(
      <LakonApp name="Library" roles={['agent']} home="Desk" passwords usernames
        open={['Shelf', 'Join', 'Refusal', 'Help']} visitorTabs={tabs ? ['Shelf', 'Join'] : []}
        visitorHome="Refusal" guest={['Join']} guestRedirects={[['Join', 'Refusal']]}
        screens={[
          { name: 'Shelf', title: 'Shelf', component: Shelf },
          { name: 'Join', title: 'Register', component: Books },
          { name: 'Refusal', title: 'Forbidden page', component: Refusal },
          { name: 'Help', title: 'Support', component: Books },
          { name: 'Desk', title: 'Staff', component: Desk },
        ]}
      />,
    );
    expect(named('Username')).toBeDefined();
    expect(text()).toContain('Support');
    expect(text()).toContain('Shelf');
    expect(text()).toContain('Register');
    expect(text()).not.toContain('Forbidden page');
    expect(text()).not.toContain('Access denied.');
  } finally {
    width.mockRestore();
    await act(async () => void window.dispatchEvent(new Event('resize')));
  }
});

test.each([360, 1280])('a shared public refusal handles a signed-in unknown link at %i', async size => {
  const width = jest.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(size);
  const desk = jest.fn(() => <div>Private orders</div>);
  function Refusal() { return <div>Unknown address</div>; }
  try {
    signedIn = true;
    window.dispatchEvent(new Event('resize'));
    window.history.replaceState(null, '', '/unknown/123?account=secret');
    await show(
      <LakonApp name="Library" roles={['agent']} tabs={['Desk', 'Books']} open={['Refusal']} visitorHome="Refusal"
        screens={[
          { name: 'Desk', title: 'Desk', component: desk },
          { name: 'Books', title: 'Books', component: Books },
          { name: 'Refusal', title: 'Refusal', component: Refusal, standalone: true },
        ]}
      />,
    );
    expect(text()).toContain('Unknown address');
    expect(desk).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/refusal');
    expect(window.location.search).toBe('');
  } finally {
    width.mockRestore();
  }
});

test('a visible sign-in menu exit replaces only the matching automatic link while enabled', async () => {
  function Header() {
    const nav = useNavigation<{ navigate(name: string): void }>();
    const [mode, setMode] = useState(0);
    return <>
      {mode !== 2 && <ActionButton label="Browse" opens="Shelf" disabled={mode === 1} run={async () => nav.navigate('Shelf')} />}
      {mode === 3 && <ActionButton label="Other exit" opens="Shelf" run={async () => nav.navigate('Shelf')} />}
      <button onClick={() => setMode((mode + 1) % 4)}>Change menu</button>
    </>;
  }
  function Shelf() { return <div>Public shelf</div>; }
  await show(
    <LakonApp name="Books" roles={['agent']} home="Desk" open={['Shelf', 'Header', 'Help']} signInPage="Header"
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Shelf', title: 'Catalogue', component: Shelf },
        { name: 'Header', title: 'Welcome', component: Header },
        { name: 'Help', title: 'Help', component: Shelf },
      ]}
    />,
  );
  expect(named('Browse')).toBeDefined();
  expect(named('Catalogue')).toBeUndefined();
  expect(named('Help')).toBeDefined();
  await press('Change menu');
  expect(named('Catalogue')).toBeDefined();
  await press('Change menu');
  expect(named('Browse')).toBeUndefined();
  expect(named('Catalogue')).toBeDefined();
  await press('Change menu');
  expect(named('Other exit')).toBeDefined();
  expect(named('Catalogue')).toBeUndefined();
  await press('Change menu');
  expect(named('Other exit')).toBeUndefined();
  expect(named('Catalogue')).toBeUndefined();
  await type('Email', 'ann@example.com');
  await press('Send code');
  expect(named('Code')).toBeDefined();
  expect(named('Browse')).toBeUndefined();
  await press('Catalogue');
  expect(text()).toContain('Public shelf');
});

test.each([
  { start: 'Shelf', standalone: true, linked: false },
  { start: 'Shelf', standalone: false, linked: true },
  { start: 'Fallback', standalone: true, linked: true },
  { start: undefined, standalone: true, linked: true },
])('the automatic menu respects a separate standalone fallback ($start, $standalone)', async ({ start, standalone, linked }) => {
  function Page() {
    const nav = useNavigation<{ popToTop(): void; navigate(name: string): void }>();
    return <>
      <button onClick={() => nav.popToTop()}>Member entry</button>
      <button onClick={() => nav.navigate('Fallback')}>Explicit link</button>
    </>;
  }
  await show(
    <LakonApp name="Books" roles={['agent']} home="Desk" open={['Shelf', 'Fallback', 'Help']}
      visitorStart={start} visitorHome="Fallback"
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Shelf', title: 'Library', component: Page },
        { name: 'Fallback', title: 'Restricted', component: Page, standalone },
        { name: 'Help', title: 'Help', component: Page, standalone: true },
      ]}
    />,
  );
  if (start) await press('Member entry');
  expect(named('Help')).toBeDefined();
  expect(named('Library')).toBeDefined();
  expect(!!named('Restricted')).toBe(linked);
  await press('Library');
  await press('Explicit link');
  expect(window.location.pathname).toBe('/fallback');
});

test.each(['/desk', '/notice'])('visitor home distinguishes a redirect from an explicit fallback visit at %s', async path => {
  function Notice() {
    const nav = useNavigation<{ navigate(name: string): void }>();
    return <button onClick={() => nav.navigate('Shelf')}>Return</button>;
  }
  function Shelf() {
    const nav = useNavigation<{ popToTop(): void }>();
    return <Screen><SignedOutOnly><button onClick={() => nav.popToTop()}>Member entry</button></SignedOutOnly></Screen>;
  }
  const width = jest.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280);
  try {
    window.dispatchEvent(new Event('resize'));
    window.history.replaceState(null, '', path);
    await show(
      <LakonApp name="Books" roles={['agent']} home="Desk" open={['Shelf', 'Notice']} visitorStart="Shelf" visitorHome="Notice"
        screens={[
          { name: 'Desk', title: 'Desk', component: Desk },
          { name: 'Shelf', title: 'Library', component: Shelf },
          { name: 'Notice', title: 'Unavailable', component: Notice, standalone: true },
        ]}
      />,
    );
    expect(window.location.pathname + window.location.search).toBe('/notice');
    await press('Return');
    expect(named('Member entry')).toBeDefined();
    expect(!!named('Back')).toBe(path === '/notice');
    await press('Member entry');
    expect(named('Email')).toBeDefined();
  } finally {
    width.mockRestore();
    await act(async () => void window.dispatchEvent(new Event('resize')));
  }
});

test('a shared choice follows both tabs and resets on sign-out', async () => {
  function Plan() {
    const [day, setDay] = useSharedChoice<'early' | 'late'>('day', 'early');
    return <button onClick={() => setDay('late')}>Plan {day}</button>;
  }
  function Runs() {
    const [day, setDay] = useSharedChoice<'early' | 'late'>('day', 'early');
    return <>
      <button onClick={() => setDay('early')}>Runs {day}</button>
      <button onClick={() => void signOut()}>Leave</button>
    </>;
  }
  signedIn = true;
  await show(<LakonApp name="Trips" roles={['agent']} tabs={['Plan', 'Runs']}
    screens={[
      { name: 'Plan', title: 'Plan', component: Plan },
      { name: 'Runs', title: 'Runs', component: Runs },
    ]} />);
  await press('Plan early');
  await press('Runs');
  await press('Runs late');
  await press('Plan');
  await press('Plan early');
  await press('Runs');
  expect(named('Runs late')).toBeDefined();
  await press('Leave');
  await signIn();
  await press('Plan');
  expect(named('Plan early')).toBeDefined();
});

test.each([360, 1280])('a role-hidden private tab uses the shared standalone refusal before mounting at %i', async size => {
  const width = jest.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(size);
  const privateTab = jest.fn();
  function Orders() { privateTab(); return <div>Private orders</div>; }
  function Refusal() { return <div>Access denied.</div>; }
  try {
    signedIn = true;
    window.dispatchEvent(new Event('resize'));
    window.history.replaceState(null, '', '/orders?customer=secret');
    await show(
      <LakonApp name="Library" roles={['agent', 'reader']} tabs={['Desk', 'Books', 'Orders']}
        tabRoles={{ Orders: ['reader'] }} open={['Join', 'Denied']} visitorHome="Denied"
        guest={['Join']} guestRedirects={[['Join', 'Denied']]}
        screens={[
          { name: 'Desk', title: 'Desk', component: Desk },
          { name: 'Books', title: 'Books', component: Books },
          { name: 'Orders', title: 'Orders', component: Orders },
          { name: 'Join', title: 'Join', component: Books },
          { name: 'Denied', title: 'Denied', component: Refusal, standalone: true },
        ]}
      />,
    );
    expect(privateTab).not.toHaveBeenCalled();
    expect(text()).toContain('Access denied.');
    expect(document.querySelector('[role="tablist"]')).toBeNull();
    expect(window.location.pathname).toBe('/denied');
    expect(window.location.search).toBe('');
  } finally {
    width.mockRestore();
  }
});

test.each([true, false])('Back from a direct refusal reaches the appropriate home when signed in is %s', async active => {
  signedIn = active;
  function Refusal() {
    const back = useRefusalExit();
    return <button onClick={() => back()}>Return safely</button>;
  }
  window.history.replaceState(null, '', '/unavailable?customer=secret');
  await show(
    <LakonApp name="Library" roles={['agent']} tabs={['Desk', 'Books']}
      open={['Shelf', 'Denied']} visitorHome="Denied" visitorStart="Shelf"
      screens={[
        { name: 'Shelf', title: 'Shelf', component: Books },
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Books', title: 'Books', component: Books },
        { name: 'Denied', title: 'Denied', component: Refusal, standalone: true },
      ]}
    />,
  );
  expect(text()).not.toContain('Agent queue');
  await press('Return safely');
  expect(text()).toContain(active ? 'Agent queue' : 'Reader loans');
  expect(window.location.pathname).toBe(active ? '/desk' : '/shelf');
  expect(window.location.search).toBe('');
});

test.each([true, false])('a shared refusal opens the requested public tab when signed in is %s', async active => {
  signedIn = active;
  function Refusal() {
    const exit = useRefusalExit();
    return <button onClick={() => exit('Books')}>Public catalogue</button>;
  }
  window.history.replaceState(null, '', '/unavailable?customer=secret');
  await show(
    <LakonApp name="Library" roles={['agent']} tabs={['Desk', 'Books']}
      open={['Books', 'Denied']} visitorHome="Denied" visitorStart="Books"
      screens={[
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Books', title: 'Books', component: Books },
        { name: 'Denied', title: 'Denied', component: Refusal, standalone: true },
      ]}
    />,
  );
  await press('Public catalogue');
  expect(text()).toContain('Reader loans');
  expect(window.location.pathname).toBe('/books');
  expect(window.location.search).toBe('');
});

test.each([360, 1280].flatMap(size => [
  { visible: true, destination: 'News', header: false },
  { visible: false, destination: 'News', header: true },
  { visible: true, destination: 'Start', header: true },
].map(row => ({ ...row, size }))))('sign-out header at $size with exit tab visible=$visible destination=$destination', async ({ visible, destination, header, size }) => {
  const width = jest.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(size);
  function News() { return <Screen><div>Public notices</div></Screen>; }
  function Exit() { return <div>Confirm leaving</div>; }
  try {
    window.dispatchEvent(new Event('resize'));
    signedIn = true;
    window.history.replaceState(null, '', '/news');
    await show(
      <LakonApp name="Library" roles={['agent', 'reader']} tabs={['News', 'Desk', 'Exit']}
        open={['News', 'Start']} labels={{ Exit: 'Sign out' }}
        tabRoles={{ Exit: [visible ? 'agent' : 'reader'] }} signOutTabs={[['Exit', destination]]}
        screens={[
          { name: 'News', title: 'News', component: News },
          { name: 'Desk', title: 'Desk', component: Desk },
          { name: 'Start', title: 'Start', component: Books },
          { name: 'Exit', title: 'Exit', component: Exit },
        ]}
      />,
    );
    const buttons = [...document.querySelectorAll<HTMLElement>('[role="button"],button')];
    expect(buttons.some(button => button.textContent === 'Sign out')).toBe(header);
    if (!header) {
      await press('Sign out');
      expect(text()).toContain('Confirm leaving');
      expect(signedIn).toBe(true);
    }
  } finally {
    width.mockRestore();
    await act(async () => void window.dispatchEvent(new Event('resize')));
  }
});

function PublicLibrary() {
  function PublicShelf() {
    const nav = useNavigation<{ popToTop(): void }>();
    return <button onClick={() => nav.popToTop()}>Member login</button>;
  }
  function Denied() { return <div>Access denied.</div>; }
  return <LakonApp name="Library" roles={['agent']} home="Desk"
    open={['Shelf', 'Join', 'Denied']} guest={['Join']} guestRedirects={[['Join', 'Denied']]}
    visitorStart="Shelf" visitorHome="Denied"
    screens={[
      { name: 'Shelf', title: 'Shelf', component: PublicShelf },
      { name: 'Join', title: 'Join', component: Books },
      { name: 'Denied', title: 'Denied', component: Denied, standalone: true },
      { name: 'Desk', title: 'Desk', component: Desk },
    ]}
  />;
}

test('a separate public start and refusal give sign-in a distinct reloadable address', async () => {
  await show(<PublicLibrary />);
  expect(window.location.pathname).toBe('/shelf');
  await press('Member login');
  expect(named('Email')).toBeDefined();
  expect(window.location.pathname).toBe('/~signin');
  await signIn();
  expect(window.location.pathname).toBe('/desk');
  expect(text()).toContain('Agent queue');
});

test.each([true, false])('the saved login link respects the current session (signed in %s)', async active => {
  signedIn = active;
  window.history.replaceState(null, '', '/~signin?forgotten=secret');
  await show(<PublicLibrary />);
  if (active) {
    expect(text()).toContain('Access denied.');
    expect(text()).not.toContain('Agent queue');
    expect(window.location.pathname).toBe('/denied');
  } else {
    expect(named('Email')).toBeDefined();
    expect(window.location.pathname).toBe('/~signin');
  }
  expect(window.location.search).toBe('');
});

test('first error mode keeps a refusal without a field on the page until the next edit', async () => {
  function Edit() {
    return (
      <FormBlock button="Save" firstOnly initial={{ title: '' }} rules={() => ({})}
        submit={async ({ title }) => {
          if (title === 'old') throw new ApiError('Already exists', 409, { title: 'Already exists' });
          throw new ApiError('Record closed', 409);
        }}>
        {form => <TextField label="Title" {...form.field('title')} />}
      </FormBlock>
    );
  }
  await show(<LakonApp name="Books" home="Edit" screens={[{ name: 'Edit', title: 'Edit', component: Edit }]} />);
  await type('Title', 'closed');
  await press('Save');
  expect(box.querySelector('[role="alert"]')?.textContent).toBe('Record closed');
  expect(text().split('Record closed')).toHaveLength(2);
  expect((named('Title') as HTMLInputElement).value).toBe('closed');
  await type('Title', 'old');
  expect(text()).not.toContain('Record closed');
  await press('Save');
  expect(text().split('Already exists')).toHaveLength(2);
  expect(text()).not.toContain('Record closed');
});

test.each([360, 1280])('a fresh tab drops unsaved edits only on a tab switch at %i', async size => {
  const width = jest.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(size);
  function Stock() {
    const nav = useNavigation<{ navigate(name: string): void }>();
    const count = useQuery<number>('/book-count');
    const [opened] = useLoadedState(count.data !== undefined, () => count.data!);
    const [draft, setDraft] = useVisitState(0);
    if (opened === undefined) return null;
    return <>
      <div>Opened {opened}, draft {draft}</div>
      <button onClick={() => setDraft(1)}>Edit count</button>
      <button onClick={() => nav.navigate('Book')}>Read more</button>
      <FormBlock button="Save" initial={{ title: 'Edition ' + opened }} rules={() => ({})}
        submit={async () => {}}>
        {form => <TextField label="Title" {...form.field('title')} />}
      </FormBlock>
    </>;
  }
  function Book() {
    const nav = useNavigation<{ goBack(): void }>();
    return <button onClick={() => nav.goBack()}>Close book</button>;
  }
  try {
    signedIn = true;
    window.dispatchEvent(new Event('resize'));
    await show(<LakonApp name="Library" roles={['agent']} tabs={['Books', 'Desk']} freshTabs={['Books']}
      screens={[
        { name: 'Books', title: 'Books', component: Stock },
        { name: 'Desk', title: 'Desk', component: Desk },
        { name: 'Book', title: 'Book', component: Book },
      ]} />);
    await type('Title', 'Draft');
    await press('Edit count');
    await press('Read more');
    await press('Close book');
    expect(text()).toContain('Opened 5, draft 1');
    expect((named('Title') as HTMLInputElement).value).toBe('Draft');
    await press('Desk');
    bookCount = 9;
    await press('Books');
    expect(text()).toContain('Opened 9, draft 0');
    expect((named('Title') as HTMLInputElement).value).toBe('Edition 9');
  } finally {
    width.mockRestore();
    await act(async () => void window.dispatchEvent(new Event('resize')));
  }
});

test('an empty screen title keeps a tab label while letting its content supply the heading', async () => {
  signedIn = true;
  window.history.replaceState(null, '', '/books');
  const Shelf = () => <Screen><div>Today's selection</div></Screen>;
  await show(<LakonApp name="Library" roles={['agent']} tabs={['Books', 'Desk']} screens={[
    { name: 'Books', title: 'New books', hideTitle: true, component: Shelf },
    { name: 'Desk', title: 'Desk', component: Desk },
  ]} />);
  expect(text()).toContain("Today's selection");
  expect(text().match(/New books/g)).toHaveLength(1);
  expect(text()).toContain('Desk');
});
