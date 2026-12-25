import type { SimpleCommand } from './shell-words.ts'

/** Whether the line gives a command text on its input: by a redirection or a pipe of its own, or by that of what runs it (a group, a subshell, a function, a string that a shell is given). */

/** The words that open a group, and those that close one. */
const OPENS = new Set(['{', 'if', 'while', 'until', 'for', 'select', 'case'])
const CLOSES = new Set(['}', 'fi', 'done', 'esac'])
/** The words that may stand in front of a command that the shell itself runs, a function too. */
const IN_FRONT = new Set([...OPENS, 'then', 'else', 'elif', 'do', '!', 'time', 'coproc'])
const isAssignment = (word: string): boolean => /^[A-Za-z_]\w*\+?=/.test(word)

/** The place of the word that the shell looks up as the name of a command, behind the words of its syntax and the assignments, or -1. */
export const placeOfName = (words: readonly string[]): number => words.findIndex((word) => !IN_FRONT.has(word) && !isAssignment(word))

const hasInput = (command: SimpleCommand): boolean => command.heredocs !== undefined || (command.inputs ?? []).some((input) => input !== '/dev/null')

/** The part of a line that runs together, as the places of its first command and of the one that closes it. */
type Part = { readonly open: number; readonly close: number }

/** The groups of a line. A redirection on the closing command is the input of the group. */
function groupsOf(commands: readonly SimpleCommand[]): readonly Part[] {
  const opened: number[] = []
  const groups: Part[] = []
  commands.forEach(({ words }, index) => {
    if (CLOSES.has(words[0] ?? '')) {
      const open = opened.pop()
      if (open !== undefined) groups.push({ open, close: index })
    }
    const inFront = words[0] === 'function' ? words.slice(2) : words
    const end = placeOfName(inFront)
    for (const word of end === -1 ? inFront : inFront.slice(0, end)) if (OPENS.has(word)) opened.push(index)
  })
  return groups
}

type Body = Part & { readonly name: string }

/** The functions that a line defines, each with its body: a group, or a subshell. */
function functionsOf(commands: readonly SimpleCommand[], groups: readonly Part[]): readonly Body[] {
  return commands.flatMap(({ words, scope = [], definesFunction }, at): readonly Body[] => {
    const isInOne = words[0] === 'function' && words.length > 2
    if (!isInOne && definesFunction !== true && words[0] !== 'function') return []
    const name = (words[0] === 'function' ? words[1] : words.at(-1)) ?? ''
    const open = isInOne ? at : at + 1
    const id = isInOne ? undefined : commands[open]?.scope?.[scope.length]
    if (id !== undefined) return [{ name, open, close: commands.findLastIndex((one) => one.scope?.[scope.length] === id) }]
    const last = Math.max(open, ...groups.filter((group) => group.open === open).map(({ close }) => close))
    return [{ name, open, close: last }]
  })
}

/**
 * For each command of a line, whether a pipe stands in front of it, or of a subshell around it. Behind a subshell the pipe is that of its last command. What a substitution in the words
 * of a command runs stands between the two and is passed over. The commands are gone through once: `last` says for each scope whether the last command in it hands its output on, and
 * `entered` whether one did when a scope was entered.
 */
function behindPipes(commands: readonly SimpleCommand[]): readonly boolean[] {
  const last = new Map<string, boolean>()
  const entered = new Map<string, boolean>()
  return commands.map(({ scope = [], isPiped }) => {
    const around = ['', ...scope.map((_, depth) => scope.slice(0, depth + 1).join('/'))]
    around.slice(1).forEach((one, depth) => {
      if (!entered.has(one)) entered.set(one, last.get(around[depth] as string) ?? false)
    })
    const isBehind = last.get(around.at(-1) as string) === true || around.some((one) => entered.get(one) === true)
    around.forEach((one, depth) => {
      if ((scope[depth] ?? 'g').endsWith('g')) last.set(one, isPiped === true)
    })
    return isBehind
  })
}

/** For each command of a line, whether a subshell around it has a redirection of its input: it stands behind the subshell, as a command without words. */
function inFedSubshells(commands: readonly SimpleCommand[]): readonly boolean[] {
  // For each scope of the command behind, whether the first command outside of it is such a redirection.
  let behind: readonly boolean[] = []
  return commands.map((_, index) => commands.length - 1 - index).map((at) => {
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

type Fed = { /** Where the command stands: by itself, a pipe, a group or an `exec` */ readonly inPlace: boolean; /** Also by the call of a function, or by the command that it was read out of */ readonly atAll: boolean }

/** For each command of a line, whether it is given text on its input. */
function fedIn(commands: readonly SimpleCommand[]): readonly Fed[] {
  const groups = groupsOf(commands)
  const isBehindPipe = behindPipes(commands)
  const isInFedSubshell = inFedSubshells(commands)
  const isInFedGroup = inParts(commands.length, groups.filter(({ open, close }) => commands[open - 1]?.isPiped === true || hasInput(commands[close] as SimpleCommand)))
  // Behind an `exec` that redirects the shell, everything reads what it was given.
  const exec = commands.findIndex(({ words }, at) => words[0] === 'exec' && hasInput(commands[at] as SimpleCommand))
  const inPlace = commands.map((command, at) => hasInput(command) || command.words[0] === 'coproc' || isBehindPipe[at] === true || isInFedSubshell[at] === true || isInFedGroup[at] === true || (exec !== -1 && at > exec))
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
