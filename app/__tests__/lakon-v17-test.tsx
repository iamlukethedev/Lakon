// What app screens were missing: pictures of the project, a hero, button styles, tidier lists and tiles.
import { fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';
import { Platform, StyleSheet } from 'react-native';

import { ActionButton, Item, Label, Picture, Row, Stat } from '../src/lakon/runtime';
import { api, errorMessage, fileUrl } from '../src/shared/api';
import { Button, Grid, Hero, List } from '../src/ui';
import { shadeFor, shadeStops } from '../src/ui/display';
import { contrast, makeTheme } from '../src/ui/theme';

const web = Platform.OS === 'web';
const flat = (element: { props: Record<string, unknown> }) => StyleSheet.flatten(element.props.style as never) as Record<string, unknown>;
const styleOf = (element: { props: Record<string, unknown> }) =>
  flat({ props: { style: typeof element.props.style === 'function' ? (element.props.style as (state: object) => unknown)({ pressed: false }) : element.props.style } });

test('a file of the project is asked of the server, and no other picture over http', () => {
  const server = web ? '' : 'http://localhost:4010';
  expect(fileUrl('/files/gull cove.png')).toBe(`${server}/files/gull%20cove.png`);
  expect(fileUrl('https://example.test/a.png')).toBe('https://example.test/a.png');
  for (const address of ['http://example.test/a.png', '//example.test/files/a.png', 'data:image/png;base64,AA', '/elsewhere/a.png', '/files/../_api/x']) {
    expect(fileUrl(address)).toBeUndefined();
  }
});

test('a picture that cannot load keeps its place and draws nothing broken', async () => {
  await render(<Picture uri="http://example.test/a.png" label="A gull" wide />);
  const box = screen.getByRole(web ? 'img' : 'image', { name: 'A gull' });
  expect(flat(box).aspectRatio).toBeDefined();
  expect(box.children.filter((child) => typeof child !== 'string' && String(child.type).includes('Image'))).toHaveLength(0);
});

test('when the server cannot be reached the words are plain', async () => {
  const before = globalThis.fetch;
  globalThis.fetch = (() => Promise.reject(new TypeError('Network request failed'))) as typeof fetch;
  try {
    const failed = await api('/x').catch(errorMessage);
    expect(failed).toBe('Can’t reach the server. Check your connection.');
  } finally {
    globalThis.fetch = before;
  }
});

test('a tile with nothing to show has a dash, and tiles in a row share it', async () => {
  await render(
    <Row>
      <Stat label="Coldest" value="" />
      <Stat label="Swims" value={3} />
    </Row>,
  );
  expect(screen.getByLabelText('Coldest: –')).toBeOnTheScreen();
  // Each takes an equal part, rather than shrinking to nothing.
  expect(flat(screen.getByTestId('row').children[0] as never).flex).toBe(1);
  expect(flat(screen.getByTestId('row')).alignItems).toBe('stretch');
  // And the tile fills that part from top to bottom.
  expect(flat(screen.getByLabelText('Swims: 3').parent as never).flex).toBe(1);
});

test('tiles in a grid are as tall as their neighbours', async () => {
  await render(
    <Grid columns={2}>
      <Stat label="A long label that wraps" value={1} />
      <Stat label="B" value={2} />
    </Grid>,
  );
  expect(flat(screen.getByLabelText('B: 2')).flex).toBe(1);
});

test('a button in a list item is small by itself, and danger there is outlined', async () => {
  await render(
    <>
      <Item run={undefined} nested extra={<ActionButton label="Delete" danger run={async () => {}} />}>
        <Label value="A note" />
      </Item>
      <ActionButton label="Send" run={async () => {}} />
      <ActionButton label="Skip" bare run={async () => {}} />
    </>,
  );
  const remove = styleOf(screen.getByRole('button', { name: 'Delete' }));
  const send = styleOf(screen.getByRole('button', { name: 'Send' }));
  const skip = styleOf(screen.getByRole('button', { name: 'Skip' }));
  expect(remove.alignSelf).toBe('flex-start');
  expect(remove.backgroundColor).toBe('transparent');
  expect(remove.borderColor).toBe(makeTheme({ color: '#2a55c9' }).light.danger);
  expect(send.backgroundColor).toBe(makeTheme({ color: '#2a55c9' }).light.fill);
  expect(skip.backgroundColor).toBe('transparent');
  expect(skip.borderColor).toBe('transparent');
});

test('a small button is as wide as its words', async () => {
  await render(<Button title="Add" small onPress={() => {}} />);
  expect(styleOf(screen.getByRole('button', { name: 'Add' })).alignSelf).toBe('flex-start');
});

test('a hero reads as a heading, its line and what it holds', async () => {
  const pressed = jest.fn();
  await render(
    <Hero title="Tidepool" line="Swim with us">
      <Button title="Log a swim" onPress={pressed} />
    </Hero>,
  );
  expect(screen.getByRole(web ? 'heading' : 'header', { name: 'Tidepool' })).toBeOnTheScreen();
  expect(screen.getByText('Swim with us')).toBeOnTheScreen();
  fireEvent.press(screen.getByRole('button', { name: 'Log a swim' }));
  expect(pressed).toHaveBeenCalled();
});

test('words over a picture read on any picture, in every theme', () => {
  const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  for (const color of ['#000000', '#ffffff', '#ffd400', '#0d7285', '#c81e5b', '#2a55c9']) {
    const theme = makeTheme({ color });
    for (const scheme of ['light', 'dark'] as const) {
      const shade = shadeFor(theme[scheme].fill);
      // A white pixel is the worst a picture can have under white words; a busy one has no worse.
      const under = `#${channels(shade.color).map((value) => Math.round(value * shade.opacity + 255 * (1 - shade.opacity)).toString(16).padStart(2, '0')).join('')}`;
      expect(contrast('#ffffff', under)).toBeGreaterThanOrEqual(4.5);
      // No heavier there than that takes, and near black rather than a mid tone.
      expect(shade.opacity).toBeLessThan(0.65);
      expect(Math.max(...channels(shade.color))).toBeLessThanOrEqual(22);
      // One fall: clear at the top, never lighter further down, darkest at the foot.
      const { above, below } = shadeStops(shade);
      const fall = [...above, ...below].map((stop) => stop.opacity);
      expect(fall[0]).toBe(0);
      expect(fall).toEqual([...fall].sort((x, y) => x - y));
      expect(below[0].opacity).toBe(shade.opacity);
      expect(fall.at(-1)).toBeCloseTo(shade.foot);
    }
  }
});

test('what leads a row stands beside its words', async () => {
  await render(
    <List
      scrollable={false}
      data={['Gull Cove']}
      keyExtractor={(name) => name}
      renderItem={(name) => (
        <Item leading={<Label value="G" />}>
          <Label value={name} />
        </Item>
      )}
    />,
  );
  expect(screen.getByTestId('leading')).toBeOnTheScreen();
});

test('a list directly inside a grid contributes one cell per item in display order', async () => {
  function Tile({ name }: { name: string }) {
    const [picked, setPicked] = useState(false);
    return <Item card run={async () => setPicked(true)}><Label value={picked ? 'Picked ' + name : name} /></Item>;
  }
  const grid = (names: string[]) => (
    <Grid columns={3}>
      <List data={names} keyExtractor={name => name} numbered renderItem={name => <Tile name={name} />} />
    </Grid>
  );
  const names = ['Book', 'Calendar', 'Journal', 'Map'];
  const { rerender } = await render(grid(names));
  const cell = (name: string) => {
    let at = screen.getByText(name).parent;
    while (at && flat(at)?.width !== `${100 / 3}%`) at = at.parent;
    return at;
  };
  expect(screen.queryByTestId('list')).toBeNull();
  const tiles = names.map(cell);
  expect(new Set(tiles).size).toBe(4);
  expect(tiles[0]?.parent).toBe(tiles[3]?.parent);
  expect(flat(tiles[0]!.parent!)).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
  expect(screen.getByText('4')).toBeOnTheScreen();
  await fireEvent.press(screen.getByText('Book'));
  await rerender(grid([...names].reverse()));
  expect(screen.getByText('Picked Book')).toBeOnTheScreen();
  await fireEvent.press(screen.getByText('Map'));
  expect(screen.getByText('Picked Map')).toBeOnTheScreen();
});

test('a grid keeps empty messages and leaves a list inside a tile alone', async () => {
  await render(
    <Grid columns={2}>
      <List data={[]} keyExtractor={name => name} emptyMessage="No new books" renderItem={name => <Label value={name} />} />
      <Item card>
        <List data={['Calendar', 'Journal']} keyExtractor={name => name} renderItem={name => <Label value={name} />} />
      </Item>
    </Grid>,
  );
  expect(screen.getByText('No new books')).toBeOnTheScreen();
  expect(screen.getByTestId('list')).toBeOnTheScreen();
});
