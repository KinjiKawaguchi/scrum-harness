import { checkTime } from './judging-time.ts'

/**
 * Matching a name with a shell's pattern in a time that its length holds. A regular expression with many stars tries every way to share the name among them, which no deadline can
 * stop in the middle; here each character of the name is looked at once for each piece of the pattern.
 */

/** A piece of a pattern: one character, any number of characters, or a place where no dot may stand (a wildcard at the start of a name). */
export type Piece = { readonly kind: 'one' | 'many'; readonly takes: (character: string) => boolean } | { readonly kind: 'no-dot' }

export const inName = (character: string): boolean => character !== '/'
export const anywhere = (character: string): boolean => !/[\n\r\u2028\u2029]/.test(character)
export const ANY_IN_NAME: Piece = { kind: 'one', takes: inName }
export const MANY_IN_NAME: Piece = { kind: 'many', takes: inName }
export const MANY_ANYWHERE: Piece = { kind: 'many', takes: anywhere }
/** The characters of a text, a letter outside the first Unicode plane (some kanji, an emoji) being one, as the shells count them. */
export const charactersOf = (text: string): readonly string[] => Array.from(text)
export const itself = (text: string): readonly Piece[] => charactersOf(text).map((wanted) => ({ kind: 'one', takes: (character) => character === wanted }))

/** Whether the pattern is the whole text. */
export function matchesWhole(pieces: readonly Piece[], text: string): boolean {
  /** The places in the pattern that can be reached without a character: past a `many`, and past a `no-dot` where no dot is next. */
  const reached = (places: ReadonlySet<number>, next: string | undefined): ReadonlySet<number> => {
    const all = new Set(places)
    // A set is walked in the order its members came in, with those added on the way.
    for (const place of all) {
      const piece = pieces[place]
      if (piece?.kind === 'many' || (piece?.kind === 'no-dot' && next !== '.')) all.add(place + 1)
    }
    return all
  }
  const characters = charactersOf(text)
  let places = reached(new Set([0]), characters[0])
  for (let at = 0; at < characters.length && places.size > 0; at += 1) {
    checkTime()
    const character = characters[at] as string
    const after = new Set<number>()
    for (const place of places) {
      const piece = pieces[place]
      if (piece === undefined || piece.kind === 'no-dot' || !piece.takes(character)) continue
      after.add(piece.kind === 'many' ? place : place + 1)
    }
    places = reached(after, characters[at + 1])
  }
  return places.has(pieces.length)
}
