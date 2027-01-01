// In a browser, a picture is chosen with a file box, which may never say that it was closed.
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { PhotoField, type PhotoValue } from '../src/lakon/photo/_photo.web';

declare const globalThis: { IS_REACT_ACT_ENVIRONMENT?: boolean; createImageBitmap: unknown };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let last: PhotoValue;
function Field() {
  const [value, setValue] = useState<PhotoValue>(null);
  last = value;
  return <PhotoField label="Photo" max={10} value={value} onChange={setValue} />;
}

test('a picture is made small and held; pressing again after a closed box works, and an old refusal goes', async () => {
  globalThis.createImageBitmap = async () => ({ width: 4000, height: 2000, close() {} });
  const sizes: number[][] = [];
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect() {}, drawImage() {} } as never);
  jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
    sizes.push([this.width, this.height]);
    return 'data:image/jpeg;base64,aGVsbG8=';
  });
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  await act(async () => root.render(<Field />));
  const input = () => box.querySelector<HTMLInputElement>('input[type=file]')!;
  const press = () => act(async () => void box.querySelector<HTMLElement>('[aria-label="Choose photo, Photo"]')!.click());
  const give = (type: string) =>
    act(async () => {
      // As a browser's box does, it forgets the file when its value is cleared.
      const field = input();
      let files = [new File(['x'], 'a', { type })];
      Object.defineProperty(field, 'files', { configurable: true, get: () => files });
      Object.defineProperty(field, 'value', { configurable: true, get: () => '', set: () => void (files = []) });
      field.dispatchEvent(new Event('change'));
    });

  // The box is closed and says nothing: the button still works.
  await press();
  await press();
  await give('image/gif');
  expect(box.textContent).toContain('JPEG');
  expect(last).toBeNull();
  await press();
  await give('image/jpeg');
  expect(last).toEqual({ uri: 'data:image/jpeg;base64,aGVsbG8=', data: 'aGVsbG8=' });
  expect(sizes).toEqual([[2000, 1000]]);
  expect(box.textContent).not.toContain('JPEG');
  await act(async () => root.unmount());
  box.remove();
});
