// The one kind of picture the server keeps. A file is not passed on as it came: it is read segment by segment
// and written out again from the parts a picture is made of, so that location, comments, thumbnails and
// whatever was appended are gone.

export const MAX_BYTES = 3_000_000;
export const MAX_SIDE = 2_560;
const MAX_SCANS = 100;
/** Room for the profiles that screens and phones write (under 4 KB), and little for text passed off as one. */
const MAX_PROFILE = 8_192;

export class NotAPicture extends Error {}

export type Jpeg = { bytes: Buffer; width: number; height: number };

const no = (message = 'That file isn\'t a photo we can use.'): never => {
  throw new NotAPicture(message);
};

const starts = (bytes: Buffer, at: number, text: string) => bytes.toString('latin1', at, at + text.length) === text;

/** The frames kept: baseline, extended and progressive, all Huffman. */
const FRAMES = new Set([0xc0, 0xc1, 0xc2]);
/** Application data, and comments: left out unless one of the three below. */
const isExtra = (marker: number) => (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;

function quantTables(data: Buffer): boolean {
  let at = 0;
  while (at < data.length) {
    const precision = data[at]! >> 4;
    if (precision > 1 || (data[at]! & 15) > 3) return false;
    at += 1 + 64 * (precision + 1);
  }
  return at === data.length && at > 0;
}

function huffmanTables(data: Buffer): boolean {
  let at = 0;
  while (at < data.length) {
    if (data[at]! >> 4 > 1 || (data[at]! & 15) > 3 || at + 17 > data.length) return false;
    let symbols = 0;
    for (let i = 1; i <= 16; i++) symbols += data[at + i]!;
    if (symbols > 256) return false;
    at += 17 + symbols;
  }
  return at === data.length && at > 0;
}

/** A colour profile says its own length and signs itself, which keeps other things from riding in it. */
function profile(parts: Buffer[]): boolean {
  // After `ICC_PROFILE\0`: which chunk this is, of how many.
  const chunks = parts.map((data) => ({ place: data[12]!, of: data[13]!, data: data.subarray(14) }));
  if (chunks.some((chunk) => chunk.of !== chunks.length || chunk.place < 1 || chunk.place > chunks.length)) return false;
  if (new Set(chunks.map((chunk) => chunk.place)).size !== chunks.length) return false;
  const whole = Buffer.concat(chunks.sort((a, b) => a.place - b.place).map((chunk) => chunk.data));
  return whole.length >= 132 && whole.length <= MAX_PROFILE && whole.readUInt32BE(0) === whole.length && starts(whole, 36, 'acsp');
}

/**
 * The picture written again from its own parts, or `NotAPicture`. One pass over the bytes. Entropy-coded data
 * is not decoded, so a picture can still be nonsense to look at; it cannot carry anything besides.
 */
export function cleanJpeg(source: Buffer): Jpeg {
  if (source.length > MAX_BYTES) no('Use a photo up to 3 MB.');
  if (source.length < 4 || source[0] !== 0xff || source[1] !== 0xd8) no();
  const out: Buffer[] = [];
  const colour: { segment: Buffer; data: Buffer }[] = [];
  let jfif: Buffer | undefined;
  let adobe: Buffer | undefined;
  let frame: { width: number; height: number; ids: number[] } | undefined;
  let scans = 0;
  let at = 2;
  for (;;) {
    if (source[at] !== 0xff) no();
    // Any number of fill bytes may stand before a marker.
    while (source[at] === 0xff) at++;
    const marker = source[at++];
    if (marker === undefined) no();
    if (marker === 0xd9) break;
    if (at + 2 > source.length) no();
    const length = source.readUInt16BE(at);
    if (length < 2 || at + length > source.length) no();
    const data = source.subarray(at + 2, at + length);
    const from = at;
    const segment = () => Buffer.concat([Buffer.from([0xff, marker!]), source.subarray(from, from + length)]);
    at += length;

    if (isExtra(marker!)) {
      if (scans) continue;
      // Without its thumbnail, which would be a second picture, as it was before any edit.
      if (marker === 0xe0 && !jfif && data.length >= 14 && starts(data, 0, 'JFIF\0')) {
        jfif = Buffer.concat([Buffer.from([0xff, 0xe0, 0x00, 0x10]), data.subarray(0, 12), Buffer.from([0, 0])]);
      } else if (marker === 0xe2 && data.length > 14 && starts(data, 0, 'ICC_PROFILE\0')) {
        if (colour.length >= 16) no();
        colour.push({ segment: segment(), data });
      } else if (marker === 0xee && !adobe && data.length === 12 && starts(data, 0, 'Adobe')) adobe = segment();
    } else if (marker === 0xdb) {
      if (!quantTables(data)) no();
      out.push(segment());
    } else if (marker === 0xc4) {
      if (!huffmanTables(data)) no();
      out.push(segment());
    } else if (marker === 0xdd) {
      if (data.length !== 2) no();
      out.push(segment());
    } else if (FRAMES.has(marker!)) {
      const count = data[5];
      if (frame || data.length < 6 || data[0] !== 8 || (count !== 1 && count !== 3) || data.length !== 6 + count * 3) no();
      const [height, width] = [data.readUInt16BE(1), data.readUInt16BE(3)];
      if (!width || !height) no();
      if (width > MAX_SIDE || height > MAX_SIDE) no(`Use a photo up to ${MAX_SIDE} pixels a side.`);
      const ids: number[] = [];
      for (let i = 0; i < count!; i++) {
        const [id, sampling, table] = [data[6 + i * 3]!, data[7 + i * 3]!, data[8 + i * 3]!];
        const [across, down] = [sampling >> 4, sampling & 15];
        if (ids.includes(id) || across < 1 || across > 4 || down < 1 || down > 4 || table > 3) no();
        ids.push(id);
      }
      frame = { width, height, ids };
      out.push(segment());
    } else if (marker === 0xda) {
      const count = data[0] ?? 0;
      if (!frame || count < 1 || count > frame.ids.length || data.length !== 4 + count * 2) no();
      for (let i = 0; i < count; i++) if (!frame!.ids.includes(data[1 + i * 2]!)) no();
      if (++scans > MAX_SCANS) no();
      out.push(segment());
      // The coded picture runs to the next marker that is not a stuffed zero or a restart.
      const coded = at;
      for (;;) {
        const next = source.indexOf(0xff, at);
        if (next < 0 || next + 1 >= source.length) no();
        const code = source[next + 1]!;
        if (code === 0x00 || (code >= 0xd0 && code <= 0xd7)) at = next + 2;
        else if (code === 0xff) at = next + 1;
        else {
          at = next;
          break;
        }
      }
      out.push(source.subarray(coded, at));
    } else no();
  }
  if (!frame || !scans) no();
  const head = [Buffer.from([0xff, 0xd8]), ...(jfif ? [jfif] : []), ...(colour.length && profile(colour.map((part) => part.data)) ? colour.map((part) => part.segment) : []), ...(adobe ? [adobe] : [])];
  return { bytes: Buffer.concat([...head, ...out, Buffer.from([0xff, 0xd9])]), width: frame!.width, height: frame!.height };
}
