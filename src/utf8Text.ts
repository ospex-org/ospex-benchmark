/** The text that some bytes are in UTF-8, or null when they are not. No character is put in the place of a byte. */
export function utf8Text(bytes: Buffer): string | null {
  const text = bytes.toString('utf8');
  return Buffer.from(text, 'utf8').equals(bytes) ? text : null;
}
