// How long a text is and what a `Url` is, the same as `textLength` and `isUrl` of the app's pure.ts, which
// screens import. Kept here too so that the server's runtime imports nothing from outside itself.

/** A `Url` as stored ones have been read all along: `isUrl` is what one now has to be to be sent. */
export const isStoredUrl = (value: string): boolean => value.length <= 2000 && /^https:\/\/[^\s/?#@\\.][^\s/?#@\\]*\.[^\s/?#@\\]+(?:[/?#]\S*)?$/i.test(value);

/**
 * More than 32 marks in a row on one letter, which no writing has. Putting a long run in order takes time that
 * grows with its square, so such text is refused, or left as it is, before anything normalises or folds it.
 */
export const piled = (text: string): boolean => /(?<!\p{M})\p{M}{33}/u.test(text);

export const textLength = (text: string): number => {
  if (!/[^\x00-\x7f]|\r\n/.test(text)) return text.length;
  if (/(?<!\p{M})\p{M}{33}/u.test(text)) return Infinity; // More than 32 marks in a row is not text: see `piled` on the server.
  return text.normalize('NFC').match(CHARACTER)?.length ?? 0;
};
/**
 * One character as people see it: an accented letter, a flag, a family of emoji. Spelt out and not left to
 * `Intl.Segmenter`, which a phone lacks: the server, the page and the phone must count alike.
 */
const CHARACTER = /\r\n|[\u{1F1E6}-\u{1F1FF}]{2}|[^](?:[\p{M}\u200C\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]|\u200D[^])*/gu;

/** An `https` address whose host has a dot: no spaces or control characters, no name before an `@` to pass it off as another, no host in `%`. */
export const isUrl = (value: string): boolean => value.length <= 2000 && /^https:\/\/[^\s\p{Cc}/?#@\\.:%][^\s\p{Cc}/?#@\\:%]*\.[^\s\p{Cc}/?#@\\:%]+(?::(?:\d{1,4}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d\d|655[0-2]\d|6553[0-5]))?(?:[/?#][^\s\p{Cc}]*)?$/iu.test(value);
