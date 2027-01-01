// Icons, numbered lists and the colours of the theme.
import { render, screen } from '@testing-library/react-native';

import { Item, Label } from '../src/lakon/runtime';
import { Badge, Button, Icon, List } from '../src/ui';
import { contrast, makeTheme } from '../src/ui/theme';

test('an icon is decoration: what it stands by is all that is read', async () => {
  await render(
    <>
      <Icon name="search" />
      <Button title="Delete" icon="trash" onPress={() => {}} />
      <Badge label="Late" tone="danger" icon="warning" />
    </>,
  );
  expect(screen.getByRole('button', { name: 'Delete' })).toBeOnTheScreen();
  expect(screen.getByText('Late')).toBeOnTheScreen();
  expect(screen.queryByRole('image')).toBeNull();
});

test('a numbered list says the number of each row', async () => {
  await render(
    <List
      numbered
      scrollable={false}
      data={['Tea', 'Soup']}
      keyExtractor={(name) => name}
      renderItem={(name) => (
        <Item run={async () => {}}>
          <Label value={name} />
        </Item>
      )}
    />,
  );
  expect(screen.getByRole('button', { name: '1 Tea' })).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: '2 Soup' })).toBeOnTheScreen();
});

const COLOURS = ['#2a55c9', '#0f766e', '#facc15', '#ffffff', '#000000', '#f97316', '#84cc16', '#22d3ee', '#777777'];

test('the line of a box to type in shows against what is around it, light and dark', () => {
  for (const color of COLOURS) {
    for (const character of [undefined, 'soft', 'sharp'] as const) {
      const theme = makeTheme({ color, character });
      for (const colors of [theme.light, theme.dark]) {
        expect(contrast(colors.input, colors.surface)).toBeGreaterThanOrEqual(3);
        expect(contrast(colors.input, colors.background)).toBeGreaterThanOrEqual(3);
        expect(contrast(colors.onFill, colors.fill)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(colors.primary, colors.surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});

test('a very light brand colour is filled with as it is, with dark words', () => {
  const { light } = makeTheme({ color: '#facc15' });
  expect(light.fill).toBe('#facc15');
  expect(contrast(light.primary, light.surface)).toBeGreaterThanOrEqual(4.5);
  const blue = makeTheme({ color: '#2a55c9' }).light;
  expect(blue.fill).toBe(blue.primary);
});
