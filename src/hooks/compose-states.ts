import { unwrap } from './command-reach.ts'
import { variablesOfLine } from './compose-options.ts'
import { decoded } from './compose-yaml.ts'
import type { SimpleCommand } from './shell-words.ts'
import { toolOf } from './tool-names.ts'

/** The most states of the variables that one command is judged with: a line that leaves more ways open is refused. */
export const MOST_STATES = 64

/**
 * A change that a command makes to the variables of the shell: a value, or null where it removes the variable. Whether it is certain to take place for the commands behind it. `reach` is given
 * where the value may stay in the shell (`NAME=value` hands a program nothing, unless the variable is exported), and where a word only exports the variable, whatever it holds.
 */
type Change = { readonly name: string; readonly value: string | null; readonly isCertain: boolean; readonly reach?: 'shell' | 'exports' }
type Values = ReadonlySet<string | null>

const ASSIGNMENT = /^([A-Za-z_]\w*)=([\s\S]*)$/
/** A word that the shell makes into other words or other text before the program sees it. */
const MADE_BY_SHELL = /[$*?[{`]/
/** The builtins that give a variable a value, which they export where they are `export` or are given `-x`. */
const DECLARING = new Set(['export', 'declare', 'typeset', 'integer', 'float'])
/** The word that runs what stands behind it as the builtin it is, in every shell. */
const AS_BUILTIN = 'builtin'
/** The options of `env` that take the next word, or the rest of their own, as a value (`-u name`, `-uname`). */
const SHORT_VALUED = 'uCPSa'
/** The long options of `env` that take a value, which they take as the next word or after an `=`, and those that take one only after an `=`. */
const LONG_VALUED = new Set(['--unset', '--chdir', '--split-string', '--argv0'])
const LONG_OTHER = ['--ignore-environment', '--null', '--debug', '--help', '--version', '--list-signal-handling', '--default-signal', '--ignore-signal', '--block-signal']
/** The option of `env` that a long spelling stands for, which may be cut short as long as no other option starts alike (none is the start of another, so a spelling in full finds its own); null where none does. */
function longOption(word: string): string | null {
  const all = [...LONG_VALUED, ...LONG_OTHER]
  const found = all.filter((option) => option.startsWith(word))
  return found.length === 1 ? (found[0] as string) : null
}
const unquoted = (value: string): string => value.replace(/^(['"])(.*)\1$/s, '$2')

/** A redirect to a descriptor that need not be open: any but the first three, and one that closes a descriptor, also by moving it (`3>&2-`). */
const OTHER_DESCRIPTOR = /[<>]&(?!\s*[0-2](?![\w-]))/

/** What the line says of the order in which its commands run: whether they may run again (a loop, a function), and whether any may stay unrun or run apart from the rest (a list, a pipe, a group, an `if`, a `case`). */
export function modeOf(line: string): { readonly isLooping: boolean; readonly isConditional: boolean } {
  // A word may go on behind a backslash at the end of a line, but not in single quotes: the line is read both ways.
  // The braces of a plain value (`${NAME}`) group nothing.
  const plain = line.replace(/\$\{\w+\}/g, '$')
  const texts = [plain, plain.replaceAll('\\\n', '')]
  return {
    isLooping: texts.some((text) => /\b(?:for|foreach|repeat|while|until|select|function)\b|\(\s*\)/.test(text)),
    isConditional: texts.some((text) => /(?<![<>])&(?!>)|[|({?`]|\b(?:if|case|trap)\b/.test(text) || OTHER_DESCRIPTOR.test(text)),
  }
}

/** The line without the texts that it gives the command as its input, which are no commands: a text that stands there more than once is left in. */
const withoutTextsOf = (command: SimpleCommand, line: string): string =>
  (command.heredocs ?? []).reduce((rest, text) => (rest.split(`\n${text}`).length === 2 ? rest.replace(`\n${text}`, () => '') : rest), line)

/** The words as the shell reads them, without the quotes and backslashes that may stand in them. */
const spelled = (word: string): string => word.replace(/[\\'"]/g, '')

/** Whether a command may fix a variable so that it cannot be removed: `readonly`, or a declaring word with an option that holds an `r`. */
function mayFixAVariable(command: SimpleCommand): boolean {
  const words = command.words.map(spelled)
  return words.some((word) => word === 'readonly') || (words.some((word) => DECLARING.has(word) || word === 'local') && words.some((word) => /^[-+][A-Za-z]*r/.test(word)))
}

/** The words that make a variable one of a type, or fix it: an assignment to one may not set it to the value that is written. */
const TYPING = new Set([...DECLARING, 'local', 'private'])
/** The words that give every variable they name a type. */
const ALWAYS_TYPING = new Set(['integer', 'float'])
/** The options of a declaring word that leave a variable of the plain sort. */
const PLAIN_OPTIONS = /^[-+][gx]+$/

/** The words behind a declaring word that are options. */
const optionWords = (operands: readonly string[]): readonly string[] => operands.filter((word) => /^[-+]/.test(word) && word !== '--')

/** The variables that a declaring word of the line gives a type (an integer, an array, a name reference, a case or a width) or fixes. */
function typedNames(commands: readonly SimpleCommand[]): ReadonlySet<string> {
  const names = new Set<string>()
  for (const { words } of commands) {
    const declaring = behind(words, TYPING)
    if (declaring === null) continue
    const options = optionWords(declaring.operands)
    if (!ALWAYS_TYPING.has(declaring.name) && options.every((word) => PLAIN_OPTIONS.test(word))) continue
    for (const word of declaring.operands.filter((one) => !options.includes(one))) names.add(ASSIGNMENT.exec(word)?.[1] ?? word)
  }
  return names
}

/** A word that gives another word a meaning, which may be that of a loop. */
const ALIASING = /^alias$|^\w*aliases\[/
/** The words that change what a command does or what the shell lets it do: other builtins and functions, other options, fewer files that may be open. */
const CHANGES_THE_SHELL = /^(?:enable|disable|functions|autoload|zmodload|setopt|unsetopt|shopt|emulate|ulimit|limit)$|^functions\[/
/** The options of a declaring word that make it one about functions: `typeset -fu unset` has the word run a function (`autoload`). */
const OF_FUNCTIONS = /^[-+][A-Za-z]*f/
/** The options of `set` with which the shell refuses redirects. */
const RESTRICTING = /^[-+][A-Za-z]*r|restricted/i
/** The words that run what stands behind them. */
const RUNS_THE_NEXT = new Set([AS_BUILTIN, 'command', 'noglob', 'nocorrect', 'exec', 'time', '!', '-'])

/** Whether the commands behind a command may do something else than their names say: it changes the shell, or the line does not show what it is (`$x SRC`). */
function mayChangeTheShell({ words }: SimpleCommand): boolean {
  const program = words.find((word) => !RUNS_THE_NEXT.has(spelled(word)) && !ASSIGNMENT.test(word)) ?? ''
  const read = words.map(spelled)
  const isRestricting = read.includes('set') && read.some((word) => RESTRICTING.test(word) || MADE_BY_SHELL.test(word))
  const isOfFunctions = read.some((word) => DECLARING.has(word)) && read.some((word) => OF_FUNCTIONS.test(word))
  return isRestricting || isOfFunctions || MADE_BY_SHELL.test(program) || read.some((word) => CHANGES_THE_SHELL.test(word))
}

/** Whether the files that a command redirects from and to can be opened, whatever stands on the disk: where one cannot, the shell leaves the command out and goes on with the next. */
const opensItsFiles = ({ redirects, inputs }: SimpleCommand): boolean => [...redirects, ...(inputs ?? [])].every((file) => file === '/dev/null')

/** The words behind the first word of a command that is one of the names, and whether the shell runs it itself: nothing but `builtin` stands in front of it, as the shell reads it (a backslash in quotes is a letter of the word). */
function behind(words: readonly string[], names: ReadonlySet<string>): { readonly operands: readonly string[]; readonly name: string; readonly isDirect: boolean } | null {
  const at = words.findIndex((word) => names.has(toolOf(word)))
  if (at === -1) return null
  const name = toolOf(words[at] as string)
  return { operands: words.slice(at + 1), name, isDirect: words.slice(0, at).every((word) => word === AS_BUILTIN) && words[at] === name }
}

/** What a declaring word changes: the values it gives, certain only where nothing but an export is asked for, and the variables it may keep from the programs (`export -n`, `+x`). */
function declaredBy(declaring: { readonly operands: readonly string[]; readonly name: string; readonly isDirect: boolean }, isReadonly: boolean): readonly Change[] {
  const options = optionWords(declaring.operands)
  const isExporting = declaring.name === 'export' ? options.length === 0 : options.some((word) => word.includes('x')) && options.every((word) => /^-[gx]+$/.test(word))
  const isCertain = declaring.isDirect && !isReadonly && isExporting
  const isHiding = options.some((word) => /^-[A-Za-z]*n|^\+[A-Za-z]*x/.test(word))
  return declaring.operands.filter((word) => !options.includes(word)).flatMap((word) => {
    const found = ASSIGNMENT.exec(word)
    const given: readonly Change[] = found === null ? [{ name: word, value: null, isCertain, reach: 'exports' }] : [{ name: found[1] as string, value: unquoted(found[2] as string), isCertain }]
    return isHiding ? [...given, { name: found?.[1] ?? word, value: null, isCertain: false }] : given
  })
}

/** What a command changes in the variables of the shell for the commands that follow it, or 'opaque' where it removes variables that its words do not name. */
function changesOf(command: SimpleCommand, isReadonly: boolean, typed: ReadonlySet<string>): readonly Change[] | 'opaque' {
  const removing = behind(command.words, new Set(['unset']))
  if (removing !== null) {
    const options = removing.operands.filter((word) => word.startsWith('-'))
    if (options.some((word) => /^-[A-Za-z]*f/.test(word))) return []
    const names = removing.operands.filter((word) => !word.startsWith('-'))
    if (names.some((word) => MADE_BY_SHELL.test(word))) return 'opaque'
    const isCertain = removing.isDirect && !isReadonly && options.every((word) => word === '-v' || word === '--')
    return names.map((name) => ({ name, value: null, isCertain }))
  }
  const declaring = behind(command.words, DECLARING)
  if (declaring !== null) return declaredBy(declaring, isReadonly)
  // Words that are all assignments stay in the shell, and take the value that is written where the variable is of the plain sort and can be changed; those in front of a program are for that program alone.
  const isKept = !isReadonly && command.words.every((word) => ASSIGNMENT.test(word))
  return [...variablesOfLine([command])].map(([name, value]) => ({ name, value, isCertain: isKept && !typed.has(name), reach: 'shell' }))
}

/** The variables that the options of `env` in front of a command remove, and whether they remove all of them: the options are read from the left, and one that takes a value takes the rest of its word or the next. */
function envRemoves(front: readonly string[]): { readonly names: readonly string[]; readonly clearsAll: boolean; readonly isUncertain: boolean } {
  const names: string[] = []
  let clearsAll = false
  let isUncertain = false
  let place = front.findIndex((word) => toolOf(word) === 'env') + 1
  for (; place < front.length; place += 1) {
    const word = front[place] as string
    if (word === '-') clearsAll = true
    else if (word.startsWith('--')) {
      const [spelling, joined] = word.split(/=(.*)/s, 2) as [string, string | undefined]
      const name = longOption(spelling)
      if (name === null) isUncertain = true
      if (name === '--ignore-environment') clearsAll = true
      if (name === '--unset' && (joined ?? front[place + 1]) !== undefined) names.push((joined ?? front[place + 1]) as string)
      if (name !== null && LONG_VALUED.has(name) && joined === undefined) place += 1
    } else if (word.startsWith('-')) {
      for (let at = 1; at < word.length; at += 1) {
        const letter = word[at] as string
        if (letter === 'i') clearsAll = true
        if (!SHORT_VALUED.includes(letter)) continue
        const value = at + 1 < word.length ? word.slice(at + 1) : front[place + 1]
        if (letter === 'u' && value !== undefined) names.push(value)
        if (at + 1 >= word.length) place += 1
        break
      }
    } else break
  }
  return { names, clearsAll, isUncertain }
}

/** What the words in front of a compose command change in the variables that it sees: the variables they set, those that `env` removes, and whether it removes all of them. */
function ownChangesOf(command: SimpleCommand): { readonly changes: readonly Change[]; readonly clearsAll: boolean; readonly isUncertain: boolean } {
  const front = command.words.slice(0, command.words.length - unwrap(command.words).rest.length)
  const set = [...variablesOfLine([command])].map(([name, value]) => ({ name, value, isCertain: true }))
  const removed = envRemoves(front)
  return { changes: [...removed.names.map((name) => ({ name, value: null, isCertain: !removed.isUncertain })), ...set], clearsAll: removed.clearsAll, isUncertain: removed.isUncertain }
}

/** The values that a variable may hold after a change: the one it gives where it is certain to take place, or those it may have had and the one it gives. */
const afterChange = (before: Values | undefined, change: Change, isCertain: boolean): Values => (isCertain ? new Set([change.value]) : new Set([...(before ?? [null]), change.value]))

const NAMED = /\$\{?([A-Za-z_]\w*)/g
/** The names of variables that a text takes (`$NAME`, `${NAME`). */
export const namesIn = (text: string): ReadonlySet<string> => new Set([...text.matchAll(NAMED)].map((found) => found[1] as string))
/** The names that a file may take: each word of it, with its escapes read, since a file of builds takes a variable by its bare name and a quoted text may write the `$` as an escape. */
export const namesInFiles = (text: string): ReadonlySet<string> => new Set(decoded(text).match(/[A-Za-z_]\w*/g) ?? [])

/** The values that the variables may hold behind the changes, the variables that are certain to be exported, and those whose value may stay in the shell. */
class Held {
  readonly values = new Map<string, Values>()
  readonly #exported = new Set<string>()
  readonly #inShell = new Set<string>()

  make(change: Change, isCertain: boolean): void {
    const { name, value, reach } = change
    if (reach === undefined && value === null) this.#exported.delete(name)
    else if (reach !== 'shell' && isCertain) this.#exported.add(name)
    if (isCertain && reach === 'shell' && !this.#exported.has(name)) this.#inShell.add(name)
    else if (isCertain) this.#inShell.delete(name)
    if (reach !== 'exports') this.values.set(name, afterChange(this.values.get(name), change, isCertain))
  }

  /** Whether a program may be given no such variable although the shell has a value for it. */
  mayStayInShell(name: string): boolean {
    return this.#inShell.has(name)
  }
}

/** The variables whose states count: those that say they do, and those that the values of the others name. */
function counted(values: ReadonlyMap<string, Values>, isRelevant: (name: string) => boolean): ReadonlySet<string> {
  const found = new Set([...values.keys()].filter(isRelevant))
  for (const name of found) for (const value of values.get(name) ?? []) for (const named of namesIn(value ?? '')) if (values.has(named)) found.add(named)
  return found
}

export type Plan = { readonly states: readonly ReadonlyMap<string, string>[]; readonly hasLeftOut: boolean }

/**
 * The states of the variables that the compose command at a place of the line may run in, each a map from a name to its value, and whether the states leave out the ways in which variables
 * that do not count may differ; or null where they are more than `MOST_STATES` or the line removes variables by words that it does not spell. A variable that is not in a state is not set.
 * What the commands in front of it set or remove is certain to take place where the line runs its commands one after another, and where it is the shell itself that runs them; where the
 * line has a list, a pipe or a group, each change may or may not have taken place; where it may run them again, those behind count too. A variable that a program takes (`isTaken`: the program
 * itself, or a file that it reads) may also be missing there where its value may stay in the shell; the words of the line are filled by the shell and have the value. `isNamed` is for those.
 */
export function statesFor(commands: readonly SimpleCommand[], at: number, line: string, directCount: number, isTaken: (name: string) => boolean, isNamed: (name: string) => boolean): Plan | null {
  const { isConditional, ...mode } = modeOf(withoutTextsOf(commands[at] as SimpleCommand, line))
  // A command that the line hands on (a text that a shell reads, an alias) is listed behind the commands the line gives itself, but it runs at the place of the one that hands it on:
  // where it may have run in front of this command it counts, and where this command is one that is handed on, all of them may have.
  const isLooping = mode.isLooping || at >= directCount || commands.some(({ words }) => words.some((word) => ALIASING.test(spelled(word))))
  const isReadonly = commands.some(mayFixAVariable)
  const typed = typedNames(commands)
  const isCertainPlace = !isConditional && !isLooping && !commands.some(mayChangeTheShell)
  const preceding = isLooping ? commands.map((command) => ({ command, isCertainPlace: false })) : [...commands.slice(0, at).map((command) => ({ command, isCertainPlace })), ...commands.slice(directCount).map((command) => ({ command, isCertainPlace: false }))]
  const held = new Held()
  const { values } = held
  for (const { command, isCertainPlace: isCertainHere } of preceding) {
    const changes = changesOf(command, isReadonly, typed)
    if (changes === 'opaque') return null
    for (const change of changes) held.make(change, change.isCertain && isCertainHere && opensItsFiles(command))
  }
  const own = ownChangesOf(commands[at] as SimpleCommand)
  if (own.clearsAll) for (const [name, before] of values) values.set(name, own.isUncertain ? new Set([...before, null]) : new Set([null]))
  for (const change of own.changes) held.make(change, change.isCertain)
  const counting = counted(values, (name) => isTaken(name) || isNamed(name))
  let states: readonly ReadonlyMap<string, string>[] = [new Map()]
  let hasLeftOut = false
  for (const [name, given] of values) {
    const isMissing = held.mayStayInShell(name)
    const all = isMissing && isTaken(name) ? new Set([null, ...given]) : given
    const choices = counting.has(name) ? [...all] : [[...all].at(-1) as string | null]
    hasLeftOut = hasLeftOut || (!counting.has(name) && all.size > 1) || (isMissing && !isTaken(name))
    states = states.flatMap((state) => choices.map((value) => (value === null ? state : new Map(state).set(name, value))))
    if (states.length > MOST_STATES) return null
  }
  return { states, hasLeftOut }
}
