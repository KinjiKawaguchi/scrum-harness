import { homedir } from 'node:os'
import { sep } from 'node:path'
import { isInsideOnDisk } from './disk-names.ts'
import { readingsOf } from './folder-paths.ts'
import { hasPattern } from './pattern-reach.ts'
import { canonical } from './real-paths.ts'

/** A name behind a `$`, with the signs that zsh takes in front of it, or a parameter of one sign. The digits are read as one number, as zsh does. */
const NAME = /[=~^+]{0,2}(?:[\p{L}_][\p{L}\p{N}_]*|\d+)|[@*#?!$-]/uy
/** The letters behind a colon by which zsh changes what a variable gives. To bash they are a part of the name of the file. */
const CHANGES = /^(?::(?:g?s([^\w\s])(?:(?!\1).)*\1(?:(?!\1).)*\1?|[A-Za-z&]\d*))+/
const CLOSES: ReadonlyMap<string, string> = new Map([['{', '}'], ['(', ')'], ['[', ']']])

/** Where a part in brackets ends, those of its kind inside it counted; the end of the word where nothing closes it. */
function closedAt(word: string, from: number): number {
  const open = word[from] as string
  const close = CLOSES.get(open)
  let depth = 0
  for (let at = from; at < word.length; at += 1) {
    if (word[at] === open) depth += 1
    if (word[at] === close) depth -= 1
    if (depth === 0) return at + 1
  }
  return word.length
}

/** Whether each brace in the text between the braces of a value has its other one there. */
export function isBalanced(inner: string): boolean {
  let depth = 0
  for (const [brace] of inner.matchAll(/[{}]/g)) {
    depth += brace === '{' ? 1 : -1
    if (depth < 0) return false
  }
  return depth === 0
}

/** Where the value ends whose `$` stands in front of `from`, or `from` for a `$` that stands for itself. */
function valueEnd(word: string, from: number): number {
  // The dollar of `$"…"` that zsh leaves in the text stands in front of the value that is in the quotes.
  if (word[from] === '$' && word[from + 1] === '{') return closedAt(word, from + 1)
  if (CLOSES.has(word[from] ?? '')) return closedAt(word, from)
  NAME.lastIndex = from
  const name = NAME.exec(word)?.[0] ?? ''
  let end = from + name.length
  // zsh takes a part of a value by an index behind its name, and a part of that by another one.
  if (/[\p{L}\p{N}_]$/u.test(name)) while (word[end] === '[') end = closedAt(word, end)
  return end
}

/** The parts of a word between its values. */
function partsBetween(word: string): readonly string[] {
  const parts: string[] = []
  let from = 0
  for (let at = word.indexOf('$'); at !== -1; at = word.indexOf('$', at)) {
    const end = valueEnd(word, at + 1)
    if (end > at + 1) {
      parts.push(word.slice(from, at))
      from = end
    }
    at = end
  }
  return [...parts, word.slice(from)]
}

/** What a word names in the part of it that is written out, where it holds a value that the line does not show. */
export type WrittenPart = {
  /**
   * What the word may be: with each value taken out, as it is where the value is empty (two texts where the shells do not agree on where a value ends, none where nothing is left), and, where a
   * way back stands behind a value (`$X/..`), with a name in its place: the way back leads out of any folder that the value names.
   */
  readonly paths: readonly string[]
  /** What stands in front of the first value */
  readonly front: string
}

/** The parts with nothing between them. Two stars at the end of a word that a value stands between (`*$X*`) are one: together they would stand for every folder below. */
function joined(parts: readonly string[]): string {
  const head = parts.slice(0, -1).join('')
  const last = parts.at(-1) ?? ''
  return last === '*' && head.endsWith('*') ? head : head + last
}

const WAY_BACK = /\/\.\.(?=\/|$)/
/** The word with a name in the place of each value up to the last way back, and without the values behind it. */
function withNames(front: string, behind: readonly string[]): readonly string[] {
  const last = behind.findLastIndex((part) => WAY_BACK.test(part))
  return last === -1 ? [] : [[front, ...behind.slice(0, last + 1)].join('_') + behind.slice(last + 1).join('')]
}

/** Whether a part of a word is code or an expression with a mark of a pattern in it (`{print $2}`, `[a-z]$|b`), and no name of a file: it has a space, or the `$` in the word stands for itself. */
const isCode = (part: string, hasValue: boolean): boolean => hasPattern(part) && (!hasValue || /\s/.test(part))

export function writtenPart(word: string): WrittenPart {
  const [front = '', ...behind] = partsBetween(word)
  const emptied = [[front, ...behind], [front, ...behind.map((part) => part.replace(CHANGES, ''))]].map(joined)
  return { paths: [...new Set([...emptied, ...withNames(front, behind)])].filter((one) => one !== '' && !isCode(one, behind.length > 0)), front }
}

/**
 * Whether a folder is the home folder or one above it, by its name or, where a link leads to the home folder, by the place it leads to: a line that names no more than that in front of a value
 * (`~/$X`) names nothing yet.
 */
export const isHomeOrAbove = (folder: string): boolean => folder === sep || [homedir(), canonical(homedir())].some((home) => isInsideOnDisk(home, folder))

/** Whether a path with its values taken out has a pattern that they stand in or in front of, with no more than the home folder before it (`~/$X*`): the pattern alone would stand for every folder. */
export function isWidePattern(path: string, front: string, pattern: RegExp): boolean {
  const at = path.search(pattern)
  return at !== -1 && front.search(pattern) === -1 && isHomeOrAbove(path.slice(0, path.lastIndexOf(sep, at)))
}

const PATTERN = /[*?[{]/
/** The paths that a word with a value in it names in the part that is written out, but for a pattern that would stand for every folder. */
export function pathsWritten(path: string): readonly string[] {
  const { paths, front } = writtenPart(path)
  return paths.filter((one) => !isWidePattern(one, front, PATTERN))
}

/**
 * The folders that a word with a value in it may go to by the part that is written out: those that are on the way to a guarded folder or in it, and below the home folder. A
 * relative word goes nowhere that can be told where `from` is no path. `matching` gives the folders that a pattern names.
 */
export const foldersWritten = (path: string, from: string | null, guarded: readonly string[], matching: (pattern: string) => readonly string[] = () => []): readonly string[] =>
  pathsWritten(path)
    .flatMap((one) => (hasPattern(one) ? matching(one) : one.startsWith(sep) || from?.startsWith(sep) === true ? readingsOf(from ?? sep, one) : []))
    .filter((folder) => !isHomeOrAbove(folder) && guarded.some((one) => isInsideOnDisk(one, folder) || isInsideOnDisk(folder, one)))

/** The name of a variable and nothing else, from its `$` on. */
const ONE_NAME = /^\$[=~^+#]{0,2}[\p{L}_][\p{L}\p{N}_]*$/u
/**
 * A word whose quotes were taken out, with braces around the name of each variable that a quote ended (`"$X"a` is `${X}a`), so that what stands behind it is not read as a part of the name.
 * `seams` are the places in the word where a quote or a backslash may have ended one, in order.
 */
export function withNamesEnded(whole: string, seams: readonly number[]): string {
  // Nothing stands behind a NUL: it ends the word, so no braces are put in behind it.
  const word = whole.includes('${') ? whole : (whole.split('\u0000')[0] as string)
  const parts: string[] = []
  let done = 0
  let looked = 0
  let dollar = -1
  for (const at of seams) {
    const found = word.slice(looked, at).lastIndexOf('$')
    dollar = found === -1 ? dollar : looked + found
    looked = at
    if (dollar === -1 || !/[\p{L}\p{N}_[]/u.test(word[at] ?? '')) continue
    if (ONE_NAME.test(word.slice(dollar, at))) {
      parts.push(word.slice(done, dollar), `\${${word.slice(dollar + 1, at)}}`)
      done = at
    }
    // What stands behind this quote is no part of a name that starts in front of it.
    dollar = -1
  }
  return parts.length === 0 ? word : [...parts, word.slice(done)].join('')
}
