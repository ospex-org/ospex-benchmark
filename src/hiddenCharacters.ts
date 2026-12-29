/**
 * The first and the last of each row of characters that no text of an entry holds, as the formats' page lists them. It
 * is written out because the classes of Unicode grow with its versions, and an entry must read the same in every year.
 */
export const HIDDEN_CHARACTERS: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x0600, 0x0605],
  [0x061c, 0x061c],
  [0x06dd, 0x06dd],
  [0x070f, 0x070f],
  [0x0890, 0x0891],
  [0x08e2, 0x08e2],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x2028, 0x2029],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xd800, 0xdfff],
  [0xfdd0, 0xfdef],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0xfffe, 0xffff],
  [0x110bd, 0x110bd],
  [0x110cd, 0x110cd],
  [0x13430, 0x1343f],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0x1fffe, 0x1ffff],
  [0x2fffe, 0x2ffff],
  [0x3fffe, 0x3ffff],
  [0x4fffe, 0x4ffff],
  [0x5fffe, 0x5ffff],
  [0x6fffe, 0x6ffff],
  [0x7fffe, 0x7ffff],
  [0x8fffe, 0x8ffff],
  [0x9fffe, 0x9ffff],
  [0xafffe, 0xaffff],
  [0xbfffe, 0xbffff],
  [0xcfffe, 0xcffff],
  [0xdfffe, 0xdffff],
  [0xe0000, 0xe0fff],
  [0xefffe, 0xeffff],
  [0xffffe, 0xfffff],
  [0x10fffe, 0x10ffff],
];

const HEX = 16;
const HEX_DIGITS = 4;

const isHidden = (code: number): boolean => HIDDEN_CHARACTERS.some(([first, last]) => first <= code && code <= last);

/** The first hidden character of a text, by its name such as U+200B and its place, which counts characters from 1; or null. */
export function hiddenIn(text: string): { name: string; place: number } | null {
  const codes = Array.from(text, (character) => character.codePointAt(0) ?? 0);
  const index = codes.findIndex(isHidden);
  const code = codes[index];
  return code === undefined ? null : { name: `U+${code.toString(HEX).toUpperCase().padStart(HEX_DIGITS, '0')}`, place: index + 1 };
}
