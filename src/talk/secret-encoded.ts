/**
 * A marker token written in hex, base32 or base64: each run of the characters of those is decoded, and the marker patterns are read on what it decodes to. No run is too short to read: the
 * shortest marker token needs more than 20 encoded characters, so a short one holds nothing. A secret with no marker in it, encoded, passes (a password as base64): telling it from any other
 * encoded data would hold that too.
 */

/** What a text is read with: its breaks taken out, and whether a text holds a marker token. */
export interface MarkerReading {
  withoutBreaks: (text: string) => string
  holdsMarker: (bare: string) => boolean
}

const isHex = (run: string): boolean => /^[0-9A-Fa-f]*$/.test(run)
const isBase32 = (run: string): boolean => /^[A-Za-z2-7]*$/.test(run)

const hexValue = (character: string): number => Number.parseInt(character, 16)
const base32Value = (character: string): number => (/[2-7]/.test(character) ? character.charCodeAt(0) - 50 + 26 : character.toUpperCase().charCodeAt(0) - 65)
/** A character of base64, standard (`+`, `/`) or URL-safe (`-`, `_`). */
const base64Value = (character: string): number => {
  if (/[A-Z]/.test(character)) return character.charCodeAt(0) - 65
  if (/[a-z]/.test(character)) return character.charCodeAt(0) - 97 + 26
  if (/[0-9]/.test(character)) return character.charCodeAt(0) - 48 + 52
  return character === '+' || character === '-' ? 62 : 63
}

/** `encoded` read `width` bits a character by `value`, with the bits that make no whole byte dropped. */
function decoded(encoded: string, width: number, value: (character: string) => number): Buffer {
  const bytes: number[] = []
  let bits = 0
  let count = 0
  for (const character of encoded) {
    bits = ((bits << width) | value(character)) & 0xffff
    count += width
    if (count >= 8) {
      bytes.push((bits >> (count - 8)) & 0xff)
      count -= 8
      bits &= (1 << count) - 1
    }
  }
  return Buffer.from(bytes)
}

/** What a run decodes to: as hex when every character is one, as base32 (any case) when every character is one, and as base64. */
function decodings(run: string): Buffer[] {
  return [
    ...(isHex(run) ? [decoded(run, 4, hexValue)] : []),
    ...(isBase32(run) ? [decoded(run, 5, base32Value)] : []),
    decoded(run, 6, base64Value),
  ]
}

/** Whether a run of hex, base32 or base64 in `text`, as written or without its breaks (encoded data is often wrapped over lines), decodes to a text that holds a marker token. */
export function holdsEncodedMarker(text: string, reading: MarkerReading): boolean {
  const readings = [text, reading.withoutBreaks(text)]
  return readings.some((one) =>
    one
      .split(/[^A-Za-z0-9+/_-]/)
      .filter((run) => run.length > 0)
      .some((run) => decodings(run).some((bytes) => reading.holdsMarker(reading.withoutBreaks(bytes.toString('utf8'))))),
  )
}
