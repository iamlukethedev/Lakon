// A whole page: what is in the head, the header and menu, the page's views inside `main`, and the footer.
import { DOCTYPE, el, join, type Child, type Html } from './html.ts';
import type { Memo, Sizes } from './markdown.ts';
import { drawAll, PAGE_CHARS, PAGE_ITEMS, type Answer, type Drawing, type Scalar, type Sending, type StateSpec, type Views } from './views.ts';

/** The page's own views, inside `main`. A page with no heading of its own gets its title, not seen. */
export function draw(views: Views, at: { path: string; title: string; spec: Record<string, StateSpec>; values: Record<string, Scalar>; sizes?: Sizes; memo?: Memo; warn?: (line: string) => void; lost?: (error: unknown) => Html | null; answer?: Answer }): { html: string; main: Html; aside: boolean; sends: Map<string, Sending> } {
  const drawing: Drawing = { path: at.path, spec: at.spec, values: at.values, sizes: at.sizes, memo: at.memo, warn: at.warn, lost: at.lost, room: { items: PAGE_ITEMS, chars: PAGE_CHARS }, answer: at.answer, sends: new Map(), level: 1, h1: false, images: 0, forms: 0, cover: null, grid: 0 };
  const inside = drawAll(views, drawing);
  const body = join(!drawing.h1 && el('h1', { class: 'hidden' }, at.title), inside);
  const main = drawing.aside ? join(drawing.aside, el('div', { class: 'body', id: 'content', tabindex: -1 }, body)) : body;
  return { html: String(main), main, aside: !!drawing.aside, sends: drawing.sends };
}

export type Head = {
  lang: string;
  name: string;
  title: string;
  about?: string;
  /** The address search engines should keep, in full. */
  canonical?: string;
  image?: string;
  feed?: boolean;
  /** Not found and the like: not to be kept by a search engine. */
  hide?: boolean;
  css: string;
  /** The heading face's main file, asked for with the page. */
  font?: string;
  js: string;
  icon: string;
  /** In dev mode, the script that reloads. */
  reload?: string;
};

export type Frame = { menu: readonly { label: string; href: string }[]; footer?: string; current: string; aside?: boolean };

/** `main` is what `draw` made, so it is HTML already; everything else is text. */
export function documentOf(head: Head, frame: Frame, main: Html | Child): string {
  const meta = (name: string, content: string | undefined, key = 'name') => (content ? el('meta', { [key]: name, content }) : null);
  const full = head.title && head.title !== head.name ? `${head.title} · ${head.name}` : head.name;
  const top = el(
    'head',
    null,
    el('meta', { charset: 'utf-8' }),
    el('meta', { name: 'viewport', content: 'width=device-width, initial-scale=1' }),
    el('title', null, full),
    meta('description', head.about),
    head.hide ? meta('robots', 'noindex') : null,
    head.canonical ? el('link', { rel: 'canonical', href: head.canonical }) : null,
    meta('og:title', head.title || head.name, 'property'),
    meta('og:description', head.about, 'property'),
    meta('og:type', 'website', 'property'),
    meta('og:site_name', head.name, 'property'),
    meta('og:url', head.canonical, 'property'),
    meta('og:image', head.image, 'property'),
    meta('twitter:card', head.image ? 'summary_large_image' : 'summary'),
    head.feed ? el('link', { rel: 'alternate', type: 'application/rss+xml', title: head.name, href: '/feed.xml' }) : null,
    el('link', { rel: 'icon', type: head.icon.endsWith('.png') ? 'image/png' : 'image/svg+xml', href: head.icon }),
    head.font ? el('link', { rel: 'preload', as: 'font', type: 'font/woff2', href: head.font, crossorigin: '' }) : null,
    el('link', { rel: 'stylesheet', href: head.css }),
    el('script', { src: head.js, defer: true }),
    head.reload ? el('script', { src: head.reload, defer: true }) : null,
  );
  // Within a page's own part of the site, the menu says which part.
  const within = (href: string) => (href === frame.current ? 'page' : href !== '/' && frame.current.startsWith(`${href}/`) ? 'true' : null);
  // Past about what a phone holds in one row, the links fold behind a button. A checkbox opens them: no script.
  const long = frame.menu.reduce((width, item) => width + [...item.label].length * 8 + 20, 0) > 350;
  const body = el(
    'body',
    null,
    el('a', { class: 'skip', href: frame.aside ? '#content' : '#main' }, 'Skip to content'),
    el(
      'header',
      { class: 'top' },
      el(
        'div',
        { class: 'wrap' },
        el('a', { class: 'brand', href: '/' }, el('img', { src: head.icon, alt: '', width: 28, height: 28 }), head.name),
        long ? el('input', { type: 'checkbox', id: 'menu-open', class: 'menu-toggle', autocomplete: 'off' }) : null,
        long ? el('label', { for: 'menu-open', class: 'menu-button' }, 'Menu') : null,
        frame.menu.length ? el('nav', { 'aria-label': 'Main' }, frame.menu.map((item) => el('a', { href: item.href, 'aria-current': within(item.href) }, item.label))) : null,
      ),
    ),
    el('main', { id: 'main', tabindex: -1 }, main),
    el('footer', null, el('div', { class: 'wrap' }, el('p', null, frame.footer ?? head.name), head.feed ? el('p', null, el('a', { href: '/feed.xml' }, 'RSS feed')) : null)),
  );
  return `${DOCTYPE}${el('html', { lang: head.lang }, top, body)}`;
}
