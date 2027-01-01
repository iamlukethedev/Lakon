// The look of an app: the palette of `palette.ts`, with the type scale, spacing and the hooks that read them.
import { createContext, useContext } from 'react';
import { useColorScheme, useWindowDimensions, type TextStyle } from 'react-native';
import { DEFAULT_COLOR, makeTheme, type Shape, type Theme } from './palette';

export * from './palette';

const plain = makeTheme({ color: DEFAULT_COLOR });
export const lightColors = plain.light;
export const darkColors = plain.dark;

export const ThemeContext = createContext<Theme>(plain);

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radii = { sm: 8, md: 12, pill: 999 } as const;

// Digits of one width, so that amounts line up.
const figures: TextStyle = { fontVariant: ['tabular-nums'] };
export const type = {
  display: { fontSize: 30, lineHeight: 36, fontWeight: '800', letterSpacing: -0.6, ...figures },
  title: { fontSize: 27, lineHeight: 33, fontWeight: '800', letterSpacing: -0.5, ...figures },
  heading: { fontSize: 19, lineHeight: 25, fontWeight: '700', letterSpacing: -0.2, ...figures },
  body: { fontSize: 16, lineHeight: 23, fontWeight: '400', ...figures },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: '400', ...figures },
} satisfies Record<string, TextStyle>;

export const MIN_TOUCH = 44;
/** From this width there is room for a sidebar. */
export const WIDE = 900;
/** The width of the sidebar. */
export const SIDEBAR = 240;

export const useWide = (): boolean => useWindowDimensions().width >= WIDE;
/** From this width, as on a tablet or a small window, things stop stretching from edge to edge. */
export const MEDIUM = 600;
export const useMedium = (): boolean => useWindowDimensions().width >= MEDIUM;

export function useTheme() {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const theme = useContext(ThemeContext);
  const colors = scheme === 'dark' ? theme.dark : theme.light;
  // A shadow does not show on a dark page, so the line round a card does its work there.
  const shape: Shape = scheme === 'dark' ? { ...theme.shape, line: 1, shadow: undefined } : theme.shape;
  return { scheme, colors, shape } as const;
}
