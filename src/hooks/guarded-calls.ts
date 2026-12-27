import { basename } from 'node:path'
import { effective, isInterpreter, RUNS_NO_WORD, SHELLS, TEXT_TOOLS, WRITES_ANY, WRITES_LAST } from './command-reach.ts'
import { nameOf, onDisk } from './disk-names.ts'
import { checkTime } from './judging-time.ts'
import { bracketReadings, patternMatches } from './pattern-reach.ts'
import { behindFronts } from './programs-in-front.ts'
import { literalAssignments, withKnownVariables } from './renamed-programs.ts'
import { isSubstituted, type SimpleCommand } from './shell-words.ts'
import { bracesExpanded, MOST_WORDS, otherSpellings } from './spelled-names.ts'
import { usualName } from './tool-names.ts'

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
/** The names of the guarded programs. */
const PROGRAM_NAMES = ['agency', 'scrum', 'scrum.sh', 'cli.ts']
const runsAFile = (name: string): boolean => isInterpreter(name) || SHELLS.has(name)
/** The names of the guarded programs that the word matches as a pattern (`[[` is the test of the shell). One with a variable in it is not shown at all, which is asked for itself. */
function programsMatched(word: string): readonly string[] {
  if (word === '[[' || !/[*?[]/.test(word) || isSubstituted(word)) return []
  checkTime()
  const readings = bracketReadings(nameOf(word))
  return PROGRAM_NAMES.filter((name) => readings.some((one) => patternMatches(one, name)))
}

/** Whether the shell expands the word at a place into other words. */
type Expanding = (index: number) => boolean
/**
 * Whether the shell expands a word that is written so, somewhere in the line. A command that is cut out of another one (`find -exec`, an alias, a program that runs the words behind it) has the words
 * of the line but not the places of those that stand outside quotes.
 */
export type ExpandedInLine = (word: string) => boolean
/** A group in a pattern (`@(a|b)`, `a*(N)`) as the reader gives it: what is in the parentheses stands apart. */
const GROUP = /[@?+*!]?\(\)/g
/** The two stars and a slash in front of a pattern, which stand for no folder too. */
const ANY_FOLDERS = /^(?:\*{2,}\/)+/
/** Whether the word is a pattern that one of the names matches, in one of the words that its braces make. A word that is a group alone is what `<(…)` leaves too. */
const isPatternOfAny = (word: string, names: ReadonlySet<string>): boolean => {
  if (word === '()') return false
  checkTime()
  return bracesExpanded(word.replace(GROUP, '*')).map((one) => one.replace(ANY_FOLDERS, '')).flatMap(bracketReadings).some((one) => [...names].some((name) => patternMatches(one, name)))
}
/**
 * Whether a file with the name of a guarded subcommand would make one of a pattern that stands before the word at `last` or is that word (any word where there is none). Which files there will be when
 * the line runs is not known here, since the line or a command before it can make one; so every name that the pattern matches counts.
 */
const canBecomeOne = (rest: readonly string[], last: number, isExpanded: ExpandedInLine, names: ReadonlySet<string>): boolean =>
  rest.some((word, index) => (last < 0 || index <= last) && isExpanded(word) && isPatternOfAny(word, names))

/**
 * The words with those that the braces of the first one make in its place (`{a,b*} c`), from the program on: one of them may be the subcommand. Null where the shell leaves the first word as it is.
 */
function withFirstExpanded(words: readonly string[], isExpanded: ExpandedInLine): { readonly words: readonly string[]; readonly isExpanded: ExpandedInLine } | null {
  const [first = '', ...rest] = words
  if (!isExpanded(first)) return null
  const made = bracesExpanded(first).filter((one) => one !== '')
  return { words: effective([...made, ...rest]), isExpanded: (word) => made.includes(word) || isExpanded(word) }
}

/** The command behind the programs in front that run it; null where there is none, or where a variable gives its program, which is asked for itself. */
function shownBehindFronts(words: readonly string[]): readonly string[] | null {
  const run = behindFronts(words)
  return run === null || isSubstituted(run[0] ?? '') ? null : run
}

/** Programs beside `TEXT_TOOLS` that read the words behind them as texts, files or subcommands of their own, and run none of them; and `noglob`, behind which the shell leaves a pattern as it is. */
const READS_ITS_WORDS = new Set([...WRITES_ANY, ...WRITES_LAST, ...RUNS_NO_WORD, 'git', 'gh', 'sed', 'awk', 'noglob'])
/** Where a program may stand among the words. */
interface Places {
  /** Where one stands for sure: at the front, or, where that is an interpreter, at the first word behind its options. */
  readonly surePlace: number
  /**
   * The last place where one may stand. Any word may be one behind a first word that is not known to read its words only; what a known program in front runs is asked for itself. An interpreter
   * runs one file, which is no further back than the first word that is no option and stands behind none: a word behind an option may be its value.
   */
  readonly lastPlace: number
}
const isOption = (word: string): boolean => /^[-+]/.test(word)
function placesOf(words: readonly string[]): Places {
  const first = nameOf(words[0] ?? '')
  if (runsAFile(first)) {
    const isBehind = (word: string, index: number): boolean => index > 0 && !isOption(word)
    return { surePlace: words.findIndex(isBehind), lastPlace: words.findIndex((word, index) => isBehind(word, index) && !isOption(words[index - 1] as string)) }
  }
  return { surePlace: 0, lastPlace: READS_ITS_WORDS.has(first) || shownBehindFronts(words) !== null ? 0 : words.length }
}
/** Whether a pattern says enough of one of the names, its ending left out: fewer letters (`*.ts`, `c*.ts`) are what a list of files is written with. */
function isNarrow(word: string, names: readonly string[]): boolean {
  const letters = nameOf(word).replace(/\[[^\]]*\]/g, '').replace(/\.[^.]*$/, '').replace(/[^A-Za-z]/g, '').length
  return names.some((name) => letters >= (name === 'cli.ts' ? 2 : 3))
}

/** What a word is that a pattern makes a guarded program: `sure` where a program stands, or where the pattern is narrow; `wide` for another one at a place where a program may stand. */
function patternAt(words: readonly string[], index: number, { surePlace, lastPlace }: Places, isExpanded: ExpandedInLine): 'sure' | 'wide' | null {
  const word = words[index] as string
  const isSure = index === surePlace
  if (!isSure && !(index <= lastPlace && isExpanded(word))) return null
  const names = programsMatched(word)
  if (names.length === 0) return null
  return isSure || isNarrow(word, names) ? 'sure' : 'wide'
}

/** Whether a subcommand is one of the runtime's, or is a word the line does not show (a variable or a substitution can stand for any of them). */
const isRuntimeSubcommand = (word: string): boolean => RUNTIME_COMMANDS.has(word) || isFilledIn(word)

/** Whether the program only shows its words. The list lets a line through, so the name is compared as it is written. */
export const isTextTool = (words: readonly string[]): boolean => TEXT_TOOLS.has(basename(words[0] ?? ''))

/**
 * Whether a simple command runs the runtime: the program is named anywhere among its words, not only first, since what stands in front of it (`{`, `!`, `time`, a
 * function's body, a keyword) cannot be counted out, and a subcommand of the runtime, or one that is not written out, follows it.
 */
export function runsRuntime(words: readonly string[], isExpanding: Expanding, isExpanded: ExpandedInLine): boolean {
  if (isTextTool(words)) return false
  const made = withFirstExpanded(words, isExpanded)
  const behind = shownBehindFronts(words)
  if (behind !== null && runsRuntime(behind, never, isExpanded)) return true
  return callsRuntime(words, isExpanding, isExpanded) || (made !== null && !isTextTool(made.words) && callsRuntime(made.words, never, made.isExpanded))
}

function callsRuntime(words: readonly string[], isExpanding: Expanding, isExpanded: ExpandedInLine): boolean {
  const places = placesOf(words)
  return words.some((word, index) => {
    const isProgram = ['scrum', 'scrum.sh'].includes(nameOf(word)) || nameOf(word) === 'cli.ts' || (index === 0 && isSubstituted(word))
    const pattern = patternAt(words, index, places, isExpanded)
    if (pattern === null && !isProgram) return false
    // Copied only here: a copy for each word of a long line takes a time that grows with the square of its words.
    const rest = words.slice(index + 1)
    const at = rest.findIndex((one) => !one.startsWith('-'))
    if (pattern !== 'wide' && canBecomeOne(rest, at, isExpanded, RUNTIME_COMMANDS)) return true
    // A pattern in front is a program in a call, and the first word of a list in `x=(*.ts "$y")`: it counts where the subcommand is written out or is a pattern that can become one.
    if (pattern !== null) return bracesExpanded(rest[at] ?? '').some((one) => RUNTIME_COMMANDS.has(one))
    return isRuntimeSubcommand(rest[at] ?? '') || isExpandedUpTo(rest, at, index + 1, isExpanding)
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
const isExpandedUpTo = (rest: readonly string[], last: number, from: number, isExpanding: Expanding): boolean =>
  rest.some((_, index) => (last < 0 || index <= last) && isExpanding(from + index))

export const RENAMED_REASON = 'the line may give a name another meaning, and what stands behind this one may then be run: a program the guard keeps from agents, named there or in a way that does not show it'
export const RUNTIME_REASON = "it calls the harness's runtime command, which the node alone uses"
const SIGNS_REASON = 'it signs with a key kept in a file, which would make the words of the owner appear'
const SUBSTITUTED_REASON = 'a word that names agency, or may name it, is followed by an argument that is decided when the line runs, so it cannot be told whether this signs: write the argument out'

/** Why a command is refused for signing, or null: the subcommand names a signing call (SIGNS_REASON), or it is filled in at run time, so it may (SUBSTITUTED_REASON). */
export const signingReason = (words: readonly string[], isExpanding: Expanding, isExpanded: ExpandedInLine): string | null => {
  if (isTextTool(words)) return null
  const made = withFirstExpanded(words, isExpanded)
  const behind = shownBehindFronts(words)
  const reason = behind === null ? null : signingReason(behind, never, isExpanded)
  return reason ?? callReason(words, isExpanding, isExpanded) ?? (made === null || isTextTool(made.words) ? null : callReason(made.words, never, made.isExpanded))
}

function callReason(words: readonly string[], isExpanding: Expanding, isExpanded: ExpandedInLine): string | null {
  let reason: string | null = null
  const places = placesOf(words)
  words.forEach((word, index) => {
    const pattern = patternAt(words, index, places, isExpanded)
    if (nameOf(word) !== 'agency' && !(index === 0 && isSubstituted(word)) && pattern === null) return
    const rest = words.slice(index + 1)
    const subcommand = agencySubcommand(rest)
    const isMatchedToo = pattern !== 'wide' && canBecomeOne(rest, agencySubcommandIndex(rest), isExpanded, SIGNING_COMMANDS)
    if (pattern !== null && !isMatchedToo && !bracesExpanded(subcommand).some((one) => SIGNING_COMMANDS.has(one))) return
    // A word in front of the subcommand, or the subcommand itself, that the shell expands into other words can bring the subcommand with it.
    const isUnknown = isMatchedToo || isFilledIn(subcommand) || isExpandedUpTo(rest, agencySubcommandIndex(rest), index + 1, isExpanding)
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
/** A group in parentheses that is a part of a word: zsh reads it as a pattern. */
const GROUP_IN_WORD = /(?<=[^\s;&|(])\([^()\s]*\)|\([^()\s]*\)(?=[^\s;&|)])/g
/** How many words behind a program are looked at for its subcommand: the options in front of it are few. */
const MOST_WORDS_BEHIND = 64
const GUARDED_SUBCOMMANDS = [...RUNTIME_COMMANDS, ...SIGNING_COMMANDS]
const never = (): boolean => false
/** An expansion, which can stand for any text (`$()` is every substitution to the reader), and an escape, which stands for one character (`$'\x64'`, whose quotes the reader takes out). */
const EXPANSIONS = /\$\(\)|\$\{[^}]*\}|\$[=~^]*\w+|\$[@*]/g
const ESCAPES = /\\(?:x[\dA-Fa-f]{1,2}|u[\dA-Fa-f]{1,4}|[0-7]{1,3}|.)/g
/** A variable whose value is cut or changed in the braces (`${x%y}`, `${x:0:6}`, `${x/a/b}`), or by a flag of zsh. */
const CHANGED_VALUE = /\$\{(?:\([^)]*\))?(\w+)(?:\[[^\]]*\])?(?:\/[/#%]?([^/}]+)\/([^}]*)|[^}]*)\}/g

/** What a line sets, as far as it is written out: the variables with one value; every value it gives to a name; and whether a guarded subcommand stands in it on its own, which a loop, a `read`, an array or a substitution can put behind a program. */
export interface SetInLine {
  readonly values: ReadonlyMap<string, string>
  readonly given: ReadonlyMap<string, string>
  readonly namesACall: boolean
}

/** A list of words that starts with a guarded program or with one of its subcommands, on its own or as a value. */
const STARTS_A_CALL = new RegExp(String.raw`^(?:\w+=)?(?:agency|scrum|${GUARDED_SUBCOMMANDS.join('|')})\s`)

export function setIn(commands: readonly SimpleCommand[]): SetInLine {
  // Words, and lists that are read or that start as a call: a text or code that has such a word somewhere names no call.
  const words = commands.flatMap(({ words, inputs }) => [...words.filter((word) => !/\s/.test(word) || STARTS_A_CALL.test(word)), ...(inputs ?? [])]).filter((word) => /^[\w\s./=-]+$/.test(word))
  const written = new Set(words.flatMap((word) => word.split(/[\s=]+/)))
  const given = new Map<string, string>()
  for (const word of words) {
    const [, name, value] = /^(\w+)=(.*)$/s.exec(word) ?? []
    if (name !== undefined && value !== undefined) given.set(name, `${given.get(name) ?? ''} ${value.toLowerCase()}`)
  }
  return { values: literalAssignments(commands), given, namesACall: GUARDED_SUBCOMMANDS.some((name) => written.has(name)) }
}

/** The most characters that a value may have once its parts are replaced. */
const MOST_CHANGED = 1_000_000
/** Whether a variable of the word is one whose value has a guarded subcommand in it, which what the braces do to the value can leave. */
const isCutFromOne = (word: string, given: ReadonlyMap<string, string>): boolean =>
  [...word.matchAll(CHANGED_VALUE)].some(([, name, from, to]) => {
    const value = given.get(name as string) ?? ''
    // A value that a replacement makes very long is not followed.
    if (value.length * (to ?? '').length > MOST_CHANGED) return true
    const changed = from === undefined ? value : value.replaceAll(from.toLowerCase(), () => (to ?? '').toLowerCase())
    return GUARDED_SUBCOMMANDS.some((one) => value.includes(one) || changed.includes(one))
  })

/** Stands for a word that can be any of the guarded subcommands. */
const ANY_GUARDED = '$()'
/** What such a word is read as: a subcommand that signs, and one of the runtime. */
const ANY_OF_EACH = ['decide', 'runtime']

/** The word as the subcommand it can be: itself where it shows, and else the guarded one that a spelling of it is, or that what it shows is a part of (`decid${x}`), or any one where only the line around it tells. */
function asSubcommand(word: string, { given, namesACall }: SetInLine): string {
  if (!DOES_NOT_SHOW.test(word) && !word.includes('{')) return word
  checkTime()
  const spelled = [word, ...otherSpellings(word).flat()]
  // Braces that make more words than are read can make any, but not those of code.
  if ((spelled.length > MOST_WORDS && !/\n|;\s/.test(word)) || (namesACall && word.replace(EXPANSIONS, '') === '') || isCutFromOne(word, given)) return ANY_GUARDED
  for (const one of spelled) {
    const pattern = one.replace(/^\$(?=\\)/, '').replace(EXPANSIONS, '*').replace(ESCAPES, '?')
    // Not a pattern of the shell with a class, nor code: what is left of a subcommand is letters.
    const found = /^[\w*?-]*[\w?-]{2}[\w*?-]*$/.test(pattern) ? GUARDED_SUBCOMMANDS.find((name) => patternMatches(pattern, name)) : undefined
    if (found !== undefined) return found
  }
  return 'not-shown'
}

const isGuardedCall = (words: readonly string[]): boolean => runsRuntime(words, never, never) || signingReason(words, never, never) !== null

/** Whether one of the words that does not show which program it is, or that braces or a variable of the line make into a guarded program, has a guarded subcommand behind it. */
function callsWhatIsNotShown(words: readonly string[], set: SetInLine): boolean {
  // What the line shows of a variable is one more reading, as the words it makes without quotes, and not the only one: the line may set the variable again in a way that is not seen.
  const asSet = words.map((word): readonly string[] => (DOES_NOT_SHOW.test(word) ? withKnownVariables(word, set.values)?.split(/\s+/) : undefined) ?? [word])
  return [words.map((word) => [word]), asSet].some((given) => {
    const read = given.map((some) => some.map((word) => asSubcommand(word, set)))
    if (!read.some((some) => some.some((word) => word === ANY_GUARDED || GUARDED_SUBCOMMANDS.some((name) => word.includes(name))))) return false
    return words.some((word, index) => {
      const isHidden = DOES_NOT_SHOW.test(word)
      if (!isHidden && !word.includes('{')) return false
      checkTime()
      const behind = read.slice(index + 1, index + 1 + MOST_WORDS_BEHIND).flat()
      const shown = (given[index] as readonly string[]).filter((one) => !DOES_NOT_SHOW.test(one))
      const fronts = [bracesExpanded(word).filter((one) => one !== ''), shown].filter((front) => front.length > 0)
      return fronts.some((front) => ANY_OF_EACH.some((any) => isGuardedCall([...front, ...behind.map((one) => (one === ANY_GUARDED ? any : one))])))
    })
  })
}

/**
 * Whether a command may call a kept program when its own name has another meaning, as that of a function that runs its arguments. What the expansions that the line does not show
 * hold is not guessed: only a guarded subcommand that the line writes out counts, whole or in part, so a list of variables (`echo "$a" "$b"`) is left alone.
 */
export function mayCallBehindAName(words: readonly string[], set: SetInLine): boolean {
  const rest = words.slice(1)
  if (callsWhatIsNotShown(rest, set)) return true
  const name = usualName(basename(words[0] ?? ''))
  // The strings behind any other program are read as commands where the line is taken apart.
  if (![TEXT_TOOLS, WRITES_ANY, WRITES_LAST, READ_BY_NAME].some((names) => names.has(name))) return false
  if (mayRunAKeptProgram(rest)) return true
  const atShell = rest.findIndex((word) => SHELLS.has(nameOf(word)))
  if (atShell === -1) return false
  const strings = rest.slice(atShell + 1)
  return [strings, strings.map((word) => word.replace(GROUP_IN_WORD, '*'))].some((given) => {
    const inStrings = given.flatMap((word) => word.split(BETWEEN_WORDS)).filter((word) => word !== '')
    return isGuardedCall(['a-shell', ...inStrings]) || callsWhatIsNotShown(inStrings, set)
  })
}
