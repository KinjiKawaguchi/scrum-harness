import { homedir, tmpdir } from 'node:os'
import { basename } from 'node:path'
import type { SimpleCommand } from './shell-words.ts'

/**
 * The places of a line that a shell takes from a variable without naming it: `~` is what `HOME` holds, a `cd` with nothing behind it goes there, and a `cd` to a name looks for it in the
 * folders of `CDPATH`. Where the line sets the variable, each is written out as the variable, so that it is judged with the values the line gives it as `$HOME` is.
 */

type Values = ReadonlyMap<string, readonly string[]>

/** The folder for files that do not stay, without a slash at its end. */
export const temporaryFolder = (): string => (process.env.TMPDIR ?? tmpdir()).replace(/\/$/, '')

/** What a variable that the guard knows holds before the line: a text the line makes of it (`HOME=$HOME/a`, `HOME+=/a`) starts from there. */
export const heldBefore = (name: string): readonly string[] => (name === 'HOME' ? [homedir()] : name === 'TMPDIR' ? [temporaryFolder()] : [])

/** A tilde that a shell reads as the home folder: at the start of a word, and behind the sign of an assignment or of a list of folders. */
const TILDE = /(?<=^|[=:])~(?=\/|$)/g

/** A word with `$HOME` for each such tilde, or null where the line does not set the variable or the word has none. */
export function withHomeNamed(word: string, values: Values): string | null {
  if (!values.has('HOME') || word.search(TILDE) === -1) return null
  return word.replace(TILDE, () => '$HOME')
}

const isOption = (word: string): boolean => /^-./.test(word)
/** The variables that hold the folders in which a `cd` looks for a name: one text with colons, and in zsh a list. */
const SEARCH_PATHS = ['CDPATH', 'cdpath']
/** The commands that go to a folder, or home with nothing behind them. `chdir` is another name of `cd` in zsh. */
const GOES = new Set(['cd', 'chdir', 'pushd'])

/** The commands that a `cd` stands for by what the line sets: to the home folder, or to a name in one of the folders it is looked for in. The command itself is the first. */
export function withWaysNamed(command: SimpleCommand, words: readonly string[], values: Values): readonly SimpleCommand[] {
  const name = basename(words[0] ?? '')
  if (!GOES.has(name)) return [command]
  const target = words.slice(1).find((word) => !isOption(word))
  // `pushd` alone goes home in zsh, and in bash to the folder that it left, so it is kept as it is too.
  if (target === undefined) return !values.has('HOME') ? [command] : [...(name === 'pushd' ? [command] : []), { ...command, words: [...command.words, '$HOME'] }]
  if (/^(?:\.{0,2}\/|\.{1,2}$|[~$])/.test(target)) return [command]
  const folders = SEARCH_PATHS.flatMap((path) => values.get(path) ?? []).flatMap((text) => text.split(':')).filter((folder) => folder !== '')
  const at = command.words.lastIndexOf(target)
  return [command, ...folders.map((folder) => ({ ...command, words: command.words.map((word, index) => (index === at ? `${folder}/${target}` : word)) }))]
}

/** Whether a line sets one of the variables that a place may be taken from without naming it. */
export const setsAWay = (commands: readonly SimpleCommand[]): boolean => commands.some(({ words }) => words.some((word) => /^(?:HOME|CDPATH|cdpath)(?:\+?=|$)/.test(word)))
