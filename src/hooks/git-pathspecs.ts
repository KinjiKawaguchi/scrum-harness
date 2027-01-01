/**
 * A pathspec of `git grep` with magic in front (`:(glob)…`) is no path of the disk as it is written. Where the line says for sure that git reads it from the objects of a
 * revision alone, such a word is judged from the start as the plain path that it stands for.
 */
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import type { Paths } from '../store.ts'
import { effective } from './command-reach.ts'
import { isInsideOnDisk } from './disk-names.ts'
import { isAwayFromGuarded } from './kept-paths.ts'
import { gitPathspec } from './own-paths.ts'
import { canonical } from './real-paths.ts'
import type { ShownCommand } from './shown-values.ts'

/** The magic whose meaning the plain path keeps: any other is judged as it is written. */
const LISTED_MAGIC = /^:\((?:glob|top|icase|literal|exclude)(?:,(?:glob|top|icase|literal|exclude))*\)/
/** The options of `git grep` that only say how to search and what to print: none runs a program, reads a file of the disk or changes where it searches. */
const FLAGS = /^-[niEFPGIlLcwvhHoqWpz]+$/
const LONG = /^--(?:line-number|ignore-case|extended-regexp|fixed-strings|perl-regexp|basic-regexp|files-with-matches|files-without-match|name-only|count|word-regexp|invert-match|heading|break|show-function|function-context|only-matching|quiet|null|column|full-name|all-match|no-color|color(?:=\w+)?|(?:max-depth|after-context|before-context|context)=\d+)$/
const CONTEXT = /^-[ABC](\d*)$/
/** A setting of git in the environment names another repository, another work tree or more settings. */
const GIT_SETTING = /^GIT_\w*(?:\+?=|\[|$)/
/** What gives a line back the words of a command: writing a word out would take away a name that the line uses again. */
const TAKES_WORDS_BACK = /\$(?:\{(?:\([^)]*\))?[#!=^~+]*)?_(?!\w)|BASH_(?:COMMAND|ARGV)/
/** The signs that group and turn round the patterns of a search: beside them, which word is a revision is not read here. */
const GROUPS: ReadonlySet<string> = new Set(['(', ')', '!'])
const MOVES: ReadonlySet<string> = new Set(['cd', 'chdir', 'pushd', 'popd'])
/** The most magic words of a line that are written out: each is judged as a pattern of its own, and that has to end well within the time for a call. */
const MOST_WRITTEN = 20

/** The place of the `--` of a `git grep` that searches revisions and nothing else, or null where that is not sure: which word is the pattern, and that the rest are revisions. */
function separatorOfRevisionSearch(words: readonly string[]): number | null {
  let at = 1
  while (words[at] === '--no-pager' || words[at] === '-P') at += 1
  if (words[at] !== 'grep' || words.filter((word) => word === '--').length !== 1) return null
  const operands: string[] = []
  let isPatternGiven = false
  for (at += 1; at < words.length && words[at] !== '--'; at += 1) {
    const word = words[at] as string
    const context = CONTEXT.exec(word)
    if (word === '-e') {
      isPatternGiven = true
      at += 1
    } else if (context !== null) {
      if (context[1] === '') {
        at += 1
        if (!/^\d+$/.test(words[at] ?? '')) return null
      }
    } else if (!word.startsWith('-')) operands.push(word)
    else if (!FLAGS.test(word) && !LONG.test(word)) return null
  }
  const revisions = isPatternGiven ? operands : operands.slice(1)
  if (words.slice(0, at).some((word) => GROUPS.has(word))) return null
  return words[at] === '--' && revisions.length > 0 && revisions.every((revision) => revision !== '' && !revision.startsWith(':')) ? at : null
}

/** The nearest folder that has a `.git`, from a folder up. */
function repositoryOf(folder: string): string | null {
  for (let dir = folder; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir
    if (dirname(dir) === dir) return null
  }
}

/** Whether nothing that is guarded, neither the store nor a key folder, is in the repository or holds it. */
function isAway(root: string, p: Paths, keyDirs: readonly string[]): boolean {
  const names = [root, canonical(root)]
  return isAwayFromGuarded(root, p) && keyDirs.every((dir) => [dir, canonical(dir)].every((key) => names.every((name) => !isInsideOnDisk(key, name) && !isInsideOnDisk(name, key))))
}

/**
 * The plain paths that a magic word stands for. What an excluded one names is not read by git, yet it is judged too, from the folder and from the root: writing it out may not take a
 * guarded name off the line.
 */
function plainPaths(word: string, before: string, root: string): readonly string[] {
  const [, magic = '', named = ''] = /^:\(([^)]*)\)([\s\S]*)$/.exec(word) ?? []
  const names = magic.split(',')
  const kept = `:(${names.filter((name) => name !== 'exclude').join(',')})${named}`
  const paths = gitPathspec(kept, { before, tops: () => [root], isAnyCase: false }) ?? []
  return names.includes('exclude') ? [...new Set([...paths, ...paths.map((path) => (isAbsolute(path) ? path : join(root, path)))])] : paths
}

/** The command with the magic pathspecs behind its `--` written as plain paths, or the command itself where it has none that is sure. */
function written(command: ShownCommand, root: string): ShownCommand {
  const separator = command.words[0] === 'git' && command.piece === undefined ? separatorOfRevisionSearch(command.words) : null
  if (separator === null) return command
  const isPutIn = (at: number): boolean => command.expanding?.includes(at) === true || command.filled?.includes(at) === true
  // A word in front of the `--` that the shell makes something of may be none, or several: then which is the pattern is not told.
  if (command.words.slice(0, separator).some((_, at) => isPutIn(at))) return command
  const read = command.words.map((word, at) => (at > separator && !isPutIn(at) && LISTED_MAGIC.test(word) ? plainPaths(word, command.words[at - 1] as string, root) : null))
  if (read.every((paths) => paths === null)) return command
  const all = command.words.flatMap((word, at) => (read[at] ?? [word]).map((text) => ({ text, isExpanding: command.expanding?.includes(at) === true, isFilled: command.filled?.includes(at) === true })))
  const words = all.map(({ text }) => text)
  const places = (is: (one: (typeof all)[number]) => boolean): readonly number[] => all.flatMap((one, at) => (is(one) ? [at] : []))
  return { ...command, words, expanding: places((one) => one.isExpanding), filled: places((one) => one.isFilled) }
}

/** Whether the line has a magic word of git to write out, and few enough of them to judge in time. */
function hasFewMagicWords(commands: readonly ShownCommand[]): boolean {
  const count = commands.filter(({ words }) => words[0] === 'git').reduce((sum, { words }) => sum + words.filter((word) => LISTED_MAGIC.test(word)).length, 0)
  return count > 0 && count <= MOST_WRITTEN
}

/** What the line is judged with: its text, the folder of the session, whether it can give a name another meaning, and what is guarded. */
export type Judged = { readonly source: string; readonly cwd: string | null; readonly isRedefining: boolean; readonly p: Paths; readonly keyDirs: readonly string[] }

/**
 * The commands with those pathspecs written out. None is where the line moves the shell, sets git in its environment, takes the words of a command back or can give a name another
 * meaning, or where the repository of the folder is not found or is not away from what is guarded.
 */
export function withPathspecsWritten(commands: readonly ShownCommand[], { source, cwd, isRedefining, p, keyDirs }: Judged): readonly ShownCommand[] {
  if (cwd === null || isRedefining || TAKES_WORDS_BACK.test(source) || !hasFewMagicWords(commands)) return commands
  if (commands.some(({ words }) => MOVES.has(effective(words)[0] ?? '') || words.some((word) => GIT_SETTING.test(word)))) return commands
  const roots = [repositoryOf(cwd), repositoryOf(canonical(cwd))]
  const [root] = roots
  if (root === undefined || root === null || !roots.every((one) => one !== null && isAway(one, p, keyDirs))) return commands
  return commands.map((command) => written(command, root))
}
