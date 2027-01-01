// The width and height written in a picture's own bytes, so that a page can keep room for it.
type Size = [width: number, height: number];

function jpeg(b: Buffer): Size | undefined {
  // Markers one after another, until the one that starts the picture.
  for (let i = 2; i + 9 < b.length && b[i] === 0xff; ) {
    const marker = b[i + 1]!;
    if (marker === 0xff) i++;
    else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    else {
      const length = b.readUInt16BE(i + 2);
      if (length < 2) return;
      i += 2 + length;
    }
  }
}

function svg(b: Buffer): Size | undefined {
  const root = /<svg\b[^>]{0,2000}>/.exec(b.subarray(0, 4000).toString())?.[0];
  if (!root) return;
  const own = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(px)?\\s*["']`).exec(root)?.[1];
  const box = /\sviewBox\s*=\s*["']\s*[-\d.]+[ ,]+[-\d.]+[ ,]+([\d.]+)[ ,]+([\d.]+)/.exec(root);
  const [width, height] = [own('width') ?? box?.[1], own('height') ?? box?.[2]];
  if (/\s(width|height)\s*=\s*["'][^"']*%/.test(root) && !box) return;
  return width && height ? [Number(width), Number(height)] : undefined;
}

export function imageSize(b: Buffer): Size | undefined {
  let size: Size | undefined;
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47) size = [b.readUInt32BE(16), b.readUInt32BE(20)];
  else if (b.length >= 10 && b.toString('latin1', 0, 4) === 'GIF8') size = [b.readUInt16LE(6), b.readUInt16LE(8)];
  else if (b.length >= 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8X') size = [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
    else if (kind === 'VP8 ') size = [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    else if (kind === 'VP8L') size = [(b.readUInt32LE(21) & 0x3fff) + 1, ((b.readUInt32LE(21) >>> 14) & 0x3fff) + 1];
  } else if (b[0] === 0xff && b[1] === 0xd8) size = jpeg(b);
  else size = svg(b);
  const fits = (n: number) => n >= 1 && n <= 100_000;
  return size && fits(size[0]) && fits(size[1]) ? [Math.round(size[0]), Math.round(size[1])] : undefined;
}
