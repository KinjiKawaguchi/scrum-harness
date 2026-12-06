/** The named HTML character references that a separator or the start of a token may be written with. */
const ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', '\u00A0'],
  ['lowbar', '_'],
  ['UnderBar', '_'],
  ['hyphen', '\u2010'],
  ['dash', '\u2010'],
  ['minus', '\u2212'],
  ['period', '.'],
  ['colon', ':'],
  ['semi', ';'],
  ['comma', ','],
  ['sol', '/'],
  ['bsol', '\\'],
  ['num', '#'],
  ['percnt', '%'],
  ['plus', '+'],
  ['equals', '='],
])

/** The value of 1 to 6 hex digits, or nothing when it is not that. */
const hexValue = (digits: string): number | undefined => (/^[0-9A-Fa-f]{1,6}$/.test(digits) ? Number.parseInt(digits, 16) : undefined)

/** The value of exactly `length` hex digits, or nothing when it is not that. */
const fixedHexValue = (digits: string, length: number): number | undefined => (digits.length === length ? hexValue(digits) : undefined)

/** The character that stands at a code point, or nothing when none does (a surrogate, or a point past U+10FFFF). */
const characterAt = (point: number | undefined): string | undefined =>
  point === undefined || point > 0x10ffff || (point >= 0xd800 && point < 0xe000) ? undefined : String.fromCodePoint(point)

type Escape = { character: string; length: number }

/** `\uXXXX`, two of them for a surrogate pair, or `\u{` and 1 to 6 hex digits and `}`. */
function unicodeEscape(rest: string): Escape | undefined {
  if (rest.startsWith('\\u{')) {
    const end = rest.indexOf('}')
    const braced = end < 0 ? undefined : characterAt(hexValue(rest.slice(3, end)))
    return braced === undefined ? undefined : { character: braced, length: end + 1 }
  }
  const unit = fixedHexValue(rest.slice(2, 6), 4)
  if (unit === undefined) return undefined
  if (unit < 0xd800 || unit >= 0xdc00) {
    const character = characterAt(unit)
    return character === undefined ? undefined : { character, length: 6 }
  }
  const low = rest.startsWith('\\u', 6) ? fixedHexValue(rest.slice(8, 12), 4) : undefined
  if (low === undefined || low < 0xdc00 || low >= 0xe000) return undefined
  return { character: String.fromCodePoint(0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00)), length: 12 }
}

/**
 * `&#` and decimal digits, or `&#x` and hex digits, as the character they number, with a `;` after them or not, as HTML reads one with none; or `&name;` of a name that is in `ENTITIES`.
 * The reference is as long as its digits, whatever the digits number: more of them than a character has leaves it as written.
 */
function referenceAt(rest: string): Escape | undefined {
  const numeric = /^&#([xX][0-9A-Fa-f]*|[0-9]*);?/.exec(rest)
  if (numeric !== null) {
    const number = numeric[1] ?? ''
    const point = /^[xX]/.test(number) ? hexValue(number.slice(1)) : /^[0-9]{1,7}$/.test(number) ? Number.parseInt(number, 10) : undefined
    const character = characterAt(point)
    return character === undefined ? undefined : { character, length: numeric[0].length }
  }
  const end = rest.indexOf(';')
  if (!rest.startsWith('&') || end < 0) return undefined
  const character = ENTITIES.get(rest.slice(1, end))
  return character === undefined ? undefined : { character, length: end + 1 }
}

/** The escape that `rest` starts with, when it is one that stands for a character. */
function escapeAt(rest: string): Escape | undefined {
  if (rest.startsWith('\\u')) return unicodeEscape(rest)
  if (rest.startsWith('\\x')) {
    const value = fixedHexValue(rest.slice(2, 4), 2)
    return value === undefined ? undefined : { character: String.fromCharCode(value), length: 4 }
  }
  return referenceAt(rest)
}

/**
 * The text with each `\uXXXX` (two of them for a character outside the Basic Multilingual Plane), `\xXX` and HTML character reference read as the character it stands for. An
 * escape that stands for no character stays as written, and the text after it is read on.
 */
export function escapesDecoded(text: string): string {
  let decoded = ''
  for (let at = 0; at < text.length; ) {
    const escape = escapeAt(text.slice(at))
    const character = escape?.character ?? String.fromCodePoint(text.codePointAt(at) ?? 0)
    decoded += character
    at += escape?.length ?? character.length
  }
  return decoded
}
