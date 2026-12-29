import { checkTime } from './judging-time.ts'

/**
 * A pattern of the shell (`*` and `?`; any other sign is taken for itself) against a text. It is matched part by part and not as a regular expression, whose time grows with each
 * further `*` until no deadline is looked at any more.
 */

const isAt = (text: string, part: string, at: number): boolean => at + part.length <= text.length && [...part].every((sign, index) => sign === '?' || sign === text[at + index])

/** Where `part` is in the text from `from` on: the first place, or the last one; null when it is nowhere. */
function placeOf(text: string, part: string, from: number, isLast: boolean): number | null {
  if (!part.includes('?')) {
    const at = isLast ? text.lastIndexOf(part) : text.indexOf(part, from)
    return at < from ? null : at
  }
  const end = text.length - part.length
  for (let step = 0; from + step <= end; step += 1) {
    checkTime()
    const at = isLast ? end - step : from + step
    if (isAt(text, part, at)) return at
  }
  return null
}

/** Where the shortest or the longest text that starts at `start` and is of the pattern ends; null when there is none. The parts between two `*` are each taken at their first place, which leaves the most for the ones behind. */
function endOf(text: string, parts: readonly string[], start: number, isLongest: boolean): number | null {
  const [first = '', ...rest] = parts
  if (!isAt(text, first, start)) return null
  let end = start + first.length
  for (const [index, part] of rest.entries()) {
    const at = placeOf(text, part, end, isLongest && index === rest.length - 1)
    if (at === null) return null
    end = at + part.length
  }
  return end
}

const partsOf = (pattern: string): readonly string[] => pattern.split(/\*+/)
const reversed = (text: string): string => text.split('').reverse().join('')

/** The text without the shortest or the longest start that is of the pattern (`${x#…}`, `${x##…}`). */
export const withoutStart = (text: string, pattern: string, isLongest: boolean): string => text.slice(endOf(text, partsOf(pattern), 0, isLongest) ?? 0)

/** The text without the shortest or the longest end that is of the pattern (`${x%…}`, `${x%%…}`). */
export const withoutEnd = (text: string, pattern: string, isLongest: boolean): string => reversed(withoutStart(reversed(text), reversed(pattern), isLongest))

/** The text with `to` in the place of the first, or of each, longest part that is of the pattern (`${x/…/…}`, `${x//…/…}`). */
export function withReplaced(text: string, pattern: string, to: string, isEach: boolean): string {
  const parts = partsOf(pattern)
  const kept: string[] = []
  let from = 0
  while (from < text.length) {
    checkTime()
    const start = placeOf(text, parts[0] as string, from, false)
    const end = start === null ? null : endOf(text, parts, start, true)
    if (start === null || end === null || end === start) break
    kept.push(text.slice(from, start), to)
    from = end
    if (!isEach) break
  }
  return `${kept.join('')}${text.slice(from)}`
}
