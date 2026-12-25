import { realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { onDisk } from './disk-names.ts'
import { foldersGivenInFront, foldersOfFound } from './front-forms.ts'
import { checkTime } from './judging-time.ts'
import { patternMatches } from './pattern-reach.ts'
import type { SimpleCommand } from './shell-words.ts'
import { bracesExpanded } from './spelled-names.ts'
import { foldersOfWindows, opensAWindow } from './window-lines.ts'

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

/** Whether a part of a path is `..` or may stand for it: a pattern that matches `..` (`.*`, `.?`, `.[.]`). */
const mayBeDots = (part: string): boolean => part === '..' || (/[*?[]/.test(part) && patternMatches(part, '..'))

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

/** The words of a command in which the shell expands something as the line is read. Any other stands in quotes, or has nothing to expand. */
export const wordsExpanded = (command: SimpleCommand): ReadonlySet<string> => new Set((command.expanding ?? []).map((at) => command.words[at] ?? ''))

/**
 * Whether a word in quotes has a pattern in front of a `..`, and what follows leads on to one of the folders by its text: the line may hand it to a shell later (a variable is set to it and used).
 * The code of sed or a message with such text in it leads to none.
 */
export function isLaterPattern(word: string, folders: readonly string[]): boolean {
  // A variable without quotes is split at its spaces.
  if (/\s/.test(word)) return word.trim().split(/\s+/).some((one) => isLaterPattern(one, folders))
  const parts = word.split('/')
  const last = parts.lastIndexOf('..')
  if (last <= 0 || !parts.slice(0, last).some((part) => /[*?[{]/.test(part))) return false
  const rest = parts.slice(last + 1).filter((part) => part !== '' && part !== '.')
  // With nothing after it the word is a folder above, unless it is a replacement of sed (`s/[0-9]/../`).
  if (rest.length === 0) return !(/(?:^|[^A-Za-z])s$/.test(parts[0] ?? '') && last === parts.length - 2)
  // Any part counts, not the first alone: a link may stand in front of the one that is the folder's (`../../link/.local`).
  return folders.some((folder) => folder.split('/').some((part) => part !== '' && rest.some((one) => patternMatches(onDisk(one.replaceAll('\\', '')), onDisk(part)))))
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
  // The command that is cut may stand in a group itself (`(cat (a)/../x)`): what is as deep as it, or less deep, comes after the group, and what is deeper is in it.
  const depth = commands[first]?.scope?.length ?? 0
  return first !== -1 && commands.slice(first + 1).some(({ words, scope }) => ((scope?.length ?? 0) > depth ? words.length === 1 && mayBeDots(words[0] ?? '') : (words[0] ?? '').split('/').slice(1).some(mayBeDots)))
}

/** The options that give a command the folder to run in or to work on, with the form that has the value in the same word (`--chdir=dir`, `-Cdir`). */
const FOLDER_OPTIONS = new Set(['-C', '-D', '--chdir', '--cwd', '--dir', '--directory', '--work-tree'])

/** The folders a command is given by options (`env -C dir`, `git -C dir`, `tar -C dir`, `make -C dir`): the relative paths among its words may be read from them. */
export function foldersOfOptions(words: readonly string[], withLogins = true): readonly string[] {
  const inFront = foldersGivenInFront(words, withLogins)
  const given = words.flatMap((word, at) => {
    if (FOLDER_OPTIONS.has(word)) return words[at + 1] === undefined ? [] : [words[at + 1] as string]
    const joined = /^(--chdir|--cwd|--dir|--directory|--work-tree)=(.+)$/s.exec(word) ?? /^(-[CD])(.+)$/s.exec(word)
    const folder = joined?.[2] ?? inFront[at] ?? null
    return folder === null ? [] : [folder]
  })
  return opensAWindow(words) ? [...new Set([...given, ...foldersItStartsIn(words)])] : given
}

/** The options by which a program is told the folder that it starts another one in. More names than above: here a folder too many only adds a place that a text is judged in. */
const STARTS_IN = /^(-[CD]|--(?:chdir|directory|cwd|wd|dir|prefix|work-?dir|working-dir(?:ectory)?))(?:=(.+))?$/s

/** The folders in which a command may start what it hands on (`env -C dir sh -c '…'`, `parallel --wd dir '…'`, `tmux new-window -c dir '…'`). */
export function foldersItStartsIn(words: readonly string[]): readonly string[] {
  const inFront = foldersGivenInFront(words)
  const given = words.flatMap((word, at) => {
    const found = STARTS_IN.exec(word)
    const ofOption = found === null ? /^-[CD](.+)$/s.exec(word)?.[1] : (found[2] ?? words[at + 1])
    const folder = ofOption ?? inFront[at] ?? null
    return folder === null ? [] : [folder]
  })
  return [...given, ...foldersOfFound(words), ...foldersOfWindows(words)]
}

/**
 * The folders that options one after another lead to from a folder: each of them on its own, and each from the one before it (`git -C a -C b`, `env -C a env -C b`). From no folder, only whole paths count.
 * They are made one at a time, so that who takes them may stop.
 */
export function* ledByOptions(folder: string | null, given: readonly string[], cut: (folder: string) => string = (one) => one): Generator<string, void> {
  let last = folder
  for (const one of given) {
    checkTime()
    if (folder !== null || one.startsWith('/')) yield resolved(folder ?? '/', one)
    if (last !== null || one.startsWith('/')) last = cut(resolved(last ?? '/', one))
    if (last !== null) yield last
  }
}

/** The file that an address names (`file:/path`, `file:///path`, `file://localhost/path`, with `%2e` for a letter), or the word as it is. */
export function fileOfAddress(word: string): string {
  // `fileb://` is the form that some command lines give for a file of bytes; a home folder may stand behind the slashes.
  const path = /^fileb?:\/\/(~(?:\/.*)?)$/si.exec(word)?.[1] ?? /^file:(?:\/\/[^/$]*)?([/$].*)$/si.exec(word)?.[1]
  return path?.replace(/%([0-9a-f]{2})/gi, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16))) ?? word
}
