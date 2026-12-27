import { homedir } from 'node:os'
import { basename, resolve } from 'node:path'
import type { Paths } from '../store.ts'
import { foldersWritten } from './written-part.ts'
import { hasPattern } from './pattern-reach.ts'
import { effective, nonOptions } from './command-reach.ts'
import { nameOf } from './disk-names.ts'
import { foldersMatching } from './pattern-folders.ts'
import { resolved } from './folder-paths.ts'
import { type SimpleCommand } from './shell-words.ts'
import { expanded, NONE, UNTRACED } from './kept-paths.ts'

/** Where a line moves the folder it runs in: what each `cd` leads to, and where that cannot be told. */

/** Where a `cd` (or `pushd`) goes, when it is a place a path can be told from: an absolute path, or one under the directory an earlier `cd` went to. */
/** The words that run a file, a function or a string in this shell, which can move the working folder where the line does not say: `source`, `.`, `eval`, `builtin`, `command`, `trap`, `exec` and `function`. */
const FOLDER_MOVERS = new Set(['source', '.', 'eval', 'builtin', 'command', 'trap', 'exec', 'function', 'coproc'])
export const movesFolderUntraceably = (command: SimpleCommand): boolean => FOLDER_MOVERS.has(nameOf(effective(command.words)[0] ?? ''))

/** Whether a `cd`, `pushd` or `popd` goes where the line does not say: back (`cd -`, `popd`), to a place of the stack (`pushd +1`), or by a search path the line sets. */
/** The names of the commands that change the working folder of the shell. */
export const MOVERS = new Set(['cd', 'pushd', 'popd'])

function movesUntraceably(words: readonly string[], reassigned: ReadonlySet<string>): boolean {
  const name = nameOf(words[0] ?? '')
  const rest = words.slice(1)
  if (name === 'popd') return true
  // In zsh `cd old new` puts `new` in the place of `old` in the folder's path.
  if (name === 'cd') return rest.includes('-') || reassigned.has('CDPATH') || nonOptions(rest).length > 1
  if (name === 'pushd') return rest.length === 0 || rest.some((word) => /^[+-]\d+$/.test(word)) || nonOptions(rest).length > 1
  return false
}

/** The words of the shell itself that stand in front of a command and leave it in this shell: the others (a program, a wrapper) run it in a process of their own. */
const SHELL_OWN_WORDS = new Set(['command', 'builtin', 'time', '!', 'noglob', 'nocorrect', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '{'])

/**
 * Where the working folder is after a command: moved by `cd`, `pushd` and `popd` as the shell takes them (written by themselves, behind the shell's own words as written, with
 * the words of the line that was cut off in front of them given as `raw`). Any other spelling of them, a path to them, or one behind a program leaves the folder unknown, since
 * the shell stays where it is and the guard cannot tell which of the two it believes.
 */
export function movedTo(raw: readonly string[], words: readonly string[], p: Paths, cwd: string | null, reassigned: ReadonlySet<string> = NONE): string | null {
  const name = basename(words[0] ?? '')
  if (!MOVERS.has(nameOf(words[0] ?? ''))) return cwd
  const inFront = raw.slice(0, raw.length - words.length)
  if (words[0] !== name || !MOVERS.has(name) || !inFront.every((word) => SHELL_OWN_WORDS.has(word) || /^[A-Za-z_]\w*\+?=/.test(word))) return UNTRACED
  if (movesUntraceably(words, reassigned)) return UNTRACED
  const target = nonOptions(words.slice(1))[0]
  if (target === undefined) return name === 'cd' ? homedir() : cwd
  const path = expanded(target, p, cwd)
  if (path.includes('$') || hasPattern(path)) return UNTRACED
  if (path.startsWith('/')) return resolve(path)
  return cwd === null || cwd === UNTRACED ? cwd : resolve(cwd, path)
}

/** The folders a pattern names, read from a folder as the disk is before the line runs: `null` where it cannot be told. Each is a folder the `cd` may lead to; the folder after a `cd` to a pattern is not known, since an earlier part of the line may change what the pattern matches. */
function patternFolders(path: string, cwd: string | null): readonly string[] | null {
  if (!path.startsWith('/') && (cwd === null || cwd === UNTRACED)) return null
  return foldersMatching(path.startsWith('/') ? '/' : (cwd as string), path)
}

/** Every folder a command may lead to from one, and for a word with a value that the line does not show the folder on the way to a guarded one that it names without it: given two words, the bash of macOS goes to the first of them, and zsh puts the second in the place of the first in the folder's path. */
export function ledTo(raw: readonly string[], words: readonly string[], p: Paths, folder: string | null, reassigned: ReadonlySet<string>, guarded: readonly string[]): readonly string[] {
  const targets = MOVERS.has(nameOf(words[0] ?? '')) ? nonOptions(words.slice(1)) : []
  const [first, second] = targets
  const found = [movedTo(raw, words, p, folder, reassigned)]
  if (first !== undefined && second !== undefined) {
    const alone = [words[0] as string, first]
    found.push(movedTo([...raw.slice(0, raw.length - words.length), ...alone], alone, p, folder, reassigned))
    if (folder !== null && folder !== UNTRACED) found.push(resolve(folder.replace(first, () => second)))
  }
  // A pattern may stand for more than one folder: each is one the command may lead to.
  const pattern = first === undefined ? null : expanded(first, p, folder)
  if (pattern !== null && !pattern.includes('$') && hasPattern(pattern)) found.push(...(patternFolders(pattern, folder) ?? []))
  // With `-P`, `set -P` or zsh's chase_links, and in bash where the path as text is not there, the shell goes where the disk takes `..` to lead.
  const path = first === undefined ? null : expanded(first, p, folder)
  if (path !== null && !path.includes('$') && (path.startsWith('/') || (folder !== null && folder !== UNTRACED))) found.push(resolved(folder ?? '/', path))
  if (path?.includes('$') === true) found.push(...foldersWritten(path, folder, guarded, (one) => patternFolders(one, folder) ?? []))
  return found.filter((one): one is string => one !== null)
}
