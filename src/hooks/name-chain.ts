import { isSameOnDisk } from './disk-names.ts'
import { hasPattern, patternMatches } from './pattern-reach.ts'

/**
 * What a relative path is to a guarded folder, from a working folder that is not known: `inside` is a path that goes into the folder, `reach` one that names the folder too, and `hold` one that
 * names the folder or one above it.
 */
export type Closeness = 'inside' | 'reach' | 'hold'

/** Whether a part of a path has a letter or a digit that is written out. What stands in a class (`[a-z]`) is not, and neither is a part with a bracket that is not closed in it, as code of `sed` is once it is cut at each `/`. */
function isLiteral(part: string): boolean {
  const outside = part.replace(/\[[^\]]*\]/g, '')
  return !/[[\]]/.test(outside) && /[\p{L}\p{N}]/u.test(outside)
}
const isMatch = (part: string, name: string): boolean => (part === '..' ? true : hasPattern(part) ? patternMatches(part, name) : isSameOnDisk(part, name))

/** How many names of a path have to be names on the way: one alone (`app`, `share`) is the name of a folder in many a project. */
const LEAST_NAMES = 2

/** Whether the names of a relative path, one after the other, are the names on the way down a guarded path from some folder, as far as the names go. */
function followsFrom(parts: readonly string[], names: readonly string[], start: number, closeness: Closeness, least: number): boolean {
  let named = 0
  for (const [at, part] of parts.entries()) {
    const name = names[start + at]
    // The names of the guarded path are used up, or a `**` stands for any number of them: the rest of the path may be inside it.
    if (name === undefined || /^\*{2,}$/.test(part)) return named >= least
    if (!isMatch(part, name)) return false
    if (isLiteral(part)) named += 1
  }
  // A path that ends where the guarded folder does names it.
  return named >= least && (closeness === 'hold' || (closeness === 'reach' && start + parts.length === names.length))
}

/** The names of a path as they are written, and as they are when each `..` takes the name in front of it away; what stands in front of the last `..` may lead anywhere (a link), so the names behind it are read alone too. */
function namesRead(path: string): readonly (readonly string[])[] {
  const parts = path.split('/').filter((part) => part !== '' && part !== '.')
  if (!parts.includes('..')) return [parts]
  const taken = parts.reduce<readonly string[]>((kept, part) => (part === '..' ? kept.slice(0, -1) : [...kept, part]), [])
  return [parts, taken, parts.slice(parts.lastIndexOf('..') + 1)]
}

/**
 * Whether a relative path may lead to a guarded folder when the folder it is read from is not known: its names are the names of the folders on the way down to it, from any folder above. A path
 * is told by the names in it that are written out, in full or in part: a `*` and a `..` stand for any name and say nothing, and one name alone is left alone.
 */
export function mayLeadTo(path: string, guarded: readonly string[], closeness: Closeness, least: number = LEAST_NAMES): boolean {
  const read = namesRead(path).filter((parts) => parts.length > 0)
  return guarded.some((folder) => {
    const names = folder.split('/').filter((part) => part !== '')
    return read.some((parts) => names.some((_name, start) => followsFrom(parts, names, start, closeness, least)))
  })
}
