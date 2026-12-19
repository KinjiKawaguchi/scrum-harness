/**
 * The character rule of a message and of a reply. The text goes into a terminal session, where a control character or a character that reorders or hides a
 * line could change what the agent reads, so a message that holds one is refused, never cleaned up. The set is the one Agency's `is_hidden_char` has
 * (`label-hidden-chars.json`, which a test compares this table, its kept sequences and its cases with); a message keeps only the line feed and the tab.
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
  [0xe0020, 0xe007f],
]

/**
 * The only places where tag characters stay: the three subdivision flags Unicode recommends (England, Scotland, Wales), as exact sequences (a black flag, the
 * tag letters, the cancel tag). A text is judged by walking it and passing over one of them whole; every other character is judged on its own, so a tag character
 * next to a flag, or inside one, is hidden, and so is a flag of any other subdivision. The same as `keptSequences` of the shared sample.
 */
export const KEPT_SEQUENCES: readonly (readonly number[])[] = [
  [0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f],
  [0x1f3f4, 0xe0067, 0xe0062, 0xe0073, 0xe0063, 0xe0074, 0xe007f],
  [0x1f3f4, 0xe0067, 0xe0062, 0xe0077, 0xe006c, 0xe0073, 0xe007f],
]

export const HIDDEN_RANGES = HIDDEN

export const MAX_TEXT_CHARACTERS = 4000

export const isHiddenChar = (codePoint: number): boolean => HIDDEN.some(([from, to]) => codePoint >= from && codePoint <= to)

const isKept = (codePoint: number): boolean => codePoint === 0x0a || codePoint === 0x09

/** Each character of a text with whether it is hidden: a kept sequence is passed over whole, and every other character is judged on its own. */
export function judged(text: string): readonly { readonly character: string; readonly isHidden: boolean }[] {
  const characters = [...text]
  const points = characters.map((character) => character.codePointAt(0) ?? 0)
  const result: { readonly character: string; readonly isHidden: boolean }[] = []
  for (let index = 0; index < characters.length; ) {
    const sequence = KEPT_SEQUENCES.find((one) => one.every((point, offset) => points[index + offset] === point))
    const length = sequence?.length ?? 1
    for (let offset = 0; offset < length; offset += 1) result.push({ character: characters[index + offset] as string, isHidden: sequence === undefined && isHiddenChar(points[index + offset] as number) })
    index += length
  }
  return result
}

/** Whether a text is not well formed or holds a character the rule refuses (the line feed and the tab are kept). */
export const hasHiddenCharacter = (text: string): boolean => !text.isWellFormed() || judged(text).some(({ character, isHidden }) => isHidden && !isKept(character.codePointAt(0) ?? 0))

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
  return judged(text.toWellFormed())
    .map(({ character, isHidden }) => (isHidden ? '?' : character))
    .slice(0, max)
    .join('')
}
