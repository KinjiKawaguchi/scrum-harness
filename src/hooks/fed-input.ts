import { checkTime } from './judging-time.ts'
import type { SimpleCommand } from './shell-words.ts'

/**
 * Whether the line gives a command text on its input: by a redirection or a pipe of its own, by that of what runs it (a group, a subshell, a function, a string that a shell is given), or by
 * an `exec` that sets the input of the shell from there on.
 */

/** The words that open a group, and those that close one. */
const OPENS = new Set(['{', 'if', 'while', 'until', 'for', 'select', 'case'])
const CLOSES = new Set(['}', 'fi', 'done', 'esac'])
/** Those of a group that may run more than once: what stands in front of a command in it also runs behind it. */
const LOOPS = new Set(['while', 'until', 'for', 'select'])
/** The words that may stand in front of a command that the shell itself runs, a function too. */
const IN_FRONT = new Set([...OPENS, 'then', 'else', 'elif', 'do', '!', 'time', 'coproc'])
const isAssignment = (word: string): boolean => /^[A-Za-z_]\w*\+?=/.test(word)

/** The place of the word that the shell looks up as the name of a command, behind the words of its syntax and the assignments, or -1. */
export const placeOfName = (words: readonly string[]): number => words.findIndex((word) => !IN_FRONT.has(word) && !isAssignment(word))

const hasInput = (command: SimpleCommand): boolean => command.heredocs !== undefined || (command.inputs ?? []).some((input) => input !== '/dev/null')

/** The words of a command behind those that define a function (`function name`) or say how often it runs (`repeat 2`). */
function behindHead(words: readonly string[]): readonly string[] {
  const from = words[0] === 'function' ? 2 : 0
  const at = words.findIndex((word, index) => index >= from && !IN_FRONT.has(word) && !isAssignment(word))
  return words[at] === 'repeat' ? [...words.slice(from, at), ...words.slice(at + 2)] : words.slice(from)
}

/** The words that leave the command behind them to the shell itself. */
const LEAVES_TO_THE_SHELL = new Set(['command', 'builtin', 'noglob', 'nocorrect', '-'])
/** Whether a command is an `exec` that sets the input of the shell it stands in, whatever words of the syntax stand in front of it. */
export function setsInput(command: SimpleCommand): boolean {
  if (!hasInput(command)) return false
  const words = behindHead(command.words)
  return words.find((word, at) => !IN_FRONT.has(word) && !isAssignment(word) && !LEAVES_TO_THE_SHELL.has(word) && (at === 0 || !word.startsWith('-'))) === 'exec'
}

/** The part of a line that runs together, as the places of its first command and of the one that closes it. */
type Part = { readonly open: number; readonly close: number; readonly isLoop?: boolean; /** Whether its end was not found: zsh ends a loop in ways that are not read here */ readonly isOpen?: true }

/** Whether a command stands in a substitution in the words of a command whose scope is given: the reader puts it in front of that command. */
const isInWordsOf = (command: SimpleCommand | undefined, scope: readonly string[]): boolean => /\d[sb]$/.test(command?.scope?.[scope.length] ?? '')
/** The place of the first command that belongs to the one at a place: those of the substitutions in its words stand in front of it. */
function startOf(commands: readonly SimpleCommand[], at: number): number {
  const scope = commands[at]?.scope ?? []
  let start = at
  while (start > 0 && isInWordsOf(commands[start - 1], scope)) start -= 1
  return start
}

/** The groups of a line. A redirection on the closing command is the input of the group. */
function groupsOf(commands: readonly SimpleCommand[]): readonly Part[] {
  const opened: { readonly open: number; readonly isLoop: boolean }[] = []
  const groups: Part[] = []
  commands.forEach(({ words }, index) => {
    if (CLOSES.has(words[0] ?? '')) {
      const group = opened.pop()
      if (group !== undefined) groups.push({ ...group, close: index })
    }
    const inFront = behindHead(words)
    const isRepeated = inFront.length < words.length && words[0] !== 'function'
    // `repeat 2; do` and `repeat 2 do` open a group that ends in `done`.
    if (isRepeated && (inFront.length === 0 || inFront[0] === 'do')) opened.push({ open: startOf(commands, index), isLoop: true })
    const end = placeOfName(inFront)
    for (const word of end === -1 ? inFront : inFront.slice(0, end)) if (OPENS.has(word)) opened.push({ open: startOf(commands, index), isLoop: isRepeated || LOOPS.has(word) })
  })
  return [...groups, ...opened.map((group): Part => ({ ...group, close: commands.length - 1, isOpen: true }))]
}

type Body = Part & { readonly name: string }

/** The functions that a line defines, each with its body: a group, or a subshell. */
function functionsOf(commands: readonly SimpleCommand[], groups: readonly Part[]): readonly Body[] {
  return commands.flatMap(({ words, scope = [], definesFunction }, at): readonly Body[] => {
    const isInOne = words[0] === 'function' && words.length > 2
    if (!isInOne && definesFunction !== true && words[0] !== 'function') return []
    const name = (words[0] === 'function' ? words[1] : words.at(-1)) ?? ''
    const open = isInOne ? startOf(commands, at) : at + 1
    const id = isInOne ? undefined : commands[open]?.scope?.[scope.length]
    if (id?.endsWith('g') === true) return [{ name, open, close: commands.findLastIndex((one) => one.scope?.[scope.length] === id) }]
    // A body without a group is one command, behind those of the substitutions in its words.
    let whole = isInOne ? at : open
    while (whole < commands.length - 1 && isInWordsOf(commands[whole], scope)) whole += 1
    const last = Math.max(whole, ...groups.filter((group) => group.open === open).map(({ close }) => close))
    return [{ name, open, close: last }]
  })
}

/** A scope of a line: those in it by their names, whether one hands its output on into it, and whether the last command in it hands its own on. */
type Level = { readonly inner: Map<string, Level>; readonly isEntered: boolean; isPiped: boolean }

/**
 * For each command of a line, whether a pipe stands in front of it, or of a subshell around it. Behind a subshell the pipe is that of its last command. What a substitution in the words
 * of a command runs stands between the two and is passed over. The commands are gone through once, with the scopes around each of them.
 */
function behindPipes(commands: readonly SimpleCommand[]): readonly boolean[] {
  const line: Level = { inner: new Map(), isEntered: false, isPiped: false }
  return commands.map(({ scope = [], isPiped }) => {
    checkTime()
    const around = [line]
    for (const name of scope) {
      const outer = around.at(-1) as Level
      const level = outer.inner.get(name) ?? { inner: new Map(), isEntered: outer.isPiped, isPiped: false }
      outer.inner.set(name, level)
      around.push(level)
    }
    const isBehind = around.at(-1)?.isPiped === true || around.some(({ isEntered }) => isEntered)
    around.forEach((level, depth) => {
      if ((scope[depth] ?? 'g').endsWith('g')) level.isPiped = isPiped === true
    })
    return isBehind
  })
}

/** For each command of a line, whether a subshell around it has a redirection of its input: it stands behind the subshell, as a command without words. */
function inFedSubshells(commands: readonly SimpleCommand[]): readonly boolean[] {
  // For each scope of the command behind, whether the first command outside of it is such a redirection.
  let behind: readonly boolean[] = []
  return commands.map((_, index) => commands.length - 1 - index).map((at) => {
    checkTime()
    const next = commands[at + 1]
    const isRedirection = next !== undefined && next.words.length === 0 && hasInput(next)
    behind = (commands[at]?.scope ?? []).map((name, depth) => (next?.scope?.[depth] === name ? behind[depth] === true : isRedirection))
    return behind.some((one) => one)
  }).reverse()
}

/** For each command of a line, whether it stands in one of these parts. */
function inParts(length: number, parts: readonly Part[]): readonly boolean[] {
  const changes = new Array<number>(length + 1).fill(0)
  for (const { open, close } of parts) {
    changes[open] = (changes[open] as number) + 1
    changes[close + 1] = (changes[close + 1] as number) - 1
  }
  let depth = 0
  return changes.slice(0, length).map((change) => (depth += change) > 0)
}

/** The functions whose call has an input, by the commands that have one: a function that is called in such a function has it too. */
function fedFunctions(commands: readonly SimpleCommand[], isFedAlone: readonly boolean[], functions: readonly Body[]): readonly Body[] {
  const names = commands.map(({ words }) => words[placeOfName(words)] ?? '')
  const bodies = Map.groupBy(functions, ({ name }) => name)
  const open = [...new Set(names.filter((name, at) => isFedAlone[at] === true && bodies.has(name)))]
  const found = new Set(open)
  for (let name = open.pop(); name !== undefined; name = open.pop()) {
    for (const body of bodies.get(name) ?? []) {
      for (const called of names.slice(body.open, body.close + 1)) {
        if (!bodies.has(called) || found.has(called)) continue
        found.add(called)
        open.push(called)
      }
    }
  }
  return functions.filter(({ name }) => found.has(name))
}

/**
 * The place from which on the commands of a line read what an `exec` gave the shell, or -1 where none does. A text that the shell reads itself may hold one too (`isInputSet`). In a loop the
 * commands in front of it run behind it as well. A function with one in it stands in front of its call, and so of all that runs behind that.
 */
function setFrom(commands: readonly SimpleCommand[], groups: readonly Part[]): number {
  const first = commands.findIndex((command) => command.isInputSet === true || setsInput(command))
  return groups.reduce((from, { open, close, isLoop }) => (isLoop === true && first <= close ? Math.min(from, open) : from), first)
}

type Fed = { /** Where the command stands: by itself, a pipe, a group or an `exec` */ readonly inPlace: boolean; /** Also by the call of a function, or by the command that it was read out of */ readonly atAll: boolean }

/** For each command of a line, whether it is given text on its input. */
function fedIn(commands: readonly SimpleCommand[]): readonly Fed[] {
  const all = groupsOf(commands)
  const groups = all.filter(({ isOpen }) => isOpen !== true)
  const isBehindPipe = behindPipes(commands)
  const isInFedSubshell = inFedSubshells(commands)
  const isInFedGroup = inParts(commands.length, groups.filter(({ open, close }) => commands[open - 1]?.isPiped === true || hasInput(commands[close] as SimpleCommand)))
  const from = setFrom(commands, all)
  const inPlace = commands.map((command, at) => hasInput(command) || command.words[0] === 'coproc' || isBehindPipe[at] === true || isInFedSubshell[at] === true || isInFedGroup[at] === true || (from !== -1 && at >= from))
  const isFedAlone = inPlace.map((isIn, at) => isIn || commands[at]?.isFed === true)
  // What a function runs has the input of each call of it.
  const isInFedFunction = inParts(commands.length, fedFunctions(commands, isFedAlone, functionsOf(commands, groups)))
  return inPlace.map((isIn, at) => ({ inPlace: isIn, atAll: isFedAlone[at] === true || isInFedFunction[at] === true }))
}

/** What was found for a line: it is asked about for each of its commands. */
const known = new WeakMap<readonly SimpleCommand[], readonly Fed[]>()

/** Whether the command at a place of a line is given text on its input, and whether that is so where it stands. */
export function fedAt(commands: readonly SimpleCommand[], at: number): Fed {
  const found = known.get(commands) ?? fedIn(commands)
  known.set(commands, found)
  return found[at] ?? { inPlace: false, atAll: false }
}
