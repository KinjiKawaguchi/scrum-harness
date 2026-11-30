/**
 * The character rule of a message and of a reply. The text goes into a terminal session, where a control character or a character that reorders or hides a
 * line could change what the agent reads, so a message that holds one is refused, never cleaned up. The set is the one Agency's `is_hidden_char` has
 * (`label-hidden-chars.json`, which a test compares this table with); a message keeps only the line feed and the tab.
 */

/** Inclusive code point ranges. */
const HIDDEN: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x061c, 0x061c],
  [0x180e, 0x180e],
  [0x200b, 0x200b],
  [0x200e, 0x200f],
  [0x2028, 0x2029],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0xe0001, 0xe0001],
]

export const HIDDEN_RANGES = HIDDEN

export const MAX_TEXT_CHARACTERS = 4000

export const isHiddenChar = (codePoint: number): boolean => HIDDEN.some(([from, to]) => codePoint >= from && codePoint <= to)

const isKept = (codePoint: number): boolean => codePoint === 0x0a || codePoint === 0x09

/** Whether a text is not well formed or holds a character the rule refuses (the line feed and the tab are kept). */
export const hasHiddenCharacter = (text: string): boolean =>
  !text.isWellFormed() ||
  [...text].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0
    return isHiddenChar(codePoint) && !isKept(codePoint)
  })

/** What is wrong with a text a person wrote, or null: it is empty or only white space, longer than 4,000 characters, or holds a character the rule refuses. */
export function textProblem(text: string): 'empty' | 'long' | 'character' | null {
  if (!text.isWellFormed()) return 'character'
  const characters = [...text]
  if (text.trim() === '') return 'empty'
  if (characters.length > MAX_TEXT_CHARACTERS) return 'long'
  return hasHiddenCharacter(text) ? 'character' : null
}

/** A label as a line may show it: every hidden character is a `?`, and it is cut at `max` characters. */
export function printable(text: string, max: number): string {
  return [...text.toWellFormed()]
    .map((character) => (isHiddenChar(character.codePointAt(0) ?? 0) ? '?' : character))
    .slice(0, max)
    .join('')
}
