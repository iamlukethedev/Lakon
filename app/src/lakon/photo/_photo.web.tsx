// In a browser: a file box, with the camera where the device has one to offer, then a canvas.
import { createElement, useState } from 'react';
import { bytesOf, judge, LONGEST, MOST_BYTES, PhotoFrame, Refused, TYPES, type PhotoProps, type PhotoValue } from './_photo-field';

export { photoReady, type PhotoValue } from './_photo-field';

async function prepare(file: File): Promise<PhotoValue> {
  const source = await createImageBitmap(file, { imageOrientation: 'from-image' });
  let longest = LONGEST;
  try {
    for (const quality of [0.85, 0.7, 0.6, 0.5]) {
      const scale = Math.min(1, longest / Math.max(source.width, source.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(source.width * scale));
      canvas.height = Math.max(1, Math.round(source.height * scale));
      const context = canvas.getContext('2d')!;
      // JPEG has no see-through: what was is white, not black.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const uri = canvas.toDataURL('image/jpeg', quality);
      const data = uri.slice(uri.indexOf(',') + 1);
      if (bytesOf(data) <= MOST_BYTES) return { uri, data };
      longest = Math.round(longest * 0.8);
    }
  } finally {
    source.close();
  }
  throw new Refused('That photo is too detailed to send');
}

/** Who is waiting on each box. */
const waiting = new WeakMap<HTMLInputElement, AbortController>();

/**
 * The file a box is given, or nothing when it is closed. A box may be closed without saying so: opened again, only
 * the latest to ask is told, or the earlier one would take the file and clear it.
 */
function chosen(input: HTMLInputElement): Promise<File | undefined> {
  return new Promise((resolve) => {
    waiting.get(input)?.abort();
    const listening = new AbortController();
    waiting.set(input, listening);
    const done = () => {
      listening.abort();
      resolve(input.files?.[0]);
      input.value = '';
    };
    input.addEventListener('change', done, { signal: listening.signal });
    input.addEventListener('cancel', done, { signal: listening.signal });
    input.click();
  });
}

export function PhotoField(props: PhotoProps) {
  const { max, refusal } = props;
  const [library, setLibrary] = useState<HTMLInputElement | null>(null);
  const [camera, setCamera] = useState<HTMLInputElement | null>(null);

  const source = (title: string, box: HTMLInputElement | null) => ({
    title,
    async pick(started: () => void) {
      const file = box ? await chosen(box) : undefined;
      if (!file) return null;
      judge(file.type || undefined, file.size, max, refusal);
      started();
      return prepare(file);
    },
  });

  const input = (ref: (node: HTMLInputElement | null) => void, capture: boolean) =>
    createElement('input', {
      ref,
      type: 'file',
      accept: TYPES.join(','),
      ...(capture ? { capture: 'environment' } : {}),
      'aria-label': `${capture ? 'Take' : 'Choose'} photo file, ${props.label}`,
      tabIndex: -1,
      style: { display: 'none' },
    });

  // A mouse means no camera to point; a finger, that the file box can open one.
  const touch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
  return (
    <>
      <PhotoFrame {...props} sources={[source('Choose photo', library), ...(touch ? [source('Take photo', camera)] : [])]} />
      {input(setLibrary, false)}
      {touch && input(setCamera, true)}
    </>
  );
}
