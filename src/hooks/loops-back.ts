import { accessSync, constants, lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { effective } from './command-reach.ts'
import { nameOf } from './disk-names.ts'
import type { SimpleCommand } from './shell-words.ts'

/**
 * The loop of ordinary work that goes into each folder of a list and back up again. It ends where it started only when each step in takes place, so it is told from the text alone: the folders
 * are written in the line and are there, nothing stands in front of the step in, and nothing in the line can keep it from taking place. Any other loop may go up a folder each time.
 */
const LOOP = /\bfor\s+(\w+)\s+in\s+([\w.@ \t-]+?)\s*[;\n]\s*do\s+cd\s+"?\$(?:(\w+)|\{(\w+)\})"?\s*(?:;|\n|&&|\|\|)/g
const BACK = /(?:;|\n|&&)\s*cd\s+\.\.\/?\s*[;\n]\s*done\b/g
/** The longest line that is looked at for it: the time to find the loop can grow with the square of the length. */
const LONGEST_LINE = 5_000
/** The words that change the folder, whatever they stand in: a line with more of them than of commands has one in a text. */
const MOVE_WORDS = /\b(?:cd|chdir|pushd|popd)\b/g
/** The words that start a loop, wherever in a command they stand, and that the reader does not give as a command of their own. */
const LOOPS = new Set(['for', 'while', 'until'])
/** What a word can be spelled with and still be the same command. */
const SPELLING = /\\\n|["'\\]/g
/** A variable whose value is what the loop gives it. The shells give the others a value of their own, those in capitals and these of zsh. */
export const PLAIN_VARIABLE = /^(?!(?:argv|cdpath|dirstack|fignore|fpath|histchars|mailpath|manpath|module_path|path|pipestatus|prompt|psvar|signals|status|watch|zsh_eval_context)$)[a-z]\w*$/
/** The variables that say how a word is cut, and what is run for each command that `set -x` shows. Those that say where a `cd` looks are judged with every line. */
const CHANGES_A_STEP = /\b(?:IFS|PS4)\b/
/** An `&` that puts what stands before it in a shell of its own, the step in with it: any that is not of `&&` or of a redirect. A sign behind a backslash is text, and makes neither. */
export const IN_THE_BACKGROUND = /(?<![&<>])&(?![&>])|\\[&<>]/
/** The step into a folder that a line may start with. */
const FIRST = /^\s*cd\s+([\w./~@-]+)\s*(?:;|\n|&&)/
/** The commands that leave each `cd` of the line as it is written, those of the shell first. Any other may take a folder away, or give a name or a variable another meaning. */
const KEEPS_A_STEP = new Set([
  '', 'for', 'done', 'fi', '}', 'cd', 'continue', 'exit', 'break', 'true', ':', '[', 'test', 'echo', 'pwd', 'sleep',
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'sort', 'uniq', 'cut', 'tr', 'jq', 'diff', 'du', 'stat', 'file', 'mkdir', 'touch', 'make', 'tsc', 'pytest',
])
/** What a tool of a project does that takes no folder away. */
const RUNS_A_SCRIPT = ['test', 'run', 'ci', 'install', 'build', 'ls']
const BY_WHAT_IT_DOES = new Map<string, readonly string[]>([
  ['git', ['status', 'log', 'diff', 'show', 'fetch', 'grep', 'rev-parse', 'ls-files', 'add', 'commit', 'blame']],
  ['npm', RUNS_A_SCRIPT], ['pnpm', RUNS_A_SCRIPT], ['yarn', RUNS_A_SCRIPT], ['cargo', ['test', 'check', 'build', 'clippy', 'fmt']],
])
/** A `$` that does more than give the text of a variable or the output of a command: it may set the variable. */
const SETS_A_VALUE = /\$(?!\w|\{\w+\}|\((?!\())/

/** The options of `set` that stop a script or show what it does. */
const SET_KEEPS = /^(?:-[eux]+|-(?:[eux]*)o|pipefail)$/

/** Whether a command leaves each `cd` of the line as it is written. */
function keepsSteps({ words }: SimpleCommand): boolean {
  const own = effective(words)
  const name = nameOf(own[0] ?? '')
  if (words.some((word) => CHANGES_A_STEP.test(word))) return false
  // The reader shows what `npm install` installs as a command of its own. With an option, the tool of that name can shut a folder.
  if (name === 'install') return own.length === 1
  if (name === 'set') return own.slice(1).every((word) => SET_KEEPS.test(word))
  return KEEPS_A_STEP.has(name) || BY_WHAT_IT_DOES.get(name)?.includes(own[1] ?? '') === true
}

/** Whether a folder is there under its own name, and can be gone into. */
function isFolder(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Whether the only loop of a line goes into folders that are written in the line, and back. */
export function comesBack(source: string, commands: readonly SimpleCommand[], cwd: string | null): boolean {
  if (cwd === null || source.length > LONGEST_LINE) return false
  const [loop] = [...source.matchAll(LOOP)]
  if (loop === undefined || source.match(BACK)?.length !== 1 || loop[1] !== (loop[3] ?? loop[4]) || SETS_A_VALUE.test(source) || IN_THE_BACKGROUND.test(source)) return false
  // The text of the loop may stand in quotes or in a comment, and the steps that run be spelled another way: each word that moves is counted as it is without its quotes.
  const plain = source.replace(SPELLING, '')
  // In a second loop the step back may run more often than the step in.
  const isInALoop = commands.flatMap(({ words }) => words.slice(0, words.length - effective(words).length + 1)).filter((word) => LOOPS.has(word)).length !== 1
  if (!PLAIN_VARIABLE.test(loop[1] as string) || isInALoop) return false
  const first = FIRST.exec(source)?.[1]
  const moves = commands.filter(({ words }) => words.some((word) => /^\W*(?:cd|chdir|pushd|popd)\W*$/.test(word))).length
  if (moves !== (first === undefined ? 2 : 3) || plain.match(MOVE_WORDS)?.length !== moves || !commands.every(keepsSteps)) return false
  const start = resolve(cwd, (first ?? '.').replace(/^~(?=\/|$)/, () => homedir()))
  return (loop[2] as string).split(/\s+/).every((name) => /^[\w@][\w.@-]*$/.test(name) && isFolder(resolve(start, name)))
}
