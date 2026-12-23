import { onDisk } from './disk-names.ts'
import { bracesExpanded, MOST_WORDS } from './spelled-names.ts'

/** The text that stands in a path for what the reader did not keep of a group in parentheses (the rest of the name is not known). */
const GROUP = '()'

/** Whether a class can be read as it is; one that cannot (`[z-a]`) stands for any one character. */
function isRegex(source: string): boolean {
  try {
    new RegExp(source)
    return true
  } catch {
    return false
  }
}

/** The regular expression for one segment of a path, as a shell reads a pattern: `*`, `?` and a bracket class. A name that starts with a dot is not matched by a pattern that starts with a wildcard. */
function segmentRegex(segment: string): string {
  let out = segment.startsWith('*') || segment.startsWith('?') || segment.startsWith('[') ? '(?!\\.)' : ''
  for (let index = 0; index < segment.length; index += 1) {
    const c = segment[index] as string
    if (segment.startsWith(GROUP, index)) {
      // What follows a group is not known: anything may.
      return `${out}.*`
    }
    if (c === '*') {
      // `**` goes through folders in zsh; a run of stars is one, so that the expression stays short to match.
      const isDeep = segment[index + 1] === '*'
      while (segment[index + 1] === '*') index += 1
      out += isDeep ? '.*' : '[^/]*'
    } else if (/^\[[!^]?(?:\]|[^\]]*\[[:.=])/.test(segment.slice(index))) return `${out}.*`
    else if (/^[@+!?*]\(\)/.test(segment.slice(index))) return `${out}.*`
    else if (c === '?') out += '[^/]'
    else if (c === '[' && segment.indexOf(']', index + 2) !== -1) {
      const close = segment.indexOf(']', index + 2)
      const body = segment.slice(index + 1, close)
      const isNegated = body.startsWith('!') || body.startsWith('^')
      const made = `[${isNegated ? '^' : ''}${(isNegated ? body.slice(1) : body).replace(/[\\[\]^]/g, '\\$&')}]`
      // A class that is negated or has a range stands for any one character: it is matched by the case of the letters, and what it covers changes when the names are folded.
      out += isRegex(made) && !isNegated && !body.includes('-') ? made : '[^/]'
      index = close
    } else out += c.replace(/[.+^${}()|\\\]/-]/g, '\\$&')
  }
  return out
}

/** The regular expression that a path with patterns in it stands for, matching the whole path. */
function pathRegex(path: string): RegExp {
  const parts: string[] = []
  for (const segment of path.split('/')) {
    parts.push(segmentRegex(segment))
    if (segment.includes(GROUP)) break
  }
  try {
    return new RegExp(`^${parts.join('/')}$`)
  } catch {
    // A class that the translation cannot make: the path may be anything.
    return /^.*$/
  }
}

/** Whether a path has a pattern in it: a wildcard, a bracket class, a group, or braces. */
export const hasPattern = (path: string): boolean => /[*?[{]/.test(path) || path.includes(GROUP)

/** How many segments of `**` a path may have before it is no longer looked at (each one may stand for no folder, so the paths to look at double with every one). */
const MOST_DEEP_STARS = 4

/** The path, and the paths that it makes when any of its `**` segments stands for no folder at all (zsh matches zero folders or more there). */
function withoutDeepStars(path: string): readonly string[] {
  const variants = path.split('/').reduce<readonly (readonly string[])[]>((made, segment) => [...made.map((variant) => [...variant, segment]), ...(/^\*{2,}$/.test(segment) ? made : [])], [[]])
  return variants.map((variant) => variant.join('/'))
}

/**
 * Whether a path with patterns in it may name something that is guarded, from the text alone: the braces are expanded, and then each pattern is matched against the guarded paths
 * (`targets`, a pattern that matches one or a folder above it counts) and the folders of its first segments are matched against the stores (what is in a store is guarded). Braces that make more words than are read count as
 * reaching it, since the words that were cut off are not looked at.
 */
export function patternReaches(path: string, targets: readonly string[], stores: readonly string[]): boolean {
  // The shell matches the pattern with the names as they are written, and the disk takes names for the same that are written another way. A pattern reaches when it matches in
  // any of the readings: as written, with the accents in one piece or in two, or folded as the disk folds names. (Folded alone changes how many characters a name has.)
  return READINGS.some((read) => reaches(read(path), targets.map(read), stores.map(read)))
}

/** The ways to read a name that the pattern and the guarded paths are both put through before they are matched. */
const READINGS: readonly ((text: string) => string)[] = [(text) => text, (text) => text.normalize('NFC'), (text) => text.normalize('NFD'), onDisk, foldedPerCharacter]

/** The name with each character folded as the disk folds it, except one that folds into more than one, which stays as it is: the number of characters is the one the pattern counts. */
function foldedPerCharacter(text: string): string {
  return [...text.normalize('NFC')].map((one) => {
    const folded = onDisk(one).normalize('NFC')
    return [...folded].length === 1 ? folded : one
  }).join('')
}

function reaches(path: string, targets: readonly string[], stores: readonly string[]): boolean {
  const alternatives = bracesExpanded(path)
  if (alternatives.length >= MOST_WORDS) return true
  const deepest = Math.max(...alternatives.map((alternative) => alternative.split('/').filter((segment) => /^\*{2,}$/.test(segment)).length))
  if (deepest > MOST_DEEP_STARS) return true
  return alternatives.flatMap(withoutDeepStars).some((alternative) => {
    const segments = alternative.split('/')
    if (stores.some((store) => segments.length > store.split('/').length && pathRegex(segments.slice(0, store.split('/').length).join('/')).test(store))) return true
    const regex = pathRegex(alternative)
    return targets.some((target) => {
      for (let at = target; at !== '/' && at !== '.' && at !== ''; at = at.slice(0, Math.max(at.lastIndexOf('/'), 0))) if (regex.test(at)) return true
      return false
    })
  })
}
