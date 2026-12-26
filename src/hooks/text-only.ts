import { basename } from 'node:path'
import { allCommands, effective, readsItsInput, RUNS_NO_WORD, SHELLS, TEXT_TOOLS } from './command-reach.ts'
import { gitSubcommand } from './git-commands.ts'
import { checkTime } from './judging-time.ts'
import { textsReadBack } from './read-back.ts'
import type { SimpleCommand } from './shell-words.ts'
import { toolOf } from './tool-names.ts'

/**
 * Which programs run none of the texts they are given, and which texts of a line may reach another program. Any program may run a text it is given (a shell, a debugger, a tool with a hook
 * of its own), and no list of those is whole. So the programs named here are the ones that run none, and any other counts as one that does.
 */

/** The programs that only show, move or compare what they are given, beside those that `command-reach.ts` names, and the words of the shell itself. */
const RUNS_NO_TEXT = new Set([
  ...[...TEXT_TOOLS, ...RUNS_NO_WORD].filter((name) => name !== 'man'),
  ...'cd pushd popd dirs pwd [ [[ ]] true false : sleep date exit return break continue shift wait kill unset read uname id whoami hostname uptime cp mv rm ln touch chmod chown rmdir tee tr fold fmt column paste join pbcopy pbpaste seq'.split(' '),
  ...'for foreach select case esac in done fi end } do then else export declare typeset local readonly'.split(' '),
])
/** The commands of git that take a message or a pattern as text, and the options in front of them that name no program. */
const GIT_TAKES_TEXT = new Set(['commit', 'tag', 'notes', 'log', 'show', 'diff', 'grep', 'merge', 'stash', 'status', 'add'])
const GIT_OPTION = /^(?:-C|--no-pager|--git-dir(?:=.*)?|--work-tree(?:=.*)?)$/
const GH_TAKES_TEXT = new Set(['pr', 'issue', 'release', 'label', 'search', 'run', 'api'])
/** Programs that run none but for the option that names one, as it is written in full or cut short. */
const OPTION_THAT_RUNS = new Map([['sort', /^--co/], ['rg', /^--(?:pre(?!-glob)|hostname-bin)/]])
/** The words of the shell that take the name of a variable or a number: the shell runs a substitution that stands in it, also in single quotes. */
const WORKS_OUT_NAMES = new Set('[ [[ test printf read unset wait export declare typeset local readonly'.split(' '))
const SUBSTITUTION = /\$\((?!\))|`|\$\{/
/** The commands with which an agent of the team writes to someone. */
const AGENCY_TAKES_TEXT = new Set(['message', 'reply', 'talk', 'request'])

function gitRunsNoText(rest: readonly string[]): boolean {
  const sub = gitSubcommand(rest)
  if (sub === null) return true
  const front = rest.slice(0, rest.length - sub.after.length - 1).filter((word) => word.startsWith('-'))
  // `git grep -O` opens what it finds in a program.
  return GIT_TAKES_TEXT.has(sub.name) && front.every((word) => GIT_OPTION.test(word)) && !(sub.name === 'grep' && sub.after.some((word) => /^-[A-Za-z]*O|^--op/.test(word)))
}

/** A program in a folder of the system, and in no folder behind it. */
const OF_THE_SYSTEM = /^\/(?:usr\/(?:local\/)?|opt\/homebrew\/)?s?bin\/[^/]+$/

/** Whether a shell that is given its commands in a string runs none of the words behind the string: those are the values of `$1` and on in it. */
function shellRunsNoWord(rest: readonly string[]): boolean {
  const at = rest.findIndex((word) => /^-[A-Za-z]*c[A-Za-z]*$/.test(word))
  if (at === -1) return false
  const [string = '', ...behind] = rest.slice(at + 1).filter((word, index, all) => !(word.startsWith('-') && all.slice(0, index).every((one) => one.startsWith('-'))))
  return behind.length === 0 || allCommands(string).every(({ words }) => runsNoText(effective(words)))
}

/** Whether a program, with the words behind it, is known to run none of the texts it is given. */
export function runsNoText(words: readonly string[]): boolean {
  const [program, ...rest] = words
  if (program === undefined) return true
  if (program.includes('/') && !OF_THE_SYSTEM.test(program)) return false
  if (WORKS_OUT_NAMES.has(program) && rest.some((word) => SUBSTITUTION.test(word))) return false
  const name = toolOf(program)
  // The commands in the string of a shell, or on its input, are read as commands of the line. What a script is given is not.
  if (SHELLS.has(name)) return readsItsInput(rest) || shellRunsNoWord(rest)
  if (name === 'git') return gitRunsNoText(rest)
  if (name === 'gh') return GH_TAKES_TEXT.has(rest[0] ?? '')
  if (name === 'agency') return AGENCY_TAKES_TEXT.has(rest.find((word) => !word.startsWith('-')) ?? '')
  if (rest.some((word) => OPTION_THAT_RUNS.get(name)?.test(word) === true)) return false
  return RUNS_NO_TEXT.has(program) || RUNS_NO_TEXT.has(name)
}

/** Programs that run what a variable of the environment names (an editor, a pager). */
const RUNS_FROM_ENVIRONMENT = new Set(['git', 'gh', 'agency'])
/** Whether what stands in front of a command, in its environment, or what the line leaves in the environment may be run by it. */
export function runsItsEnvironment(command: SimpleCommand): boolean {
  const words = effective(command.words)
  return !runsNoText(words) || RUNS_FROM_ENVIRONMENT.has(toolOf(words[0] ?? '')) || SHELLS.has(toolOf(words[0] ?? ''))
}
/** Whether a command only gives variables their values. */
export const isSetting = (words: readonly string[]): boolean => ['export', 'declare', 'typeset', 'local', 'readonly'].includes(words[0] ?? '')
/** A variable that is set to a path and no more: it is a name for the program to use, and no text that runs. */
export const isSetToPath = (word: string): boolean => /^\w+=[^"'`(){}<>,;|\s]*$/.test(word)
/** A text that is only put in a variable, with a substitution in it that the shell may still run. */
export const isSetToRun = ({ words }: SimpleCommand): boolean => effective(words).length === 0 && words.some((word) => SUBSTITUTION.test(word))

/** The tools that write what they read, or a file they are given, to another file. */
const WRITES_ON = new Set(['tee', 'cp', 'mv', 'ln', 'install', 'dd', 'ditto', 'rsync'])
/** The tools that keep what they read in a place that has no name in the line. */
const KEEPS = new Set(['pbcopy', 'xclip', 'xsel', 'wl-copy'])
/** The variables in which a shell keeps the last word of a command, and what a pattern matched. */
const KEPT_BY_THE_SHELL = /\$(?:_\b|\{_\W|\{?(?:BASH_REMATCH|MATCH|match)\b)/
/** The tools that make a file with the name they are given, which a search or a listing prints. */
const GIVES_A_NAME = new Set(['mkdir', 'touch'])
const OPENS_A_PART = new Set(['{', 'if', 'while', 'until', 'for', 'foreach', 'select', 'case', 'repeat'])
const ENDS_A_PART = new Set(['}', 'fi', 'done', 'esac', 'end'])
const isInSubstitution = ({ scope }: SimpleCommand): boolean => (scope ?? []).some((one) => /[sb]$/.test(one))
/** Whether a command puts a text in the environment, or in a file that another command of the line has open. */
const isLeftOpen = ({ words }: SimpleCommand): boolean => ['export', 'declare', 'typeset', 'exec', 'set'].includes(words[0] ?? '')
const isOnlySetting = (command: SimpleCommand): boolean => effective(command.words).length === 0

/** The names of the files that a line writes. */
const filesWritten = (commands: readonly SimpleCommand[]): ReadonlySet<string> =>
  new Set(commands.flatMap(({ words, redirects }) => [...redirects, ...(words.some((word) => WRITES_ON.has(toolOf(word))) ? words.slice(1) : [])]).map((word) => basename(word)).filter((name) => name !== '' && !/^(?:null|&?\d*|-.*)$/.test(name)))

/** Where a line opens a program that reads what later commands print (`>(program)`, `coproc program`): the place of the first one, or none. */
function openedForLater(commands: readonly SimpleCommand[], runs: readonly boolean[]): number {
  const isGivenAsFile = commands.some(({ words, redirects }) => words.includes('()') || redirects.includes('()'))
  const at = commands.findIndex((command, index) => runs[index] === true && ((isGivenAsFile && isInSubstitution(command)) || command.words.includes('coproc')))
  return at === -1 ? commands.length : at
}

/** For each command of a line, whether a text of it may reach a program that is not known to run none: through a pipe, a substitution, a file that the line writes, the environment, or a place that the line reads back. */
export function textsHandedOn(commands: readonly SimpleCommand[], source: string): readonly boolean[] {
  const bare = commands.map(({ words }) => effective(words))
  const runs = bare.map((words) => !runsNoText(words))
  const isInPart = partsOf(commands)
  const readBack = textsReadBack({ commands, source, runs, bare, isInPart, isKnownTool: (name) => RUNS_NO_TEXT.has(name) || SHELLS.has(name) || ['git', 'gh', 'agency'].includes(name) })
  return textsPassedOn(commands, runs, isInPart).map((isPassedOn, at) => isPassedOn || readBack[at] === true)
}

/** For each command of a line, whether it stands in a group, a loop or a subshell. */
function partsOf(commands: readonly SimpleCommand[]): readonly boolean[] {
  let depth = 0
  // Whether the head of a part stands in front in the same words: the `{` or the next head behind it opens no other one.
  let isBehindHead = false
  return commands.map(({ words, scope, piece }) => {
    const [first = ''] = words
    if (piece === 'whole') return depth > 0 || OPENS_A_PART.has(first) || (scope ?? []).length > 0
    // A head may open more than one (`while { true } do …`, `{ for x { …`), and each is ended by a word of its own.
    if (OPENS_A_PART.has(first) && !isBehindHead) depth += piece === 'head' ? words.findIndex((word, at) => !OPENS_A_PART.has(words[at + 1] ?? '')) + 1 : 1
    const isInPart = depth > 0 || (scope ?? []).length > 0
    if (ENDS_A_PART.has(first)) depth = Math.max(0, depth - 1)
    isBehindHead = piece === 'head' && !ENDS_A_PART.has(first) && (isBehindHead || OPENS_A_PART.has(first))
    return isInPart
  })
}

/** The same for what a pipe, a substitution, a named file or the environment hands on. */
function textsPassedOn(commands: readonly SimpleCommand[], runs: readonly boolean[], isInPart: readonly boolean[]): readonly boolean[] {
  const last = runs.lastIndexOf(true)
  const lastWithEnvironment = commands.findLastIndex(runsItsEnvironment)
  if (lastWithEnvironment === -1) return commands.map(isSetToRun)
  checkTime()
  const files = filesWritten(commands)
  const isFileRead = files.size > 0 && commands.some((command, at) => runs[at] === true && [...command.words, ...(command.inputs ?? [])].some((word) => files.has(basename(word))))
  const isEnvironmentSet = commands.some(isLeftOpen)
  // Which file is read there may not show: by a pattern, through its folder, by a command that hands it on.
  const isKept = files.size > 0 || commands.some(({ words }) => words.some((word) => KEEPS.has(toolOf(word)) || KEPT_BY_THE_SHELL.test(word)))
  const isHandingOn = last !== -1 && commands.some((command) => command.isPiped === true || isInSubstitution(command) || command.words.some((word) => KEPT_BY_THE_SHELL.test(word)))
  const isReadUnseen = isKept && isHandingOn
  const lastPipe = commands.findLastIndex((command, at) => command.isPiped === true && at < last)
  const opened = openedForLater(commands, runs)
  return commands.map((command, at) => {
    const [first = ''] = command.words
    const isPiped = at <= lastPipe && (command.isPiped === true || isInPart[at] === true)
    // The input of a whole group stands at its end.
    const isGivenToPart = last !== -1 && (first === '' || ENDS_A_PART.has(first))
    return isPiped || isGivenToPart || at > opened || isFileRead || isReadUnseen || (isHandingOn && GIVES_A_NAME.has(toolOf(first))) || (last !== -1 && isInSubstitution(command)) || ((isLeftOpen(command) || (isEnvironmentSet && isOnlySetting(command))) && at < lastWithEnvironment) || isSetToRun(command)
  })
}
