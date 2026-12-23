import { isSameOnDisk } from './disk-names.ts'
import { hasPattern, patternMatches } from './pattern-reach.ts'

/** What a relative path is to a guarded folder, from a working folder that is not known: `reach` is a path that goes into the folder or into one of the folders below it, `hold` one that names the folder or one above it. */
export type Closeness = 'reach' | 'hold'

const isLiteral = (part: string): boolean => part !== '..' && /[^*?[\]{}()]/.test(part)
const isMatch = (part: string, name: string): boolean => (part === '..' ? true : hasPattern(part) ? patternMatches(part, name) : isSameOnDisk(part, name))

/** Whether the names of a relative path, one after the other, are the names on the way down a guarded path from some folder, as far as the names go. */
function followsFrom(parts: readonly string[], names: readonly string[], start: number, closeness: Closeness): boolean {
  let hasLiteral = false
  for (const [at, part] of parts.entries()) {
    const name = names[start + at]
    // The names of the guarded path are used up: the rest of the path is inside it.
    if (name === undefined) return hasLiteral
    if (!isMatch(part, name)) return false
    hasLiteral ||= isLiteral(part)
  }
  // A path that ends where the guarded folder does names it.
  return hasLiteral && (closeness === 'hold' || start + parts.length === names.length)
}

/**
 * Whether a relative path may lead to a guarded folder when the folder it is read from is not known: its names are the names of the folders on the way down to it, from any folder above. A path
 * that is a pattern, or a `..`, alone is not told from any other, and a path with no name written out is left alone.
 */
export function mayLeadTo(path: string, guarded: readonly string[], closeness: Closeness): boolean {
  const parts = path.split('/').filter((part) => part !== '' && part !== '.')
  if (parts.length === 0) return false
  return guarded.some((folder) => {
    const names = folder.split('/').filter((part) => part !== '')
    return names.some((_name, start) => followsFrom(parts, names, start, closeness))
  })
}
