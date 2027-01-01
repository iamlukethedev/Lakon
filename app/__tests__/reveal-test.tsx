// On an iPhone the keyboard must not lie over the lower lines of a tall box of text.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Keyboard, Platform } from 'react-native';

import { Screen } from '../src/ui';
import { reveal } from '../src/ui/context';
import { TextField } from '../src/ui/controls';

const at = (top: number, height: number) => ({ measureInWindow: (found: (x: number, y: number, width: number, height: number) => void) => found(0, top, 300, height) });

test('moves the page up by what the keyboard covers, and no further than keeps the top of the box in view', () => {
  const moved: number[] = [];
  const to = (y: number) => moved.push(y);
  reveal(at(400, 160), at(100, 700), 500, 30, to);
  expect(moved).toEqual([30 + 72]);
  reveal(at(120, 900), at(100, 700), 500, 0, to);
  expect(moved.at(-1)).toBe(8);
  moved.length = 0;
  reveal(at(200, 100), at(100, 700), 500, 30, to);
  expect(moved).toEqual([]);
});

describe.each([['ios', true], ['android', false]] as const)('on %s', (os, watches) => {
  const was = Platform.OS;
  beforeAll(() => void (Platform.OS = os));
  afterAll(() => void (Platform.OS = was));

  const boxes = () => (
    <Screen scroll>
      <TextField label="Notes" multiline value="" onChange={() => {}} />
      <TextField label="Name" value="" onChange={() => {}} />
    </Screen>
  );

  test(watches ? 'watches the focus of a tall box only' : 'leaves the boxes and the page as they were', async () => {
    await render(boxes());
    expect(typeof screen.getByLabelText('Notes').props.onFocus === 'function').toBe(watches);
    expect(screen.getByLabelText('Name').props.onFocus).toBeUndefined();
    expect(typeof screen.getByTestId('screen-scroll').props.onScroll === 'function').toBe(watches);
  });
});

test('on an iPhone, listens for the keyboard when a tall box is focused and scrolls once it is up', async () => {
  const was = Platform.OS;
  Platform.OS = 'ios';
  const heard: ((event: { endCoordinates: { screenY: number } }) => void)[] = [];
  const remove = jest.fn();
  const listen = jest.spyOn(Keyboard, 'addListener').mockImplementation(((name: string, listener: never) => {
    if (name === 'keyboardDidShow') heard.push(listener);
    return { remove };
  }) as never);
  await render(
    <Screen scroll>
      <TextField label="Notes" multiline value="" onChange={() => {}} />
    </Screen>,
  );
  const before = heard.length;
  await fireEvent(screen.getByLabelText('Notes'), 'focus');
  expect(heard.length).toBe(before + 1);
  await act(async () => heard.at(-1)!({ endCoordinates: { screenY: 500 } }));
  expect(remove).toHaveBeenCalled();
  await fireEvent(screen.getByLabelText('Notes'), 'blur');
  listen.mockRestore();
  Platform.OS = was;
});
