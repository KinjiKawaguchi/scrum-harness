/**
 * The programs that take the names of files from a list, each with the option that names the list, as its own documentation says it, and the command it comes to with those names
 * written out. The words that are written are already quoted for a line of shell.
 */

import { toolOf } from './tool-names.ts'

/** Where a list stands: on the input of the command, or in a file. */
export type ListPlace = '-' | { readonly file: string }

/** How a list is cut into names: by the rules of `xargs`, into lines, or as the lines of checksums that hold a name each. */
export type ListForm = 'words' | 'lines' | 'sums'

/** The words of the command with the names in place of the list: `quoted` are the words of the command as they are written in a line. */
type Written = (quoted: readonly string[], names: readonly string[]) => readonly string[]

export type Taking = {
  readonly place: ListPlace
  readonly form: ListForm
  /** Whether a NUL ends each name. */
  readonly isNul: boolean
  readonly written: Written
}

type Found = { readonly value: string; readonly at: readonly number[] }

/** The value of the first option that the pattern matches: stuck to it, or in the next word. */
function optionAt(words: readonly string[], pattern: RegExp): Found | null {
  for (const [at, word] of words.entries()) {
    const match = pattern.exec(word)
    if (match === null) continue
    const stuck = match[1] ?? ''
    return stuck !== '' ? { value: stuck, at: [at] } : { value: words[at + 1] ?? '-', at: [at, at + 1] }
  }
  return null
}

const placeOf = (path: string): ListPlace => (path === '-' || path === '/dev/stdin' || path === '/dev/fd/0' ? '-' : { file: path })
const hasWord = (words: readonly string[], pattern: RegExp): boolean => words.some((word) => pattern.test(word))
const without = (quoted: readonly string[], drop: readonly number[]): readonly string[] => quoted.filter((_, at) => !drop.includes(at))

/** The names behind the command, without the words at the places given. */
const atEnd = (drop: readonly number[]): Written => (quoted, names) => [...without(quoted, drop), ...names]

/** The names in front of the last word, which is where they go to. */
const beforeLast = (drop: readonly number[]): Written => (quoted, names) => {
  const kept = without(quoted, drop)
  return [...kept.slice(0, -1), ...names, ...kept.slice(-1)]
}

const flagged = (words: readonly string[], flag: RegExp, form: ListForm, isNul: boolean, written: (at: number) => Written = (at) => atEnd([at])): Taking | null => {
  const at = words.findIndex((word) => flag.test(word))
  return at === -1 ? null : { place: '-', form, isNul, written: written(at) }
}

const named = (found: Found | null, form: ListForm, isNul: boolean): Taking | null => (found === null ? null : { place: placeOf(found.value), form, isNul, written: atEnd(found.at) })

const tar = (words: readonly string[]): Taking | null => named(optionAt(words, /^(?:-[A-Za-z]*?T|--files-from=?)(.*)$/), 'lines', hasWord(words, /^--null$/))

/** `cpio -o` reads the files it is given into an archive, and `cpio -p dir` copies them there. */
function cpio(words: readonly string[]): Taking | null {
  const isPassing = hasWord(words, /^-[A-Za-z]*p|^--pass-through$/)
  if (!isPassing && !hasWord(words, /^-[A-Za-z]*o|^--create$/)) return null
  const written: Written = (quoted, names) => (isPassing ? ['cp', ...names, ...quoted.slice(-1)] : ['cat', ...names])
  return { place: '-', form: 'lines', isNul: hasWord(words, /^(?:-[A-Za-z]*0|--null)/), written }
}

/** `rsync --files-from` reads the names from the source folder: each is written under it. */
function rsync(words: readonly string[]): Taking | null {
  const found = optionAt(words, /^--files-from=?(.*)$/)
  if (found === null) return null
  const written: Written = (quoted, names) => {
    const kept = without(quoted, found.at)
    if (kept.length < 3) return [...kept, ...names]
    const source = kept.at(-2) as string
    const root = source.endsWith("/'") || source.endsWith('/') ? source : `${source}/`
    return [...kept.slice(0, -2), ...names.map((name) => `${root}${name}`), ...kept.slice(-1)]
  }
  return { place: placeOf(found.value), form: 'lines', isNul: hasWord(words, /^(?:--from0|-[A-Za-z]*0)/), written }
}

/** The subcommands of git that take `--pathspec-from-file`, and those that take names on their input. */
const GIT_PATHSPEC = /^(?:add|rm|checkout|restore|reset|commit|stash)$/
const GIT_STDIN = /^(?:hash-object|update-index|check-attr|check-ignore)$/

function git(words: readonly string[]): Taking | null {
  const sub = words.find((word, at) => at > 0 && !word.startsWith('-') && !/^(?:-C|-c|--git-dir|--work-tree)$/.test(words[at - 1] ?? '')) ?? ''
  if (GIT_STDIN.test(sub)) return flagged(words, /^--stdin(?:-paths)?$/, 'lines', hasWord(words, /^-z$/))
  return GIT_PATHSPEC.test(sub) ? named(optionAt(words, /^--pathspec-from-file=?(.*)$/), 'lines', hasWord(words, /^--pathspec-file-nul$/)) : null
}

/** `sha256sum -c list` and `shasum -c list`: the files whose names stand in the list are read. */
function sums(words: readonly string[]): Taking | null {
  if (!hasWord(words, /^(?:-[A-Za-z]*c|--check)$/)) return null
  const at = words.findIndex((word, index) => index > 0 && (word === '-' || !word.startsWith('-')) && !/^(?:-a|--algorithm)$/.test(words[index - 1] ?? ''))
  const drop = words.flatMap((word, index) => (index === at || /^(?:-[A-Za-z]*c|--check)$/.test(word) ? [index] : []))
  return { place: at === -1 ? '-' : placeOf(words[at] as string), form: 'sums', isNul: false, written: atEnd(drop) }
}

/** An operand `@file` that names a list of names. */
function atList(words: readonly string[]): Taking | null {
  const at = words.findIndex((word, index) => index > 0 && /^@./.test(word))
  return at === -1 ? null : { place: placeOf((words[at] as string).slice(1)), form: 'lines', isNul: false, written: atEnd([at]) }
}

type Taker = (words: readonly string[]) => Taking | null

const nulList: Taker = (words) => named(optionAt(words, /^--files0-from=?(.*)$/), 'lines', true)
/** The copy programs of the cloud that read the names to copy from their input. */
const fromInput = (flag: RegExp): Taker => (words) => flagged(words, flag, 'lines', false, (at) => beforeLast([at]))

const TAKERS: ReadonlyMap<string, Taker> = new Map<string, Taker>([
  ['tar', tar], ['bsdtar', tar], ['gtar', tar],
  ['zip', (words) => flagged(words, /^-[A-Za-z]*@$/, 'lines', false)],
  ['cpio', cpio],
  ['pax', (words) => (hasWord(words, /^-[A-Za-z]*w/) ? { place: '-', form: 'lines', isNul: false, written: atEnd([]) } : null)],
  ['git', git],
  ['rsync', rsync],
  ['sort', nulList], ['wc', nulList], ['du', nulList],
  ['sha1sum', sums], ['sha224sum', sums], ['sha256sum', sums], ['sha384sum', sums], ['sha512sum', sums], ['md5sum', sums], ['shasum', sums],
  ['file', (words) => named(optionAt(words, /^(?:-f|--files-from=?)(.*)$/), 'lines', false)],
  ['ctags', (words) => named(optionAt(words, /^-L(.*)$/), 'lines', false)],
  ['gsutil', fromInput(/^-I$/)],
  ['gcloud', fromInput(/^(?:-I|--read-paths-from-stdin)$/)],
  ['7z', atList], ['7za', atList], ['7zz', atList],
])

/** What a command takes from a list, or null where it takes none. The words are those of the program, its name first. */
export const takingOf = (words: readonly string[]): Taking | null => TAKERS.get(toolOf(words[0] ?? ''))?.(words) ?? null
