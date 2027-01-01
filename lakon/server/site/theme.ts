// The theme tokens a site is drawn from, and the one stylesheet made of them. `light`, `dark` and `shape` are
// the app's `Theme` (app/src/ui/theme.ts), so what `makeTheme` works out there is a `SiteTheme` as it is.

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export type Colors = {
  background: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
  /** The line round a box to type in. */
  input: string;
  /** Text and thin lines in the theme's colour. */
  primary: string;
  /** What a button is filled with, and the words on it. */
  fill: string;
  onFill: string;
  onPrimary: string;
  danger: string;
  onDanger: string;
  highlight: string;
  track: string;
  hover: string;
  tone: Record<Tone, { fg: string; bg: string }>;
};

export type Shape = {
  control: number;
  button: number;
  card: number;
  line: number;
  /** A `box-shadow`, on light surfaces only. */
  shadow: string | undefined;
};

export type SiteTheme = {
  light: Colors;
  dark: Colors;
  shape: Shape;
  /** Left out, the page follows the reader. */
  scheme?: 'light' | 'dark';
  spacing?: { xs: number; sm: number; md: number; lg: number; xl: number; xxl: number };
  radii?: { sm: number; md: number; pill: number };
  /** Sizes in pixels at the widest; headings shrink on small screens. */
  type?: { hero: number; title: number; section: number; heading: number; body: number; caption: number };
};

const SPACING = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };
const RADII = { sm: 8, md: 12, pill: 999 };
const TYPE = { hero: 68, title: 44, section: 28, heading: 19, body: 17, caption: 14 };

/** What the app's `makeTheme` gives for its default colour. */
export const DEFAULT_THEME: SiteTheme = {
  light: {
    background: '#f3f4f8',
    surface: '#ffffff',
    text: '#151923',
    muted: '#5e6578',
    border: '#dddfe7',
    input: '#858ca0',
    primary: '#2a55c9',
    onPrimary: '#ffffff',
    fill: '#2a55c9',
    onFill: '#ffffff',
    danger: '#b91c1c',
    onDanger: '#ffffff',
    highlight: '#e6ebfa',
    track: '#e9ebf0',
    hover: '#f7f8fb',
    tone: { neutral: { fg: '#3a4150', bg: '#eceef2' }, info: { fg: '#1e40af', bg: '#e3edfd' }, success: { fg: '#14633a', bg: '#def7e6' }, warning: { fg: '#8a3b0b', bg: '#fdf0cc' }, danger: { fg: '#a11b1b', bg: '#fde6e6' } },
  },
  dark: {
    background: '#0d0f13',
    surface: '#181a1f',
    text: '#f0f0f2',
    muted: '#a9adb7',
    border: '#31343d',
    input: '#616775',
    primary: '#708ee1',
    onPrimary: '#0a101f',
    fill: '#708ee1',
    onFill: '#0a101f',
    danger: '#fca5a5',
    onDanger: '#450a0a',
    highlight: '#1b2646',
    track: '#25282f',
    hover: '#1f2228',
    tone: { neutral: { fg: '#dfe3ea', bg: '#2d3340' }, info: { fg: '#bfdbfe', bg: '#1b2f66' }, success: { fg: '#a7f0c2', bg: '#11422a' }, warning: { fg: '#fbdc85', bg: '#4d3008' }, danger: { fg: '#ffc2c2', bg: '#571a1d' } },
  },
  shape: { control: 10, button: 10, card: 14, line: 1, shadow: '0px 1px 2px rgba(16, 24, 40, 0.06), 0px 6px 20px rgba(16, 24, 40, 0.05)' },
};

const colour = (value: string): string => {
  if (!/^(#[0-9a-fA-F]{3,8}|(rgb|hsl)a?\([0-9 ,.%/]+\))$/.test(value)) throw new Error(`Not a colour: ${JSON.stringify(value)}`);
  return value;
};
const size = (value: number): string => {
  if (!Number.isFinite(value) || value < 0 || value > 2000) throw new Error(`Not a size: ${value}`);
  return `${value}px`;
};

function palette(colors: Colors, shadow: string): string {
  const { tone, ...rest } = colors;
  const all = Object.entries(rest).map(([name, value]) => `--${name}:${colour(value)}`);
  for (const [name, { fg, bg }] of Object.entries(tone)) all.push(`--${name}-fg:${colour(fg)}`, `--${name}-bg:${colour(bg)}`);
  return `${all.join(';')};--shadow:${shadow}`;
}

/** A face for headings, as `fonts.ts` has it, at the addresses it is served from. */
export type Heading = { family: string; fallback: { size: number; ascent: number; descent: number }; files: readonly { range: string; url: string }[] };

const SYSTEM = 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif';

/** Until the face arrives a system one stands where it will, sized to it, so that nothing moves. */
function faces(heading: Heading | undefined): string {
  if (!heading) return `:root{--heading:${SYSTEM}}`;
  const { family, fallback, files } = heading;
  return [
    ...files.map(({ range, url }) => `@font-face{font-family:"${family}";src:url(${url}) format("woff2");font-weight:300 700;font-display:swap;unicode-range:${range}}`),
    `@font-face{font-family:"${family} fallback";src:local("Arial Bold"),local("Arial-BoldMT"),local("Liberation Sans Bold");font-weight:300 700;size-adjust:${fallback.size}%;ascent-override:${fallback.ascent}%;descent-override:${fallback.descent}%;line-gap-override:0%}`,
    `:root{--heading:"${family}","${family} fallback",${SYSTEM}}`,
  ].join('\n');
}

function variables(theme: SiteTheme): string {
  const { shape, scheme } = theme;
  if (shape.shadow && !/^[a-zA-Z0-9 ,.()#%-]*$/.test(shape.shadow)) throw new Error('Not a shadow');
  const light = `color-scheme:light;${palette(theme.light, shape.shadow ?? 'none')};--line:${size(shape.line)}`;
  // A shadow does not show on a dark page, so the line round a card does its work there.
  const dark = `color-scheme:dark;${palette(theme.dark, 'none')};--line:1px`;
  const sizes = [
    ...Object.entries(theme.spacing ?? SPACING).map(([k, v]) => `--space-${k}:${size(v)}`),
    ...Object.entries(theme.radii ?? RADII).map(([k, v]) => `--radius-${k}:${size(v)}`),
    ...Object.entries(theme.type ?? TYPE).map(([k, v]) => `--size-${k}:${size(v)}`),
    `--control:${size(shape.control)}`, `--button:${size(shape.button)}`, `--card:${size(shape.card)}`,
  ].join(';');
  if (scheme) return `:root{${scheme === 'dark' ? dark : light};${sizes}}`;
  return `:root{${light};${sizes}}@media (prefers-color-scheme:dark){:root{${dark}}}`;
}

const BASE = `
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%;scroll-padding-top:120px}
body{margin:0;background:var(--background);color:var(--text);font:400 var(--size-body)/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow-wrap:break-word;min-height:100vh;display:flex;flex-direction:column;overflow-x:clip}
h1,h2,h3,h4,h5,h6,p,ul,ol,figure,dl,dd,blockquote,pre{margin:0;padding:0}
ul,ol{list-style:none}
h1,h2,h3,h4,h5,h6{font-family:var(--heading);line-height:1.2;letter-spacing:-.005em;text-wrap:balance;font-weight:600}
p{text-wrap:pretty}
a{color:var(--primary);text-underline-offset:.18em;text-decoration-thickness:1px}
a:hover{text-decoration-thickness:2px}
img{max-width:100%;height:auto;display:block}
:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
.hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.skip{position:absolute;left:var(--space-lg);top:-100px;z-index:30;background:var(--surface);padding:var(--space-sm) var(--space-lg);border-radius:var(--radius-sm);border:1px solid var(--border)}
.skip:focus{top:var(--space-sm)}
.wrap,main{width:100%;max-width:1160px;margin:0 auto;padding-inline:clamp(16px,4vw,40px)}
.top{position:sticky;top:0;z-index:20;background:color-mix(in srgb,var(--background) 82%,transparent);-webkit-backdrop-filter:blur(14px) saturate(1.6);backdrop-filter:blur(14px) saturate(1.6);border-bottom:1px solid var(--border)}
.top .wrap{display:flex;align-items:center;justify-content:space-between;gap:var(--space-xl);min-height:64px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:10px;font-family:var(--heading);font-weight:600;font-size:19px;color:var(--text);text-decoration:none;min-height:44px}
.brand img{width:28px;height:28px;object-fit:contain}
.top nav{display:flex;flex-wrap:wrap;gap:var(--space-xs)}
.menu-toggle{position:absolute;opacity:0;width:1px;height:1px}
.menu-button{display:none}
.top nav a{display:flex;align-items:center;min-height:40px;padding:0 var(--space-md);border-radius:var(--button);color:var(--muted);text-decoration:none;font-weight:500;font-size:15px;white-space:nowrap}
.top nav a:hover{color:var(--text);background:var(--hover)}
.top nav a[aria-current]{color:var(--text);background:var(--highlight)}
main{flex:1;display:flex;flex-direction:column;gap:var(--space-xl);padding-top:clamp(24px,4vw,48px);padding-bottom:clamp(64px,9vw,112px)}
main>*{margin-block:0}
footer{border-top:1px solid var(--border);padding-block:var(--space-xxl);color:var(--muted);font-size:var(--size-caption)}
footer .wrap{display:flex;gap:var(--space-lg);justify-content:space-between;flex-wrap:wrap}
footer a{color:inherit;text-decoration:none}
footer a:hover{text-decoration:underline}
h1{font-size:clamp(32px,5vw,var(--size-title));letter-spacing:-.015em;max-width:15em;line-height:1.1}
.t-section{font-size:clamp(22px,3vw,var(--size-section));letter-spacing:-.01em}
.t-title{font-size:clamp(32px,5vw,var(--size-title))}
h2.t-title{font-size:var(--size-section)}
.t-heading{font-size:var(--size-heading);line-height:1.35;letter-spacing:0}
.t-small{font-size:var(--size-caption)}
.t-bold{font-weight:650}
h1,.t-title{font-weight:700}
.card{font-size:15px;line-height:1.5}
.card .prose{font-size:15px;line-height:1.5}
.muted{color:var(--muted)}
.success{color:var(--success-fg)}
.warning{color:var(--warning-fg)}
.danger{color:var(--danger)}
.spread{display:flex;justify-content:space-between;gap:var(--space-md);flex:1}
.hero{position:relative;padding:clamp(28px,6vw,72px);border-radius:calc(var(--card) * 1.6);border:1px solid var(--border);overflow:hidden;background:radial-gradient(120% 140% at 100% 0,color-mix(in srgb,var(--primary) 17%,transparent),transparent 62%),var(--surface)}
.hero::after{content:"";position:absolute;inset:0;pointer-events:none;background-image:radial-gradient(color-mix(in srgb,var(--text) 14%,transparent) 1px,transparent 1.5px);background-size:22px 22px;-webkit-mask-image:linear-gradient(240deg,#000,transparent 48%);mask-image:linear-gradient(240deg,#000,transparent 48%)}
.hero>*{position:relative;z-index:1}
.hero h1{font-size:clamp(38px,7.2vw,var(--size-hero));letter-spacing:-.022em;line-height:1.08;max-width:10em}
.hero h2{font-size:var(--size-title)}
.lead{font-size:clamp(17px,2vw,21px);color:var(--muted);max-width:50ch;margin-top:var(--space-lg)}
.hero .row:not(.tags){margin-top:var(--space-xxl)}
.row{display:flex;flex-wrap:wrap;align-items:center;gap:var(--space-md)}
.row>.badge{align-self:center}
.flow{display:flex;flex-wrap:wrap;gap:var(--space-sm)}
.column{display:flex;flex-direction:column;gap:var(--space-md);min-width:0}
.section{display:flex;flex-direction:column;gap:var(--space-xl);margin-top:clamp(24px,4vw,44px)}
.section-head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:var(--space-sm) var(--space-xl)}
.section-head p{margin-top:var(--space-xs);max-width:60ch}
.clamp{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;line-clamp:var(--lines);-webkit-line-clamp:var(--lines)}
.c1{--lines:1}.c2{--lines:2}.c3{--lines:3}.c4{--lines:4}.c5{--lines:5}.c6{--lines:6}
.hero-text{display:flex;flex-direction:column;align-items:flex-start;min-width:0}
.hero-art .picture{margin:0}
.hero .tags{margin:0 0 var(--space-lg);gap:var(--space-sm)}
.hero .search{margin-top:var(--space-xl)}
.stats{display:flex;flex-wrap:wrap;gap:var(--space-md) clamp(24px,5vw,56px);margin-top:var(--space-xxl);padding-top:var(--space-xl);border-top:1px solid var(--border);align-self:stretch}
.stats .stat{background:none;border:0;padding:0}
@media (min-width:900px){.hero.split{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);align-items:center;gap:clamp(24px,4vw,56px)}}
.hero.split .hero-art{margin-top:var(--space-xl)}
@media (min-width:900px){.hero.split .hero-art{margin-top:0}}
.hero.centred{text-align:center;background:radial-gradient(80% 90% at 50% 0,color-mix(in srgb,var(--primary) 20%,transparent),transparent 70%),var(--surface)}
.hero.centred::after{-webkit-mask-image:linear-gradient(180deg,#000,transparent 55%);mask-image:linear-gradient(180deg,#000,transparent 55%)}
.hero.centred .hero-text{align-items:center}
.hero.centred :is(h1,h2,.lead){margin-inline:auto}
.hero.centred .row,.hero.centred .stats{justify-content:center}
.hero.centred .search{text-align:left}
.hero.centred .hero-art{display:flex;justify-content:center;margin:0 auto var(--space-xl);max-width:520px}
.hero.centred .picture.small{width:96px;height:96px;object-fit:cover}
.row>.picture.round.small{width:40px;height:40px;flex:none}
.row>.picture.small:not(.round){width:80px}
.pager{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:var(--space-lg);margin-top:var(--space-xxl)}
.prose+.pager{max-width:68ch;font-size:clamp(17px,1.4vw,18px)}
.prose+.pager a{font-size:16px}
.pager a{display:block;padding:var(--space-lg) var(--space-xl);border:1px solid var(--border);border-radius:var(--card);background:var(--surface);text-decoration:none;color:var(--text);font-weight:650}
.pager a:hover{border-color:var(--primary)}
.pager span{display:block;font-size:var(--size-caption);font-weight:500;color:var(--muted)}
.pager .next{text-align:right}
.filters{display:flex;flex-wrap:wrap;align-items:flex-end;gap:var(--space-md)}
.find{display:flex;flex:1 1 240px;position:relative;align-items:center}
.find>.icon{position:absolute;left:16px;color:var(--muted);pointer-events:none}
.find input[type=search]{padding-left:44px}
.pick{display:flex;flex-direction:column;gap:2px;flex:0 1 170px;font-size:13px;font-weight:600;color:var(--muted)}
.pick select{font-weight:400}
.filters>.chip{min-height:48px}
.card .list .link{font-weight:400}
.filters .button{min-height:48px}
.js .filters .button{display:none}
.more{display:flex;flex-direction:column;align-items:flex-start;gap:var(--space-sm)}
.more[open]{flex-basis:100%}
.more summary{list-style:none;color:var(--muted)}
.more summary::-webkit-details-marker{display:none}
.more summary::after{content:"+";margin-left:2px}
.more[open] summary::after{content:"\\2212"}
.grid{--gap:clamp(14px,2.2vw,24px);display:grid;gap:var(--gap);grid-template-columns:repeat(var(--across,1),minmax(0,1fr))}
.g1{--across:1}.g2{--across:2}.g3{--across:3}.g4{--across:4}
.grid>*{min-width:0}
.grid>li{display:flex;flex-direction:column;position:relative}
/* Three in a row while each has 220px, so that two and one is not seen where three fit. */
.grid.g3:not(:has(.stat)){grid-template-columns:repeat(auto-fill,minmax(max(min(220px,100%),(100% - 2 * var(--gap))/3),1fr))}
@media (max-width:940px){.g4{--across:2}
.find{flex-basis:100%}}
@media (max-width:620px){.g2,.g3,.g4{--across:1}
.g3:has(>.stat){--across:3}.g4:has(>.stat){--across:2}
.g3>.stat{padding:var(--space-md)}
.g3>.stat dd{font-size:26px}}
.card{display:flex;flex-direction:column;align-items:flex-start;gap:var(--space-sm);flex:1;padding:var(--space-xl);background:var(--surface);border:var(--line) solid var(--border);border-radius:var(--card);box-shadow:var(--shadow);overflow:hidden}
.card>.picture:not(.round):not(.small):first-child{width:calc(100% + var(--space-xl) * 2);max-width:none;margin:calc(var(--space-xl) * -1) calc(var(--space-xl) * -1) var(--space-sm);border-radius:0}
.card>.row{align-self:stretch;flex:none}
.card>.row:last-child{margin-top:auto;padding-top:var(--space-sm)}
.card .list,.card .grid{align-self:stretch}
.card .grid{gap:var(--space-xs) var(--space-lg)}
.card .list>li{padding-block:3px;border:0}
.card>.act,.card>.form{margin-top:auto}
.linked{position:relative}
.cover{color:inherit;text-decoration:none}
.cover::after{content:"";position:absolute;inset:0;z-index:1;border-radius:var(--card)}
.cover:focus-visible{outline:0;text-decoration:underline 2px var(--primary)}
.cover:focus-visible::after{outline:2px solid var(--primary);outline-offset:-2px}
.linked :is(button,input,select,a:not(.cover),.act){position:relative;z-index:2}
.linked:hover .card{border-color:color-mix(in srgb,var(--primary) 50%,var(--border))}
.list>li{position:relative;padding-block:var(--space-lg);border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:var(--space-xs)}
.list>li:first-child{border-top:1px solid var(--border)}
.list>li:has(>.card){border:0;padding-block:var(--space-sm)}
.list>li.linked:not(:has(>.card)){padding-inline:var(--space-md)}
.list>li:not(:has(>.card)) .cover::after{border-radius:var(--radius-sm)}
.list>li.linked:not(:has(>.card)):hover{background:var(--hover)}
.numbered{counter-reset:item}
.numbered>li{counter-increment:item}
.numbered>li::before{content:counter(item);font-variant-numeric:tabular-nums;font-family:var(--heading);font-weight:600;color:var(--primary)}
.list.numbered>li,.list.numbered>li.linked:not(:has(>.card)){padding-left:3.75rem}
.list.numbered>li::before{position:absolute;left:var(--space-md);width:2rem;top:calc(50% - .8em);font-size:24px;line-height:1.6;text-align:center}
.card .list.numbered>li{padding-left:2rem}
.card .list.numbered>li::before{left:0;width:1.5rem;font-size:inherit;top:3px;text-align:left}
@media (max-width:620px){.list.numbered>li,.list.numbered>li.linked:not(:has(>.card)){padding-left:2.25rem}
.list.numbered>li::before{left:0;top:var(--space-lg);width:1.6rem;font-size:19px;line-height:1.4;text-align:left}
.list.numbered>li .row:has(>:nth-child(2):last-child){flex-wrap:nowrap}
.list.numbered>li .row:has(>:nth-child(2):last-child)>:first-child{flex:1 1 0;min-width:0}}
.grid.numbered>li::before{font-size:20px;margin-bottom:var(--space-xs)}
.grid.numbered>li:has(.picture)::before{position:absolute;top:10px;left:10px;z-index:1;background:var(--surface);border-radius:var(--radius-pill);min-width:32px;height:32px;display:grid;place-items:center;border:1px solid var(--border);font-size:15px}
.empty{color:var(--muted);padding:var(--space-xxl);text-align:center;border:1px dashed var(--border);border-radius:var(--card)}
.badge{display:inline-block;font-size:12.5px;line-height:1.5;font-weight:600;padding:2px 10px;border:1px solid transparent;border-radius:var(--radius-pill);background:var(--highlight);color:var(--primary);align-self:flex-start}
.badge.success{background:var(--success-bg);color:var(--success-fg)}
.badge.warning{background:var(--warning-bg);color:var(--warning-fg)}
.badge.danger{background:var(--danger-bg);color:var(--danger-fg)}
.badge.muted{background:transparent;border-color:var(--border);color:var(--muted)}
.stat{display:flex;flex-direction:column-reverse;justify-content:flex-end;padding:var(--space-lg) var(--space-xl);border-left:3px solid var(--primary);background:var(--surface);border-radius:var(--radius-sm)}
.stat dt{color:var(--muted);font-size:var(--size-caption)}
.stat dd{font-family:var(--heading);font-size:32px;font-weight:600;line-height:1.2;font-variant-numeric:tabular-nums}
.bars{display:flex;flex-direction:column;gap:var(--space-md)}
.bars li{display:grid;grid-template-columns:minmax(80px,9rem) 1fr auto;align-items:center;gap:var(--space-md);font-size:var(--size-caption)}
.bar{background:var(--track);border-radius:4px;display:block}
.bar rect{fill:var(--primary)}
.progress.danger rect{fill:var(--danger-fg)}.progress.success rect{fill:var(--success-fg)}.progress.warning rect{fill:var(--warning-fg)}.progress.muted rect{fill:var(--muted)}
.picture{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:var(--card);background:var(--track)}
.picture.wide{aspect-ratio:16/9}
.picture.square{aspect-ratio:1}
.picture.blank{display:block}
.picture.blank.small:not(.round){background:var(--track)}
/* A wide picture straight on a page leaves room for what is under it. */
main>.picture.wide{max-height:min(420px,50vh)}
.picture.round{aspect-ratio:1;border-radius:50%;max-width:160px}
.picture.small{max-width:180px}
.picture.small:not(.round){background:none}
.icon{flex:none;width:1.2em;height:1.2em;vertical-align:-.2em}
.button{display:inline-flex;align-items:center;justify-content:center;gap:var(--space-sm);min-height:44px;padding:0 var(--space-xl);border-radius:var(--button);border:1px solid var(--fill);background:var(--fill);color:var(--onFill);font-family:inherit;font-weight:600;font-size:15px;line-height:1;text-decoration:none;cursor:pointer}
.button:hover{filter:brightness(1.1);text-decoration:none}
.button.danger{background:var(--danger);border-color:var(--danger);color:var(--onDanger)}
.button:disabled{opacity:.5;cursor:default;filter:none}
.card .button{min-height:40px;padding-inline:var(--space-lg);background:transparent;color:var(--primary);border-color:var(--border)}
.card .button:hover{background:var(--highlight)}
.hero a.button~a.button{background:var(--surface);color:var(--text);border-color:var(--border)}
.act{display:inline-flex;align-items:center;flex-wrap:wrap;gap:var(--space-sm)}
.link{display:inline-flex;align-items:center;gap:6px;font-weight:550;min-height:32px;text-decoration:none}
.link:hover{text-decoration:underline}
.chips{display:flex;flex-wrap:wrap;gap:var(--space-sm)}
.chips-label{align-self:center;margin-right:var(--space-xs);font-size:14px;font-weight:600;color:var(--muted)}
.chip{display:inline-flex;align-items:center;gap:6px;min-height:40px;padding:0 var(--space-lg);border-radius:var(--radius-pill);border:1px solid var(--border);background:var(--surface);color:var(--text);text-decoration:none;font-size:15px;font-weight:500;cursor:pointer}
.chip:hover{border-color:var(--primary);text-decoration:none}
.chip[aria-current],.chip:has(:checked){background:var(--text);border-color:var(--text);color:var(--background)}
.chip:has(:focus-visible){outline:2px solid var(--primary);outline-offset:2px}
.chip input{position:absolute;opacity:0;width:1px;height:1px}
.search{display:flex;gap:var(--space-sm);align-items:center;position:relative;max-width:640px;width:100%}
.search>.icon{position:absolute;left:16px;color:var(--muted);pointer-events:none}
select:not([multiple]){appearance:none;padding-right:38px;background-image:linear-gradient(45deg,#0000 40%,var(--muted) 40% 60%,#0000 60%),linear-gradient(135deg,#0000 40%,var(--muted) 40% 60%,#0000 60%);background-size:6px 6px;background-repeat:no-repeat;background-position:calc(100% - 20px) 50%,calc(100% - 14px) 50%}
.card>.icon:first-child{width:28px;height:28px;color:var(--primary);margin-bottom:var(--space-xs)}
input:not([type=checkbox],[type=radio],[type=hidden]),select,textarea{font:inherit;font-size:16px;color:var(--text);background:var(--surface);border:1px solid var(--input);border-radius:var(--control);min-height:48px;padding:10px 14px;width:100%}
.search input{padding-left:44px;flex:1;min-width:0}
textarea{resize:vertical}
input[aria-invalid],select[aria-invalid],textarea[aria-invalid]{border-color:var(--danger)}
input[type=checkbox]{width:22px;height:22px;accent-color:var(--primary);margin:0}
.form{display:flex;flex-direction:column;gap:var(--space-lg);max-width:520px;width:100%;align-self:flex-start}
.field{display:flex;flex-direction:column;gap:6px;border:0;margin:0;padding:0;font-size:15px;font-weight:600}
.field input,.field select,.field textarea,.field .muted,.field .chip{font-weight:400}
.field legend{padding:0;margin-bottom:6px}
.check{flex-direction:row;flex-wrap:wrap;align-items:center;gap:var(--space-sm)}
.error{color:var(--danger);font-size:var(--size-caption);font-weight:500}
.error:empty,.said:empty{display:none}
.said{font-weight:600;font-size:15px}
.note{font-size:var(--size-caption);color:var(--muted)}
.quote{border-left:3px solid var(--primary);padding-left:var(--space-xl);max-width:60ch;margin-block:clamp(20px,4vw,40px) 0}
.quote blockquote{font-size:clamp(20px,2.6vw,26px);line-height:1.4;letter-spacing:-.015em}
.quote figcaption{color:var(--muted);margin-top:var(--space-sm);font-size:var(--size-caption)}
pre{overflow-x:auto;background:var(--track);border-radius:var(--radius-md);padding:var(--space-lg);font-size:14px;line-height:1.6}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em}
:not(pre)>code{background:var(--track);padding:2px 6px;border-radius:5px}
pre code{font-size:1em}
.prose{max-width:68ch;font-size:clamp(17px,1.4vw,18px);line-height:1.75;min-width:0}
.prose>*+*{margin-top:1.15em}
.prose h2{font-size:clamp(22px,3vw,28px);margin-top:2.2em}
.prose h3{font-size:21px;margin-top:1.8em}
.prose h4,.prose h5,.prose h6{font-size:18px;margin-top:1.6em}
.prose>:first-child{margin-top:0}
*+.prose>h2:first-child{margin-top:var(--space-xl)}
.prose ul{list-style:disc;padding-left:1.4em}
.prose ol{list-style:decimal;padding-left:1.4em}
.prose li+li{margin-top:.4em}
.prose li::marker{color:var(--primary);font-weight:700}
.prose blockquote{border-left:3px solid var(--primary);padding:var(--space-md) var(--space-xl);background:var(--highlight);border-radius:0 var(--radius-md) var(--radius-md) 0}
.prose blockquote>*+*{margin-top:.8em}
.prose img{border-radius:var(--card)}
.prose hr{border:0;border-top:1px solid var(--border);margin-block:2.4em}
.table{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:15px}
th,td{text-align:left;padding:10px 14px;border-bottom:1px solid var(--border);vertical-align:top}
th{font-weight:650;border-bottom-width:2px}
.right{text-align:right}.center{text-align:center}
.contents{font-size:15px;border:1px solid var(--border);border-radius:var(--card);padding:var(--space-lg) var(--space-xl);background:var(--surface)}
.contents p{font-family:var(--heading);font-weight:600;margin-bottom:var(--space-sm)}
.contents a{display:block;padding:5px 0;color:var(--muted);text-decoration:none;line-height:1.4}
.contents a:hover{color:var(--primary)}
.contents .sub{padding-left:var(--space-lg)}
@media (min-width:1000px){
main:has(>.contents){display:grid;grid-template-columns:minmax(0,1fr) 260px;column-gap:64px;row-gap:0;align-content:start}
main:has(>.contents)>*{grid-column:1}
main:has(>.contents)>*+*{margin-top:var(--space-xl)}
main:has(>.contents)>.section{margin-top:clamp(24px,4vw,44px)}
main:has(>.contents)>.contents{grid-column:2;grid-row:1/span 40;align-self:start;position:sticky;top:96px;margin:0;border:0;border-left:1px solid var(--border);border-radius:0;background:none;padding:0 0 0 var(--space-xl);max-height:calc(100vh - 120px);overflow:auto}
}
/* The aside: folded above the content on a narrow screen, at its side on a wide one. */
body:has(.aside) .wrap,main:has(>.aside){max-width:1360px}
.body{display:flex;flex-direction:column;gap:var(--space-xl);min-width:0}
.body>*{margin-block:0}
.body>.picture.wide{max-height:min(420px,50vh)}
.aside{min-width:0;font-size:15px;line-height:1.45}
.aside-toggle{position:absolute;opacity:0;width:1px;height:1px}
.aside-title{display:flex;align-items:center;justify-content:space-between;gap:var(--space-md);min-height:48px;padding:0 var(--space-lg);border:1px solid var(--border);border-radius:var(--control);background:var(--surface);font-weight:700;cursor:pointer}
.aside-title::after{content:"+";font-size:20px;color:var(--muted)}
.aside-toggle:checked+.aside-title::after{content:"\\2212"}
.aside-toggle:focus-visible+.aside-title{outline:2px solid var(--primary);outline-offset:2px}
.fold{display:none;position:relative;padding:var(--space-md) 2px}
.aside-toggle:checked~.fold{display:block}
.fold>*+*{margin-top:var(--space-md)}
.aside .t-title{font-size:19px}
.aside .section{margin-top:var(--space-xl);gap:var(--space-xs)}
.aside .section:first-child{margin-top:0}
.aside .t-section,.aside p.t-bold,.aside li:not(.linked)>p:not(:only-child,:has(a)){font-family:var(--heading);font-size:14.5px;font-weight:600;letter-spacing:0;text-transform:none;color:var(--text);padding:0 var(--space-md) var(--space-xs)}
.aside li:not(.linked)>p:not(:only-child,:has(a)),.aside li>p.t-bold{padding-top:var(--space-lg)}
.aside li:first-child>p:first-child{padding-top:0}
.aside .list>li,.aside .list>li:first-child{border:0;padding:0;gap:0}
.aside .list>li:has(ul){padding-top:var(--space-lg)}
.aside .list>li:first-child:has(ul){padding-top:0}
.aside .link,.aside .list>li.linked:not(:has(ul)){display:flex;padding:5px var(--space-md);border-left:1px solid var(--border);color:var(--muted);font-weight:400;text-decoration:none}
.aside .list>li.linked:not(:has(ul)){flex-direction:column}
.aside .list>li.linked:not(:has(ul)) *{font:inherit;color:inherit}
.aside .link:hover,.aside .list>li.linked:not(:has(ul)):hover{color:var(--text);border-color:var(--muted);background:none;text-decoration:none}
.aside .link[aria-current],.aside .list>li.linked:not(:has(ul)):has([aria-current]){border-left:2px solid var(--primary);padding-left:calc(var(--space-md) - 1px);color:var(--primary);font-weight:600}
.aside .cover[aria-current]{color:var(--primary)}
@media (min-width:820px){
main:has(>.aside){display:grid;grid-template-columns:minmax(0,232px) minmax(0,1fr);column-gap:clamp(24px,4vw,56px);align-content:start;align-items:start}
.aside{position:sticky;top:88px;max-height:calc(100vh - 104px);display:flex;flex-direction:column}
.aside-toggle{display:none}
.aside-title,.aside-toggle:checked+.aside-title{min-height:0;padding:0 var(--space-md) var(--space-sm);border:0;border-bottom:1px solid var(--border);border-radius:0;background:none;cursor:default;pointer-events:none}
.aside-title::after{display:none}
.fold{display:block;overflow:auto;min-height:0;overscroll-behavior:contain;scroll-snap-type:y mandatory;margin-top:var(--space-md);padding-top:0;padding-bottom:32px;mask-image:linear-gradient(#000 calc(100% - 32px),#0000)}
.fold :is(li,li>p){scroll-snap-align:start}
}
@media (min-width:1180px){
.body:has(>.contents){display:grid;grid-template-columns:minmax(0,1fr) 232px;column-gap:48px;row-gap:0;align-content:start}
.body:has(>.contents)>*{grid-column:1}
.body:has(>.contents)>*+*{margin-top:var(--space-xl)}
.body:has(>.contents)>.section{margin-top:clamp(24px,4vw,44px)}
.body:has(>.contents)>.contents{grid-column:2;grid-row:1/span 40;align-self:start;position:sticky;top:96px;margin:0;border:0;border-left:1px solid var(--border);border-radius:0;background:none;padding:0 0 0 var(--space-xl);max-height:calc(100vh - 120px);overflow:auto}
}
@media (max-width:620px){
.top .wrap{gap:0 var(--space-sm)}
.top nav{width:100%;padding-bottom:var(--space-sm);margin-inline:calc(var(--space-sm) * -1);gap:2px}
.top nav a{padding-inline:var(--space-sm)}
.menu-button{display:flex;align-items:center;min-height:40px;padding:0 var(--space-md);border:1px solid var(--border);border-radius:var(--button);font-weight:500;font-size:15px;cursor:pointer}
.menu-toggle:focus-visible+.menu-button{outline:2px solid var(--primary);outline-offset:2px}
.menu-toggle~nav{display:none}
.menu-toggle:checked~nav{display:flex;flex-direction:column}
.pick{flex:1 1 140px}
.search .button{padding-inline:var(--space-lg)}
}
@media print{.top,footer,.chips,.search,.form,.button,.aside{display:none}
main:has(>.aside){display:block}}
`;

/** Sections ease in as they are scrolled to; where a browser cannot, or must not, everything is simply there. */
const MOTION = `
@media (prefers-reduced-motion:no-preference){
@view-transition{navigation:auto}
html{scroll-behavior:smooth}
.card,.button,.chip,.top nav a{transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease,background-color .18s ease,filter .18s ease}
.linked:hover .card{transform:translateY(-4px);box-shadow:0 14px 32px rgba(16,24,40,.12)}
.button:hover:not(:disabled),.chip:hover{transform:translateY(-1px)}
.button:active:not(:disabled),.chip:active{transform:translateY(1px)}
@supports (animation-timeline:view()){
@media screen{
.section>.t-section,.section>:not(.t-section,.grid,.list,.pager),.grid>li,.list>li{animation:rise linear both;animation-timeline:view();animation-range:entry 0% entry 25%}
.grid>li:nth-child(3n+2),.list>li:nth-child(3n+2){animation-range:entry 4% entry 30%}
.grid>li:nth-child(3n),.list>li:nth-child(3n){animation-range:entry 8% entry 35%}
.aside li,.aside .section>*{animation:none}
}
}
}
@keyframes rise{from{opacity:.25;translate:0 18px}to{opacity:1;translate:0 0}}
`;

/** `still` leaves all movement out. */
export const stylesheet = (theme: SiteTheme, still = false, heading?: Heading): string =>
  `${faces(heading)}\n${variables(theme)}\n${BASE.trim()}\n${still ? '' : MOTION.trim()}`;
