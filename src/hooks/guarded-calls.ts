import { basename } from 'node:path'
import { isInterpreter, nonOptions, SHELLS, TEXT_TOOLS, WRITES_ANY, WRITES_LAST } from './command-reach.ts'
import { nameOf, onDisk } from './disk-names.ts'
import { checkTime } from './judging-time.ts'
import { patternMatches } from './pattern-reach.ts'
import { literalAssignments, withKnownVariables } from './renamed-programs.ts'
import { isSubstituted, type SimpleCommand } from './shell-words.ts'
import { bracesExpanded } from './spelled-names.ts'

/**
 * What a call of a program the guard keeps an agent from is: the runtime's commands and the signing calls of the `agency` CLI, read from the words of one command; and what a line may
 * call behind a name that it may have given another meaning.
 */

const RUNTIME_COMMANDS = new Set(['runtime', 'runtime-serve', 'runtime-stop'])
/** Subcommands of the `agency` CLI that sign with a key kept in a file. */
const SIGNING_COMMANDS = new Set(['decide', 'device-add', 'device-remove', 'device-reset', 'root-rotate', 'root-recover', 'root-recovery', 'message'])
/** Options of the `agency` CLI that take a value, which a subcommand is looked for after. */
const AGENCY_VALUE_OPTIONS = new Set(['--dir', '--config', '--node', '--org', '--data-dir'])

/** A word that a program fills in when it runs the command (`{}` of `find -exec` and `xargs -I{}`), so that what it is cannot be told from the text, like a substitution. */
const isFilledIn = (word: string): boolean => isSubstituted(word) || word.includes('{}')
/** Whether a subcommand is one of the runtime's, or is a word the line does not show (a variable or a substitution can stand for any of them). */
const isRuntimeSubcommand = (word: string): boolean => RUNTIME_COMMANDS.has(word) || isFilledIn(word)

/** Whether the program only shows its words. The list lets a line through, so the name is compared as it is written. */
export const isTextTool = (words: readonly string[]): boolean => TEXT_TOOLS.has(basename(words[0] ?? ''))

/**
 * Whether a simple command runs the runtime: the program is named anywhere among its words, not only first, since what stands in front of it (`{`, `!`, `time`, a
 * function's body, a keyword) cannot be counted out, and a subcommand of the runtime, or one that is not written out, follows it.
 */
export function runsRuntime(words: readonly string[], isExpanding: (index: number) => boolean): boolean {
  if (isTextTool(words)) return false
  return words.some((word, index) => {
    const isProgram = ['scrum', 'scrum.sh'].includes(nameOf(word)) || nameOf(word) === 'cli.ts' || (index === 0 && isSubstituted(word))
    if (!isProgram) return false
    const rest = words.slice(index + 1)
    return isRuntimeSubcommand(nonOptions(rest)[0] ?? '') || isExpandedUpTo(rest, rest.findIndex((one) => !one.startsWith('-')), index + 1, isExpanding)
  })
}

/** Where the first non-option argument of the `agency` CLI is, skipping the options that take a value; -1 when there is none. */
function agencySubcommandIndex(rest: readonly string[]): number {
  for (let index = 0; index < rest.length; index += 1) {
    const word = rest[index] as string
    if (AGENCY_VALUE_OPTIONS.has(word)) index += 1
    else if (!word.startsWith('-')) return index
  }
  return -1
}

/** The first non-option argument of the `agency` CLI, skipping the options that take a value. */
export function agencySubcommand(rest: readonly string[]): string {
  return rest[agencySubcommandIndex(rest)] ?? ''
}

const HELP_FLAGS = new Set(['--help', '-h'])

/** Whether the subcommand is followed by one help flag and nothing else: the command prints its help and does nothing that signs. Any other argument keeps it refused. */
function printsOnlyItsHelp(rest: readonly string[]): boolean {
  const at = agencySubcommandIndex(rest)
  return rest.length === at + 2 && HELP_FLAGS.has(rest[at + 1] as string)
}

/** Whether a word among the first ones of `rest` (up to the word at `last`, all of them when there is none) is one that the shell expands into other words; `from` is where `rest` starts in the words. */
const isExpandedUpTo = (rest: readonly string[], last: number, from: number, isExpanding: (index: number) => boolean): boolean =>
  rest.some((_, index) => (last < 0 || index <= last) && isExpanding(from + index))

const SIGNS_REASON = 'it signs with a key kept in a file, which would make the words of the owner appear'
const SUBSTITUTED_REASON = 'a word named agency is followed by an argument that is decided when the line runs, so it cannot be told whether this signs: write the argument out'

/** Why a command is refused for signing, or null: the subcommand names a signing call (SIGNS_REASON), or it is filled in at run time, so it may (SUBSTITUTED_REASON). */
export const signingReason = (words: readonly string[], isExpanding: (index: number) => boolean): string | null => {
  if (isTextTool(words)) return null
  let reason: string | null = null
  words.forEach((word, index) => {
    if (nameOf(word) !== 'agency' && !(index === 0 && isSubstituted(word))) return
    const rest = words.slice(index + 1)
    const subcommand = agencySubcommand(rest)
    // A word in front of the subcommand, or the subcommand itself, that the shell expands into other words can bring the subcommand with it.
    const isUnknown = isFilledIn(subcommand) || isExpandedUpTo(rest, agencySubcommandIndex(rest), index + 1, isExpanding)
    if (!isUnknown && printsOnlyItsHelp(rest)) return
    if (SIGNING_COMMANDS.has(subcommand)) reason = SIGNS_REASON
    else if (isUnknown) reason ??= SUBSTITUTED_REASON
  })
  return reason
}

/** A word that is a kept program by itself, not a folder of that name (`agency-core/`) or a part of a file's name. */
const KEPT_PROGRAM_WORD = /(?<![\w-])(?:agency|scrum(?:\.sh)?|cli\.ts)(?![\w/-])/

/** Whether the words are those of a program that runs what it is given (an interpreter, `eval`, `source`) and name a kept program. */
const mayRunAKeptProgram = (words: readonly string[]): boolean =>
  words.some((word) => isInterpreter(nameOf(word)) || ['eval', 'source', '.'].includes(word)) && words.some((word) => KEPT_PROGRAM_WORD.test(onDisk(word)))

/** A word that does not show which program it is: an expansion, an escape, or a pattern. */
const DOES_NOT_SHOW = /[$`\\*?[]/
/** Commands whose words are read for what the command itself does with them, and not as commands. */
const READ_BY_NAME = new Set(['git', 'cd', 'pushd', 'popd'])
/** What stands between the words of a string that is given to a shell. */
const BETWEEN_WORDS = /[\s;&|()'"`]+/
/** How many words behind a program are looked at for its subcommand: the options in front of it are few. */
const MOST_WORDS_BEHIND = 64
const GUARDED_SUBCOMMANDS = [...RUNTIME_COMMANDS, ...SIGNING_COMMANDS]
const never = (): boolean => false
/** An expansion, which can stand for any text, and an escape, which stands for one character (`$'\x64'`, whose quotes the reader takes out). */
const EXPANSIONS = /\$\{[^}]*\}|\$\w+/g
const ESCAPES = /\\(?:x[\dA-Fa-f]{1,2}|u[\dA-Fa-f]{1,4}|[0-7]{1,3}|.)/g

/** What a line sets, as far as it is written out: the variables with one value, and whether both words of a guarded call stand in it on their own, which a loop or a `read` can put into variables. */
export interface SetInLine {
  readonly values: ReadonlyMap<string, string>
  readonly namesACall: boolean
}

export function setIn(commands: readonly SimpleCommand[]): SetInLine {
  // Words and lists of words only: a text or code that has both words somewhere names no call.
  const written = new Set(commands.flatMap(({ words, inputs }) => [...words, ...(inputs ?? [])]).filter((word) => /^[\w\s./=-]+$/.test(word)).flatMap((word) => word.split(/[\s=]+/)))
  return { values: literalAssignments(commands), namesACall: ['agency', 'scrum'].some((name) => written.has(name)) && GUARDED_SUBCOMMANDS.some((name) => written.has(name)) }
}

/** The word as the subcommand it can be: itself where it shows, and else the guarded one that what it shows is a part of (`decid${x}`), or any one where the line names a call. */
function asSubcommand(word: string, namesACall: boolean): string {
  if (!DOES_NOT_SHOW.test(word)) return word
  if (namesACall && /^\$(?:\w+|\{\w+\})$/.test(word)) return GUARDED_SUBCOMMANDS[0] as string
  const pattern = word.replace(/^\$(?=\\)/, '').replace(EXPANSIONS, '*').replace(ESCAPES, '?')
  // Not a pattern of the shell with a class, nor code: what is left of a subcommand is letters.
  if (!/^[\w*?-]*[\w?-]{2}[\w*?-]*$/.test(pattern)) return 'not-shown'
  return GUARDED_SUBCOMMANDS.find((name) => patternMatches(pattern, name)) ?? 'not-shown'
}

const isGuardedCall = (words: readonly string[]): boolean => runsRuntime(words, never) || signingReason(words, never) !== null

/** Whether one of the words that does not show which program it is, or that braces or a variable of the line make into a guarded program, has a guarded subcommand behind it. */
function callsWhatIsNotShown(words: readonly string[], { values, namesACall }: SetInLine): boolean {
  // What the line shows of a variable is one more reading, as the words it makes without quotes, and not the only one: the line may set the variable again in a way that is not seen.
  const given = words.map((word): readonly string[] => {
    const shown = DOES_NOT_SHOW.test(word) ? withKnownVariables(word, values) : null
    return shown === null ? [word] : shown.split(/\s+/)
  })
  const read = given.map((some) => some.map((word) => asSubcommand(word, namesACall)))
  if (!read.some((some) => some.some((word) => GUARDED_SUBCOMMANDS.some((name) => word.includes(name))))) return false
  return words.some((word, index) => {
    const isHidden = DOES_NOT_SHOW.test(word)
    if (!isHidden && !word.includes('{')) return false
    checkTime()
    const behind = read.slice(index + 1, index + 1 + MOST_WORDS_BEHIND).flat()
    const shown = (given[index] as readonly string[]).filter((one) => !DOES_NOT_SHOW.test(one))
    return (isHidden && (isGuardedCall(['agency', ...behind]) || isGuardedCall(['scrum', ...behind]))) || isGuardedCall([...bracesExpanded(word), ...behind]) || isGuardedCall([...shown, ...behind])
  })
}

/**
 * Whether a command may call a kept program when its own name has another meaning, as that of a function that runs its arguments. What the expansions that the line does not show
 * hold is not guessed: only a guarded subcommand that the line writes out counts, whole or in part, so a list of variables (`echo "$a" "$b"`) is left alone.
 */
export function mayCallBehindAName(words: readonly string[], set: SetInLine): boolean {
  const rest = words.slice(1)
  if (callsWhatIsNotShown(rest, set)) return true
  const name = basename(words[0] ?? '')
  // The strings behind any other program are read as commands where the line is taken apart.
  if (![TEXT_TOOLS, WRITES_ANY, WRITES_LAST, READ_BY_NAME].some((names) => names.has(name))) return false
  if (mayRunAKeptProgram(rest)) return true
  const atShell = rest.findIndex((word) => SHELLS.has(nameOf(word)))
  const inStrings = atShell === -1 ? [] : rest.slice(atShell + 1).flatMap((word) => word.split(BETWEEN_WORDS)).filter((word) => word !== '')
  return isGuardedCall(['a-shell', ...inStrings]) || callsWhatIsNotShown(inStrings, set)
}
