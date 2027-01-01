// Pictures at runtime: what `image` shows, and the field a form chooses one with on a phone.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator } from 'expo-image-manipulator';
import { useState } from 'react';

import { PhotoField, photoReady, type PhotoValue } from '../src/lakon/photo/_photo';
import { Picture } from '../src/lakon/runtime';

jest.mock('expo-image-picker', () => ({
  UIImagePickerPreferredAssetRepresentationMode: { Current: 'current' },
  launchImageLibraryAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
}));
jest.mock('expo-image-manipulator', () => ({ SaveFormat: { JPEG: 'jpeg' }, ImageManipulator: { manipulate: jest.fn() } }));

const library = ImagePicker.launchImageLibraryAsync as jest.Mock;
const permission = ImagePicker.requestCameraPermissionsAsync as jest.Mock;
const manipulate = ImageManipulator.manipulate as jest.Mock;

/** A 4000 by 3000 picture, which `resize` makes smaller. */
const resize = jest.fn();
function source() {
  let width = 4000;
  const rendered = () => ({ width, height: (width * 3) / 4, saveAsync: async () => ({ uri: 'file:///small.jpg', base64: 'aGVsbG8=' }) });
  const context = {
    resize: (size: { width: number }) => {
      resize(size);
      width = size.width;
      return context;
    },
    renderAsync: async () => rendered(),
  };
  return context;
}

let last: PhotoValue = null;
let reset: (value: PhotoValue) => void;
function Field({ start = null }: { start?: PhotoValue }) {
  const [value, setValue] = useState<PhotoValue>(start);
  last = value;
  reset = setValue;
  return <PhotoField label="Photo" max={5} value={value} onChange={setValue} />;
}
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const chosen = (fileSize: number, mimeType = 'image/heic') => ({ canceled: false, assets: [{ uri: 'file:///a.heic', fileSize, mimeType }] });

beforeEach(() => {
  jest.clearAllMocks();
  manipulate.mockImplementation(() => source());
});

test('a chosen picture is made 2,000 px at most and held as a JPEG, and can be cleared', async () => {
  library.mockResolvedValue(chosen(4_000_000));
  await render(<Field />);
  await press('Choose photo, Photo');
  expect(resize).toHaveBeenCalledWith({ width: 2000 });
  expect(last).toEqual({ uri: 'file:///small.jpg', data: 'aGVsbG8=' });
  expect(screen.getByLabelText('Photo: chosen photo')).toBeOnTheScreen();
  await press('Clear, Photo');
  expect(last).toBeNull();
});

test('`max` and the type are judged on the file as chosen, and nothing is prepared or lost', async () => {
  const before = { uri: 'file:///before.jpg', data: 'eA==' };
  await render(<Field start={before} />);
  library.mockResolvedValue(chosen(6_000_000));
  await press('Choose photo, Photo');
  expect(screen.getByText('Choose a photo of 5 MB or less')).toBeOnTheScreen();
  library.mockResolvedValue(chosen(100, 'image/svg+xml'));
  await press('Choose photo, Photo');
  expect(screen.getByText('Choose a JPEG, PNG or HEIC photo')).toBeOnTheScreen();
  expect(manipulate).not.toHaveBeenCalled();
  expect(last).toEqual(before);
});

test('closing the library changes nothing; a picture that cannot be read leaves the one before', async () => {
  const before = { uri: 'file:///before.jpg', data: 'eA==' };
  await render(<Field start={before} />);
  library.mockResolvedValue({ canceled: true, assets: null });
  await press('Choose photo, Photo');
  expect(last).toEqual(before);
  library.mockResolvedValue(chosen(100));
  manipulate.mockImplementation(() => ({ renderAsync: () => Promise.reject(new Error('broken')) }));
  await press('Choose photo, Photo');
  expect(screen.getByText("That photo couldn't be read")).toBeOnTheScreen();
  expect(last).toEqual(before);
});

test('a camera that is not allowed is said so, with the way to the settings', async () => {
  permission.mockResolvedValue({ granted: false });
  await render(<Field />);
  await press('Take photo, Photo');
  expect(screen.getByText(/The camera is not allowed for this app/)).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Open settings' })).toBeOnTheScreen();
  expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
});

test('a form waits for a picture that is still being prepared', () => {
  expect(photoReady({ uri: '', data: '' })).toBeTruthy();
  expect(photoReady({ uri: 'file:///a.jpg', data: 'eA==' })).toBeUndefined();
  expect(photoReady(null)).toBeUndefined();
});

test('no picture shows nothing, or a grey box of the same size where a list keeps its room', async () => {
  const view = await render(<Picture uri={null} label="Photo of Saw" variant="caption" />);
  expect(view.toJSON()).toBeNull();
  await view.rerender(<Picture uri={null} label="Photo of Saw" variant="caption" blank />);
  const box = () => JSON.stringify(view.toJSON());
  expect(box()).toContain('"width":64');
  expect(box()).not.toContain('Image');
});

test('`square` keeps a picture as high as it is wide', async () => {
  const view = await render(<Picture uri="/files/_p/a?e=1&s=2" label="Photo of Saw" wide square />);
  expect(JSON.stringify(view.toJSON())).toContain('"aspectRatio":1');
});

test('a stored photo that fails is asked for again, three times, and another file is not', async () => {
  jest.useFakeTimers();
  try {
    const shows = () => screen.getByLabelText('Photo of Saw').queryAll((node) => String(node.type).includes('Image'));
    const fail = () => fireEvent(shows()[0]!, 'error');
    const view = await render(<Picture uri="/files/_p/a?e=1&s=2" label="Photo of Saw" />);
    for (const wait of [2_000, 10_000, 30_000]) {
      await fail();
      expect(shows()).toHaveLength(0);
      await act(async () => jest.advanceTimersByTime(wait));
      expect(shows()).toHaveLength(1);
    }
    await fail();
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(shows()).toHaveLength(0);
    await view.rerender(<Picture uri="/files/a.png" label="Photo of Saw" />);
    await fail();
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(shows()).toHaveLength(0);
  } finally {
    jest.useRealTimers();
  }
});

const later = () => {
  let done!: (value: unknown) => void;
  const promise = new Promise((resolve) => (done = resolve));
  return { promise, done };
};

test('a second press while the library is opening opens no second one', async () => {
  const one = later();
  library.mockReturnValue(one.promise);
  await render(<Field />);
  await press('Choose photo, Photo');
  await press('Choose photo, Photo');
  expect(library).toHaveBeenCalledTimes(1);
  await act(async () => one.done(chosen(100)));
  expect(last).toEqual({ uri: 'file:///small.jpg', data: 'aGVsbG8=' });
  await press('Choose photo, Photo');
  expect(library).toHaveBeenCalledTimes(2);
});

test('a box emptied while a picture is being prepared stays empty', async () => {
  const gate = later();
  manipulate.mockImplementationOnce(() => ({ renderAsync: () => gate.promise.then(() => source().renderAsync()) }));
  library.mockResolvedValue(chosen(100));
  await render(<Field />);
  await press('Choose photo, Photo');
  await act(async () => reset(null));
  await act(async () => gate.done(0));
  expect(last).toBeNull();
});
