import { contrast, makeTheme, type Colors } from '../src/ui/theme';

/** Every pair of colours that is drawn as text on a ground. */
function pairs(c: Colors): [string, string, string][] {
  const grounds = { surface: c.surface, background: c.background, highlight: c.highlight, track: c.track, hover: c.hover };
  const list: [string, string, string][] = [
    ['onPrimary on primary', c.onPrimary, c.primary],
    ['onDanger on danger', c.onDanger, c.danger],
    // A hero with no picture, and a button that is only outlined in red.
    ['onFill on fill', c.onFill, c.fill],
    ['danger on surface', c.danger, c.surface],
    ['danger on background', c.danger, c.background],
    ['toast', c.background, c.text],
  ];
  for (const [ground, colour] of Object.entries(grounds)) {
    list.push([`text on ${ground}`, c.text, colour], [`muted on ${ground}`, c.muted, colour], [`primary on ${ground}`, c.primary, colour]);
    for (const [tone, { fg }] of Object.entries(c.tone)) list.push([`${tone} on ${ground}`, fg, colour]);
  }
  for (const [tone, { fg, bg }] of Object.entries(c.tone)) list.push([`${tone} badge`, fg, bg]);
  return list;
}

const failures = (color: string) =>
  ([undefined, 'soft', 'sharp'] as const).flatMap((character) => {
    const theme = makeTheme({ color, character });
    return (['light', 'dark'] as const).flatMap((scheme) =>
      pairs(theme[scheme]).flatMap(([name, ink, ground]) => (contrast(ink, ground) < 4.5 ? [`${color} ${character} ${scheme} ${name}`] : [])),
    );
  });

test('contrast is the WCAG ratio', () => {
  expect(contrast('#000000', '#ffffff')).toBeCloseTo(21);
  expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 1);
});

test('whatever colour is given, text passes WCAG AA in light and dark', () => {
  const hex = '0123456789abcdef';
  const found: string[] = [];
  // Every colour with three digits, black, white and yellow among them.
  for (const r of hex) for (const g of hex) for (const b of hex) if (found.length < 10) found.push(...failures(`#${r}${g}${b}`));
  expect(found).toEqual([]);
}, 120_000);

test('the colour is kept where it already reads, and a character changes the shapes', () => {
  expect(makeTheme({ color: '#0f766e' }).light.primary).toBe('#0f766e');
  expect(makeTheme({ color: '#000', character: 'soft' }).shape.button).toBeGreaterThan(makeTheme({ color: '#000', character: 'sharp' }).shape.button);
});
