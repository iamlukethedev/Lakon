// The page's script, run against just enough of a page to see where it leaves the focus.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';

import { CLIENT } from '../site/client.ts';

/** Chooses in a menu of a filter, after what `before` does, and says whether the new menu was given the focus. */
async function chosen(before: (on: Record<string, (event: object) => void>) => void, control: object = { options: [] }): Promise<boolean> {
  let focused = false;
  let replaced = () => {};
  const done = new Promise<void>((resolve) => (replaced = resolve));
  const listeners: Record<string, (event: object) => void> = {};
  const element = {
    prototype: {
      querySelector(this: any, selector: string) { return this.one?.[selector] ?? null; },
      querySelectorAll() { return []; },
      getAttribute(this: any, name: string) { return this[name] ?? null; },
      matches: () => true,
    },
  };
  const made = () => ({ ...control, id: 'f-t', value: 'b', focus: () => (focused = true), setSelectionRange() {}, getAttribute: () => null });
  const main = { replaceWith: () => setImmediate(replaced) };
  const page: Record<string, any> = {
    Element: element,
    Intl,
    URL,
    URLSearchParams,
    FormData: class { *[Symbol.iterator]() { yield ['t', 'b']; } },
    DOMParser: class { parseFromString() { return { title: 'T', body: { one: { main: {} } } }; } },
    fetch: async () => ({ ok: true, text: async () => '' }),
    matchMedia: () => ({ matches: false }),
    location: { pathname: '/', search: '', assign() {}, toString: () => 'http://site.test/' },
    history: { pushState() {} },
    document: { body: { one: { main } }, activeElement: made(), documentElement: { classList: { add() {} } }, getElementById: made },
    addEventListener: (type: string, listener: (event: object) => void) => (listeners[type] = listener),
    setTimeout,
    clearTimeout,
  };
  runInNewContext(CLIENT, page);
  before(page as never);
  listeners.input!({ target: { type: 'select-one', form: { action: '/' } } });
  await done;
  return focused;
}

describe('the focus after a choice redraws the page', () => {
  it('stays with a menu chosen by the keyboard, or with a mouse', async () => {
    assert.equal(await chosen(() => {}), true);
    assert.equal(await chosen((on) => on.onpointerdown!({ pointerType: 'mouse' })), true);
    assert.equal(await chosen((on) => (on.onpointerdown!({ pointerType: 'touch' }), on.onkeydown!({ key: 'Tab' }))), true);
  });

  it('is not put back on a menu chosen with a finger, which an iPhone would open again', async () => {
    assert.equal(await chosen((on) => on.onpointerdown!({ pointerType: 'touch' })), false);
  });

  it('is put back on a search box all the same', async () => {
    assert.equal(await chosen((on) => on.onpointerdown!({ pointerType: 'touch' }), { type: 'search' }), true);
  });
});

/** The page's handlers, over a page with two folded menus left open. */
function loaded() {
  const boxes = [{ checked: true }, { checked: true }];
  const element = { prototype: { querySelector: () => null, querySelectorAll: (selector: string) => (selector === '[class$=-toggle]' ? boxes : []), getAttribute: () => null } };
  const page: Record<string, any> = {
    Element: element,
    Intl,
    matchMedia: () => ({ matches: false }),
    location: { pathname: '/', search: '' },
    document: { body: {}, documentElement: { classList: { add() {} } } },
    addEventListener() {},
  };
  runInNewContext(CLIENT, page);
  return { boxes, page };
}

describe('a page that Back brings from the browser\'s memory', () => {
  it('has its folded menus shut', () => {
    const { boxes, page } = loaded();
    page.onpageshow({ persisted: true });
    assert.deepEqual(boxes.map((box) => box.checked), [false, false]);
  });
  it('leaves alone a menu opened while the page was still loading', () => {
    const { boxes, page } = loaded();
    page.onpageshow({ persisted: false });
    assert.deepEqual(boxes.map((box) => box.checked), [true, true]);
  });
});

describe('the movement from page to page that the browser skips', () => {
  it('is listened to on the way out and on the way in, so it is not an error', () => {
    const { page } = loaded();
    for (const name of ['onpageswap', 'onpagereveal']) {
      let caught: ((reason: unknown) => void) | undefined;
      page[name]({ viewTransition: { ready: { catch: (handler: (reason: unknown) => void) => (caught = handler) } } });
      assert.ok(caught, name);
      assert.doesNotThrow(() => page[name]({ viewTransition: null }));
    }
  });
});

describe('a key or a press', () => {
  // A handler set this way that answers \`false\` takes the key or the press away from the page.
  it('is left to do what it does', () => {
    const { page } = loaded();
    for (const pointerType of [undefined, 'mouse', 'touch']) {
      assert.notEqual(page.onkeydown({ pointerType }), false, `keydown ${pointerType}`);
      assert.notEqual(page.onpointerdown({ pointerType }), false, `pointerdown ${pointerType}`);
    }
  });
});
