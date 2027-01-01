import { effective } from './command-reach.ts'
import { nameOf } from './disk-names.ts'
import type { PlacedCommand } from './folder-shorthands.ts'
import { IN_THE_BACKGROUND, PLAIN_VARIABLE } from './loops-back.ts'
import type { ShownCommand } from './shown-values.ts'

/**
 * The changes of folder of a line with a `for` that run once. A part of a loop runs again from where it came to, so the folder a relative step leads to is not known there. A step in front of
 * the first `for` runs once, as in a line without a loop. The form that is read so is closed: a line with anything else in it is read as one whose steps may run again.
 */

const FOR = /^\W*for\W*$/
/** The other words whose parts run again, or where they are called. */
const OTHER_ORDER = /^\W*(?:foreach|while|until|select|repeat|function)\W*$/
const MOVE = /^\W*(?:cd|chdir|pushd|popd)\W*$/
/** A folder written out, from the root, the home folder or where the shell is: no name in it is `.` or `..`, and it does not start as an option. */
const PLAIN_FOLDER = /^(?:~\/|\/)?(?!-)(?!\.\.?(?:\/|$))[\w.@+-]+(?:\/(?!\.\.?(?:\/|$))[\w.@+-]+)*\/?$/
/** The words that open a part that may not run. */
const OPENS_A_PART = new Set(['if', 'then', 'elif', 'else', 'case', '{', '!'])
/** The commands of the shell itself that can change where a `cd` goes, or what a word of the line stands for. */
const CHANGES_THE_SHELL = new Set([
  'eval', 'source', '.', 'builtin', 'command', 'trap', 'exec', 'coproc', 'alias', 'unalias', 'shopt', 'setopt', 'unsetopt', 'set', 'export', 'declare', 'typeset', 'local', 'readonly',
  'read', 'mapfile', 'readarray', 'getopts', 'unset', 'let', 'enable', 'autoload', 'hash', 'emulate', 'zmodload', 'zstyle',
])
/** The commands that only print, and the option by which they put the text in a variable instead. */
const SETS_BY_OPTION: ReadonlyMap<string, RegExp> = new Map([['printf', /^-v/], ['print', /^-[A-Za-z]*v/]])
const NAMES_CDPATH = /cdpath/i

type Command = PlacedCommand & ShownCommand

/** Whether a command leaves the order of the line and the meaning of `cd` as they are written. */
function keepsTheShell({ words, expanding, definesFunction, mayBeElsewhere }: Command): boolean {
  if (definesFunction === true || mayBeElsewhere === true || words.some((word) => OTHER_ORDER.test(word))) return false
  const own = effective(words)
  const at = words.length - own.length
  if (words.slice(0, at + 1).some((word) => OPENS_A_PART.has(word))) return false
  const [program = '', ...told] = own
  // A name that the shell puts in may be any command.
  if (/[$`]/.test(program) || expanding?.includes(at) === true) return false
  const name = nameOf(program)
  return !CHANGES_THE_SHELL.has(name) && !told.some((word) => SETS_BY_OPTION.get(name)?.test(word) === true)
}

/** A name that means something to a shell or a program may change where a word of the line leads. */
function setsPlainNames({ words }: Command): boolean {
  return words.every((word, at) => {
    if (!FOR.test(word)) return true
    const end = words.indexOf('in', at + 1)
    return end > at + 1 && words.slice(at + 1, end).every((name) => PLAIN_VARIABLE.test(name))
  })
}

/** Whether a command is a `cd` to a folder written out, run by the shell of the line itself and by itself. */
function isPlainStep(commands: readonly Command[], at: number): boolean {
  const { words, scope, isPiped, isApart, expanding, filled, reading } = commands[at] as Command
  if (words.length !== 2 || words[0] !== 'cd' || !PLAIN_FOLDER.test(words[1] as string)) return false
  if ((scope?.length ?? 0) > 0 || isApart !== undefined || (reading ?? 0) > 0) return false
  if ((expanding?.length ?? 0) > 0 || (filled?.length ?? 0) > 0) return false
  return isPiped !== true && commands[at - 1]?.isPiped !== true
}

/** Whether every change of folder of a line is a plain `cd` in front of its first `for`. */
export function stepsRunOnce(source: string, commands: readonly Command[]): boolean {
  // Where a `cd` looks for a name is then not where the line says.
  // The joined words are read, and not the text alone.
  if (process.env.CDPATH !== undefined || NAMES_CDPATH.test(source) || commands.some(({ words }) => words.some((word) => NAMES_CDPATH.test(word)))) return false
  if (source.includes('\r') || IN_THE_BACKGROUND.test(source)) return false
  const loop = commands.findIndex(({ words }) => words.some((word) => FOR.test(word)))
  if (loop === -1 || !commands.every((command) => keepsTheShell(command) && setsPlainNames(command))) return false
  return commands.every(({ words }, at) => !words.some((word) => MOVE.test(word)) || (at < loop && isPlainStep(commands, at)))
}
