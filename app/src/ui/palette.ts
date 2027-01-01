// Every shade, the shapes and the tones, worked out from one colour. Free of React, so that the app and a
// website's server draw the same `theme` in the same colours.

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface Colors {
  background: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
  /** The line round a box to type in: 3:1 against what is around it. */
  input: string;
  /** For text and thin lines, in the theme's colour. */
  primary: string;
  /** What a button or a chosen segment is filled with: the theme's colour itself where it is very light. */
  fill: string;
  onFill: string;
  onPrimary: string;
  danger: string;
  onDanger: string;
  highlight: string;
  /** Behind a segmented control, a bar's track or a loading placeholder. */
  track: string;
  /** Under the pointer. */
  hover: string;
  tone: Record<Tone, { fg: string; bg: string }>;
}

/** `soft` is round and airy, `sharp` square and ruled; without a word, in between. */
export type Character = 'soft' | 'sharp';

export interface ThemeSpec {
  color: string;
  character?: Character;
}

export interface Shape {
  /** Corners of boxes to type in. */
  control: number;
  button: number;
  card: number;
  /** Width of the line round a card. */
  line: number;
  /** A `boxShadow`, on light surfaces only. */
  shadow: string | undefined;
}

export interface Theme {
  light: Colors;
  dark: Colors;
  shape: Shape;
}

export const DEFAULT_COLOR = '#2a55c9';

const shapes: Record<Character | 'plain', Shape> = {
  plain: { control: 10, button: 10, card: 14, line: 1, shadow: '0px 1px 2px rgba(16, 24, 40, 0.06), 0px 6px 20px rgba(16, 24, 40, 0.05)' },
  soft: { control: 16, button: 999, card: 24, line: 0, shadow: '0px 2px 4px rgba(16, 24, 40, 0.04), 0px 12px 32px rgba(16, 24, 40, 0.09)' },
  sharp: { control: 3, button: 3, card: 4, line: 1, shadow: undefined },
};

// Colour arithmetic, in hue, saturation and lightness, each from 0 to 1.
type HSL = [hue: number, saturation: number, lightness: number];

const channels = (hex: string): [number, number, number] => {
  const digits = hex.slice(1);
  const long = digits.length === 3 ? [...digits].map((d) => d + d).join('') : digits;
  return [0, 2, 4].map((at) => parseInt(long.slice(at, at + 2), 16) / 255) as [number, number, number];
};

function toHSL(hex: string): HSL {
  const [r, g, b] = channels(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, Math.min(1, s), l];
}

function hsl(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const part = (n: number) => {
    const k = (n + h * 12) % 12;
    const value = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${part(0)}${part(8)}${part(4)}`;
}

const luminance = (hex: string): number => {
  const [r, g, b] = channels(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** The WCAG contrast ratio of two `#rrggbb` colours. */
export function contrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The colour nearest to this one, darker or lighter, that reads on every one of `grounds`: 4.5:1 is for text. */
function readable([h, s, l]: HSL, grounds: string[], towards: 'darker' | 'lighter', ratio = 4.5): string {
  const step = towards === 'darker' ? -0.005 : 0.005;
  for (let next = l; next >= 0 && next <= 1; next += step) {
    const colour = hsl(h, s, next);
    if (grounds.every((ground) => contrast(colour, ground) >= ratio)) return colour;
  }
  return towards === 'darker' ? '#000000' : '#ffffff';
}

const lightTones: Colors['tone'] = {
  neutral: { fg: '#3a4150', bg: '#eceef2' },
  info: { fg: '#1e40af', bg: '#e3edfd' },
  success: { fg: '#14633a', bg: '#def7e6' },
  warning: { fg: '#8a3b0b', bg: '#fdf0cc' },
  danger: { fg: '#a11b1b', bg: '#fde6e6' },
};

const darkTones: Colors['tone'] = {
  neutral: { fg: '#dfe3ea', bg: '#2d3340' },
  info: { fg: '#bfdbfe', bg: '#1b2f66' },
  success: { fg: '#a7f0c2', bg: '#11422a' },
  warning: { fg: '#fbdc85', bg: '#4d3008' },
  danger: { fg: '#ffc2c2', bg: '#571a1d' },
};

export function makeTheme({ color, character }: ThemeSpec): Theme {
  const [h, s, l] = toHSL(color);
  // Neutrals lean towards the colour, a little; a grey colour gives grey ones.
  const lean = Math.min(s, 0.5);
  const air = character === 'soft' ? 1.7 : character === 'sharp' ? 0.4 : 1;

  const surface = '#ffffff';
  const background = hsl(h, Math.min(1, lean * 0.5 * air), character === 'sharp' ? 0.972 : 0.962);
  const track = hsl(h, lean * 0.4, 0.928);
  const highlight = hsl(h, Math.min(s, 0.75), 0.94);
  // The author's colour as it was written, wherever it can be read on: a shade of it is not their colour.
  const written = `#${channels(color).map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')}`;
  const asWritten = (grounds: string[]) => grounds.every((ground) => contrast(written, ground) >= 4.5);
  const lightGrounds = [surface, background, highlight, track];
  const primary = asWritten(lightGrounds) ? written : readable([h, s, l], lightGrounds, 'darker');
  const onPrimary = contrast('#ffffff', primary) >= 4.5 ? '#ffffff' : '#000000';
  // Yellow and its like, which white cannot sit on, turn olive when darkened: they keep their own colour
  // for fills, with dark words.
  const given = written;
  const dim = hsl(h, Math.min(s, 0.5), 0.11);
  const keep = contrast('#ffffff', given) < 3 && contrast(dim, given) >= 4.5;
  const light: Colors = {
    background,
    surface,
    text: hsl(h, lean * 0.5, 0.11),
    muted: readable([h, lean * 0.25, 0.42], [surface, background, highlight, track], 'darker'),
    border: hsl(h, lean * 0.35, character === 'sharp' ? 0.83 : 0.885),
    input: readable([h, lean * 0.25, 0.62], [surface, background], 'darker', 3),
    primary,
    onPrimary,
    fill: keep ? given : primary,
    onFill: keep ? dim : onPrimary,
    danger: '#b91c1c',
    onDanger: '#ffffff',
    highlight,
    track,
    hover: hsl(h, lean * 0.6, 0.975),
    tone: lightTones,
  };

  const night = Math.min(s, 0.3);
  const darkBackground = hsl(h, night * 0.6, 0.062);
  const darkSurface = hsl(h, night * 0.45, 0.108);
  const darkTrack = hsl(h, night * 0.4, 0.165);
  const darkHighlight = hsl(h, Math.min(s, 0.45), 0.19);
  const darkGrounds = [darkSurface, darkBackground, darkHighlight, darkTrack];
  const bright = asWritten(darkGrounds) ? written : readable([h, Math.min(s, 0.85), Math.min(0.78, Math.max(l, 0.66))], darkGrounds, 'lighter');
  const ink = hsl(h, Math.min(s, 0.5), 0.08);
  const onBright = contrast(ink, bright) >= 4.5 ? ink : '#000000';
  const dark: Colors = {
    background: darkBackground,
    surface: darkSurface,
    text: hsl(h, night * 0.3, 0.945),
    muted: readable([h, night * 0.3, 0.69], darkGrounds, 'lighter'),
    border: hsl(h, night * 0.35, 0.215),
    input: readable([h, night * 0.3, 0.3], [darkSurface, darkBackground], 'lighter', 3),
    primary: bright,
    onPrimary: onBright,
    fill: bright,
    onFill: onBright,
    danger: '#fca5a5',
    onDanger: '#450a0a',
    highlight: darkHighlight,
    track: darkTrack,
    hover: hsl(h, night * 0.4, 0.14),
    tone: darkTones,
  };
  return { light, dark, shape: shapes[character ?? 'plain'] };
}
