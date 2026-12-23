import { realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { checkTime } from './judging-time.ts'
import { patternMatches } from './pattern-reach.ts'
import { bracesExpanded } from './spelled-names.ts'

/**
 * A path for a file that a word names, as the disk reads it. The disk goes up from the folder that a link leads to when `..` stands behind a link to a folder, and `resolve` takes `..`
 * out as text, which names the folder that holds the link: another file than the one that is opened. The folders in front of each `..` are looked at on the disk first, where they are
 * there; what is not there is read as text.
 */

/** The real path of a folder that is there, or the path as it is. */
function physical(path: string): string {
  checkTime()
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

/** The path from the folder, with `..` applied the way the disk applies it, and `.` and empty parts left out. */
export function resolved(folder: string, path: string): string {
  const full = path.startsWith('/') ? path : `${folder}/${path}`
  if (!full.split('/').includes('..')) return resolve(full)
  let current = ''
  for (const segment of full.split('/')) {
    if (segment === '' || segment === '.') continue
    current = segment === '..' ? (current === '' ? '' : dirname(physical(current))) : `${current}/${segment}`
    if (current === '/') current = ''
  }
  return current === '' ? '/' : current
}

/**
 * Every path a word may name from the folder: as the disk reads it, and with `..` taken out as text. The shell hands the word to the disk as it is, while the file tools, and programs that make
 * a path absolute first, take `..` out as text before they open it. The guard does not know which of the two reads a word, so a file is guarded when either of them names it.
 */
export function readingsOf(folder: string, path: string): readonly string[] {
  return [...new Set([resolved(folder, path), resolve(folder, path)])]
}

/** A part of a path that is a pattern or a group (`*`, `?`, `[`, `(`, and `^` and `#` of the extended patterns of zsh). Braces are expanded before the patterns are read. */
const isPatternPart = (part: string): boolean => /[*?[(^#]/.test(part.replaceAll('$()', ''))

/** Whether a part of a path is `..` or may stand for it: a pattern that matches `..` (`.*`, `.?`, `.[.]`), or a group that has it in it. */
const mayBeDots = (part: string): boolean =>
  part === '..' || (isPatternPart(part) && ((/[*?[]/.test(part) && patternMatches(part, '..')) || (/[(^#]/.test(part) && part.includes('..'))))

/**
 * Whether a word has a pattern, braces or a group in a part that is, or comes before, a part that is `..` or may stand for it: the folders it stands for may be links, and the disk goes up
 * from where one of them leads, which is not known.
 */
export function hasPatternBeforeDots(word: string): boolean {
  const written = word.split('/')
  if (written.slice(0, Math.max(written.lastIndexOf('..'), 0)).some((part) => part.includes('{'))) return true
  // The braces come first, as in the shell: each word they make is judged on its own.
  return bracesExpanded(word).some((one) => {
    const parts = one.split('/')
    // A pattern that is the last part and stands for `..` names the folder itself, not a way up from it (`ls .*`); one in front of more path, or a `..` in the last place, is a way up.
    const last = parts.findLastIndex((part, at) => part === '..' || (at < parts.length - 1 && mayBeDots(part)))
    return last >= 0 && parts.slice(0, last + 1).some((part) => part !== '..' && isPatternPart(part))
  })
}

interface Pieces {
  readonly words: readonly string[]
  readonly redirects: readonly string[]
  readonly inputs?: readonly string[]
  readonly scope?: readonly string[]
}

/**
 * Whether a group in parentheses stands in front of a `..`, or has it in it. The reader ends the command at the group (its last word ends in `()`), gives what the group holds as commands
 * of a scope of their own, and what follows the group as the first word of the command after them.
 */
export function hasGroupBeforeDots(commands: readonly Pieces[]): boolean {
  const isCut = ({ words, redirects, inputs }: Pieces): boolean => [words.at(-1) ?? '', ...redirects, ...(inputs ?? [])].some((word) => word.endsWith('()') && !word.endsWith('$()') && !/^\w+\+?=\(\)$/.test(word))
  const inGroup = (command: Pieces | undefined): boolean => command?.scope?.at(-1)?.endsWith('g') === true
  const first = commands.findIndex((command, at) => isCut(command) && inGroup(commands[at + 1]))
  return first !== -1 && commands.slice(first + 1).some((command) => (inGroup(command) ? command.words.length === 1 && mayBeDots(command.words[0] ?? '') : (command.words[0] ?? '').split('/').some(mayBeDots)))
}

/** The options that give a command the folder to run in or to work on, with the form that has the value in the same word (`--chdir=dir`, `-Cdir`). */
const FOLDER_OPTIONS = new Set(['-C', '-D', '--chdir', '--directory', '--work-tree'])

/** The folders a command is given by options (`env -C dir`, `git -C dir`, `tar -C dir`, `make -C dir`): the relative paths among its words may be read from them. */
export function foldersOfOptions(words: readonly string[]): readonly string[] {
  return words.flatMap((word, at) => {
    if (FOLDER_OPTIONS.has(word)) return words[at + 1] === undefined ? [] : [words[at + 1] as string]
    const joined = /^(--chdir|--directory|--work-tree)=(.+)$/s.exec(word) ?? /^(-[CD])(.+)$/s.exec(word)
    return joined === null ? [] : [joined[2] as string]
  })
}

/** The file a `file://` address names (`file:///path`, `file://localhost/path`), or the word as it is. */
export const fileOfAddress = (word: string): string => /^file:\/\/(?:localhost)?(\/.*)$/si.exec(word)?.[1] ?? word
