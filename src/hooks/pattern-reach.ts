import { onDisk } from './disk-names.ts'
import { ANY_IN_NAME, itself, MANY_ANYWHERE, MANY_IN_NAME, matchesWhole, type Piece } from './glob-match.ts'
import { checkTime } from './judging-time.ts'
import { bracesExpanded, MOST_WORDS } from './spelled-names.ts'

/** The text that stands in a path for what the reader did not keep of a group in parentheses (the rest of the name is not known). */
export const GROUP = '()'

/** Whether a class can be read as it is; one that cannot (`[z-a]`) stands for any one character. */
function isRegex(source: string): boolean {
  try {
    new RegExp(source, 'u')
    return true
  } catch {
    return false
  }
}

/** The pieces of one segment of a path, as a shell reads a pattern: `*`, `?` and a bracket class; `null` for a bracket that is not closed in the segment, which the shells read in different ways. A name that starts with a dot is not matched by a pattern that starts with a wildcard. */
function segmentPieces(segment: string): readonly Piece[] | null {
  const out: Piece[] = segment.startsWith('*') || segment.startsWith('?') || segment.startsWith('[') ? [{ kind: 'no-dot' }] : []
  for (let index = 0; index < segment.length; index += 1) {
    const c = segment[index] as string
    // What follows a group is not known: anything may.
    if (segment.startsWith(GROUP, index)) return [...out, MANY_ANYWHERE]
    if (c === '*') {
      // `**` goes through folders in zsh; a run of stars is one.
      const isDeep = segment[index + 1] === '*'
      while (segment[index + 1] === '*') index += 1
      out.push(isDeep ? MANY_ANYWHERE : MANY_IN_NAME)
    } else if (/^\[[!^]?(?:\]|[^\]]*\[[:.=])/.test(segment.slice(index)) || /^[@+!?*]\(\)/.test(segment.slice(index))) return [...out, MANY_ANYWHERE]
    else if (c === '?') out.push(ANY_IN_NAME)
    else if (c === '[' && segment.indexOf(']', index + 2) !== -1) {
      const close = segment.indexOf(']', index + 2)
      // The reader takes a backslash out of a word, so a `]` that stood behind one is no longer told from the one that closes the class: what is behind a class that has another `]` after it may be any name.
      if (segment.indexOf(']', close + 1) !== -1) return [...out, MANY_IN_NAME]
      const body = segment.slice(index + 1, close)
      const isNegated = body.startsWith('!') || body.startsWith('^')
      const made = `[${isNegated ? '^' : ''}${(isNegated ? body.slice(1) : body).replace(/[\\[\]^]/g, '\\$&')}]`
      // A class that is negated or has a range stands for any one character: it is matched by the case of the letters, and what it covers changes when the names are folded.
      if (isRegex(made) && !isNegated && !body.includes('-')) {
        const oneOf = new RegExp(made, 'u')
        out.push({ kind: 'one', takes: (character) => oneOf.test(character) })
      } else out.push(ANY_IN_NAME)
      index = close
    } else if (c === '[') return null
    else {
      // A letter outside the first Unicode plane is two units of the text and one character of the pattern.
      const letter = String.fromCodePoint(segment.codePointAt(index) as number)
      out.push(...itself(letter))
      index += letter.length - 1
    }
  }
  return out
}

/** Where the class that starts at a bracket ends, as zsh reads it: a `]` in front is a member, and so are a character behind a backslash and a named class (`[:alpha:]`, whose name may hold any character but `]`); -1 for one that is not closed. */
function endOfClass(text: string, from: number): number {
  checkTime()
  let at = from + (/[!^]/.test(text[from + 1] ?? '') ? 2 : 1)
  if (text[at] === ']') at += 1
  while (at < text.length && text[at] !== ']') {
    const named = text[at] === '[' && /[:.=]/.test(text[at + 1] ?? '') ? /^\[([:.=])[^\]]{0,64}?\1\]/.exec(text.slice(at, at + 72)) : null
    at += named !== null ? named[0].length : text[at] === '\\' ? 2 : 1
  }
  return at < text.length ? at : -1
}

/**
 * The path as a shell reads the brackets in it, for one that reads a class over a `/` and for one that does not: a bracket that is not closed is the letter it is, and `?` stands for a class
 * that has a `/` or a backslash in it. Any other class stays as it is, with the brackets that are members of it.
 */
function withBracketsRead(path: string, isOverSlashes: boolean): string {
  const out: string[] = []
  const last = path.lastIndexOf(']')
  for (let at = 0; at < path.length; at += 1) {
    if (path[at] !== '[') {
      out.push(path[at] as string)
      continue
    }
    const end = at < last ? endOfClass(path, at) : -1
    const text = path.slice(at, end + 1)
    if (end === -1 && isOverSlashes && /^\[[!^]\]/.test(path.slice(at, at + 3))) {
      // zsh takes `[^]` for any character where no other `]` closes it.
      out.push('?')
      at += 2
    } else if (end === -1 || (text.includes('/') && !isOverSlashes)) out.push('[[]')
    else {
      out.push(/[/\\]/.test(text) ? '?' : text)
      at = end
    }
  }
  return out.join('')
}

/**
 * What a path with a bracket in it is to the shells: bash takes a bracket that is not closed in its segment for the letter it is (`[^` and `]*` are the segments of `[^/]*`), and zsh reads a class
 * over the `/` in it (`h[^/]me` is `home`). Any other path is itself.
 */
export function bracketReadings(path: string): readonly string[] {
  return path.includes('[') ? [...new Set([withBracketsRead(path, false), withBracketsRead(path, true)])] : [path]
}

/** Whether the path with patterns in it is the whole of a target. One with a segment that cannot be read may be anything. */
function pathMatcher(path: string): (target: string) => boolean {
  const pieces: Piece[] = []
  for (const [at, segment] of path.split('/').entries()) {
    if (at > 0) pieces.push(...itself('/'))
    const read = segmentPieces(segment)
    if (read === null) return () => true
    for (const piece of read) pieces.push(piece)
    if (segment.includes(GROUP)) break
  }
  return (target) => matchesWhole(pieces, target)
}

/** Whether a pattern is the whole of a name (or of a path). */
export const patternMatches = (pattern: string, name: string): boolean => pathMatcher(pattern)(name)

/** Whether a path has a pattern in it: a wildcard, a bracket class, a group, or braces. */
export const hasPattern = (path: string): boolean => /[*?[{]/.test(path) || path.includes(GROUP)

/** How many segments of `**` a path may have before it is no longer looked at (each one may stand for no folder, so the paths to look at double with every one). */
const MOST_DEEP_STARS = 4

/** The path, and the paths that it makes when any of its `**` segments stands for no folder at all (zsh matches zero folders or more there). */
function withoutDeepStars(path: string): readonly string[] {
  // Each is kept as the text so far (`null` for none), so that a path of many folders is not copied once for each of them.
  const variants = path.split('/').reduce<readonly (string | null)[]>((made, segment) => [...made.map((text) => (text === null ? segment : `${text}/${segment}`)), ...(/^\*{2,}$/.test(segment) ? made : [])], [null])
  return variants.map((text) => text ?? '')
}

/**
 * Whether a path with patterns in it may name something that is guarded, from the text alone: the braces are expanded, and then each pattern is matched against the guarded paths
 * (`targets`, a pattern that matches one or a folder above it counts) and the folders of its first segments are matched against the stores (what is in a store is guarded). Braces that make more words than are read count as
 * reaching it, since the words that were cut off are not looked at.
 */
export function patternReaches(path: string, targets: readonly string[], stores: readonly string[]): boolean {
  // The shell matches the pattern with the names as they are written, and the disk takes names for the same that are written another way. A pattern reaches when it matches in
  // any of the readings: as written, with the accents in one piece or in two, or folded as the disk folds names. (Folded alone changes how many characters a name has.)
  const readings = [...targets, ...stores].every(isAscii) ? READINGS : [...READINGS, ...BYTE_READINGS]
  return readings.some((read) => reaches(read(path), targets.map(read), stores.map(read)))
}

/** The name as the bytes of its UTF-8 text, a byte being one character: how a shell that has no multibyte locale counts the characters of a name (`?` is one byte there). */
const bytesOf = (text: string): string => Buffer.from(text, 'utf8').toString('latin1')

/** The ways to read a name that the pattern and the guarded paths are both put through before they are matched. */
const READINGS: readonly ((text: string) => string)[] = [(text) => text, (text) => text.normalize('NFC'), (text) => text.normalize('NFD'), onDisk, foldedPerCharacter]

/** The same for the bytes of a name. Where the guarded paths are plain ASCII a byte is a character, so these say nothing that the others do not, and are left out for the time they take. */
const BYTE_READINGS: readonly ((text: string) => string)[] = [bytesOf, (text) => bytesOf(text.normalize('NFC')), (text) => bytesOf(text.normalize('NFD'))]
const isAscii = (text: string): boolean => !/[^\0-\x7f]/.test(text)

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
    if (stores.some((store) => segments.length > store.split('/').length && pathMatcher(segments.slice(0, store.split('/').length).join('/'))(store))) return true
    const isNamed = pathMatcher(alternative)
    return targets.some((target) => {
      for (let at = target; at !== '/' && at !== '.' && at !== ''; at = at.slice(0, Math.max(at.lastIndexOf('/'), 0))) if (isNamed(at)) return true
      return false
    })
  })
}
