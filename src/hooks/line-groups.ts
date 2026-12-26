import { checkTime } from './judging-time.ts'
import type { SimpleCommand } from './shell-words.ts'

/**
 * The parts of a line that run together (a group, a loop, a condition), as the places of the commands that open and close them, and the commands as the shell reads them, where the reader has cut
 * one in more than one piece.
 */

/** The words that open a group, and those that close one. */
const OPENS = new Set(['{', 'if', 'while', 'until', 'for', 'select', 'case'])
const CLOSES = new Set(['}', 'fi', 'done', 'esac'])
/** Those of a group that may run more than once: what stands in front of a command in it also runs behind it. */
const LOOPS = new Set(['while', 'until', 'for', 'select'])
/** The words that may stand in front of a command that the shell itself runs, a function too. */
export const IN_FRONT = new Set([...OPENS, 'then', 'else', 'elif', 'do', '!', 'time', 'coproc'])
export const isAssignment = (word: string): boolean => /^[A-Za-z_]\w*\+?=/.test(word)

/** The place of the word that the shell looks up as the name of a command, behind the words of its syntax and the assignments, or -1. */
export const placeOfName = (words: readonly string[]): number => words.findIndex((word) => !IN_FRONT.has(word) && !isAssignment(word))

export const hasInput = (command: SimpleCommand): boolean => command.heredocs !== undefined || (command.inputs ?? []).some((input) => input !== '/dev/null')

/** The words of a command behind those that define a function (`function name`) or say how often it runs (`repeat 2`). */
export function behindHead(words: readonly string[]): readonly string[] {
  const from = words[0] === 'function' ? 2 : 0
  const at = words.findIndex((word, index) => index >= from && !IN_FRONT.has(word) && !isAssignment(word))
  return words[at] === 'repeat' ? [...words.slice(from, at), ...words.slice(at + 2)] : words.slice(from)
}

/** The part of a line that runs together, as the places of its first command and of the one that closes it. */
export type Part = { readonly open: number; readonly close: number; readonly isLoop?: boolean; /** Whether its end was not found: zsh ends a loop in ways that are not read here */ readonly isOpen?: true; /** Whether the command that closes it has an input, which is that of the group */ readonly isFed?: boolean }

/** Whether a command stands in a substitution in the words of a command whose scope is given: the reader puts it in front of that command. */
export const isInWordsOf = (command: SimpleCommand | undefined, scope: readonly string[]): boolean => /\d[sb]$/.test(command?.scope?.[scope.length] ?? '')
/** The place of the first command that belongs to the one at a place: those of the substitutions in its words stand in front of it. */
export function startOf(commands: readonly SimpleCommand[], at: number): number {
  const scope = commands[at]?.scope ?? []
  let start = at
  while (start > 0 && isInWordsOf(commands[start - 1], scope)) start -= 1
  return start
}

/** A command as the shell reads it: the places of its pieces, that of the first command that belongs to it, and whether one of them has an input. */
export type Whole = { readonly open: number; readonly pieces: number[]; isFed: boolean }
/** The commands of a line as the shell reads them: a head and the body behind it in the same words are one. */
export function wholesOf(commands: readonly SimpleCommand[]): readonly Whole[] {
  const wholes: Whole[] = []
  // What a substitution in the words of a body runs stands between the head and the body, so the next piece is looked for by its scope.
  const begun = new Map<string, Whole>()
  commands.forEach((command, index) => {
    const place = (command.scope ?? []).join(' ')
    const whole = begun.get(place) ?? { open: startOf(commands, index), pieces: [], isFed: false }
    whole.pieces.push(index)
    whole.isFed ||= hasInput(command)
    if (command.piece !== undefined) begun.set(place, whole)
    else {
      begun.delete(place)
      wholes.push(whole)
    }
  })
  return wholes
}

type Opened = { readonly open: number; readonly isLoop: boolean }
const leftOpen = (commands: readonly SimpleCommand[], opened: readonly Opened[]): readonly Part[] => opened.map(({ open, isLoop }) => ({ open, isLoop, close: commands.length - 1, isOpen: true }))

/** The groups where each closing word ends what was opened last. A redirection on the closing command is the input of the group. */
function groupsInTurn(commands: readonly SimpleCommand[], wholes: readonly Whole[]): readonly Part[] {
  const opened: Opened[] = []
  const groups: Part[] = []
  for (const { open, pieces, isFed } of wholes) {
    const { words } = commands[pieces[0] as number] as SimpleCommand
    if (CLOSES.has(words[0] ?? '')) {
      const group = opened.pop()
      if (group !== undefined) groups.push({ ...group, close: pieces.at(-1) as number, isFed })
    }
    const inFront = behindHead(words)
    const isRepeated = inFront.length < words.length && words[0] !== 'function'
    // `repeat 2; do` and `repeat 2 do` open a group that ends in `done`.
    if (isRepeated && (inFront.length === 0 || inFront[0] === 'do')) opened.push({ open, isLoop: true })
    for (const word of openersIn(inFront)) opened.push({ open, isLoop: isRepeated || LOOPS.has(word) })
  }
  return [...groups, ...leftOpen(commands, opened)]
}

/** A group that waits for a word of its own, and whether it is the body of the one that was opened before it, which then ends with it (`for x { … }`). */
type Waiting = Opened & { readonly end: string; readonly isBody: boolean }
/** What stands in front of a piece: its first word, whether it is a count (`repeat 2`) or the head of a loop over words, whose body may stand behind a `;`, and where the group that ended last began. */
type Before = { readonly word: string; readonly isCount: boolean; readonly isLoopHead: boolean; readonly ended: number }
const endOf = (word: string): string => ({ '{': '}', if: 'fi', case: 'esac' })[word] ?? 'done'

/** The groups where each closing word ends the last one that waits for it, and the head of a loop or a condition ends with its body. */
function groupsByWord(commands: readonly SimpleCommand[], wholes: readonly Whole[]): readonly Part[] {
  const waiting: Waiting[] = []
  const groups: Part[] = []
  let before: Before = { word: '', isCount: false, isLoopHead: false, ended: 0 }
  for (const { open, pieces, isFed } of wholes) {
    const close = pieces.at(-1) as number
    if (!before.isLoopHead) before = { ...before, word: '' }
    let isRepeated = false
    for (const { words, piece } of pieces.map((index) => commands[index] as SimpleCommand)) {
      if (piece === 'whole') continue
      const [first = ''] = words
      if (CLOSES.has(first)) {
        checkTime()
        const from = waiting.findLastIndex(({ end }) => end === first)
        const ended = from === -1 ? [] : waiting.splice(from)
        // A condition goes on behind its first body (`} else {`).
        if (ended[0]?.isBody === true && piece !== 'head' && waiting.at(-1)?.end !== '}') ended.unshift(...waiting.splice(-1))
        for (const group of ended) groups.push({ open: group.open, isLoop: group.isLoop, close, isFed })
        before = { ...before, ended: ended[0]?.open ?? open }
      }
      const inFront = behindHead(words)
      const isCount = words.at(-2) === 'repeat'
      isRepeated ||= inFront.length < words.length && first !== 'function'
      const isDo = before.isCount && first === 'do'
      if (isDo) waiting.push({ open, isLoop: true, end: 'done', isBody: false })
      const isBody = before.word !== '' && before.word !== 'always' && !before.isCount && (first === '{' || first === 'else')
      const openers = openersIn(inFront)
      // What `always` runs has the input of the group in front of it.
      const start = before.word === 'always' ? before.ended : open
      openers.forEach((word, at) => waiting.push({ open: start, isLoop: isRepeated || LOOPS.has(word), end: word === 'case' && inFront[inFront.lastIndexOf('case') + 2] === '{' ? '}' : endOf(word), isBody: isBody && at === 0 }))
      before = { ...before, word: first, isCount, isLoopHead: ['for', 'select'].includes(openers.at(-1) ?? '') }
    }
  }
  return [...groups, ...leftOpen(commands, waiting)]
}

/** The words of the syntax in front of a command that open a group. */
function openersIn(words: readonly string[]): readonly string[] {
  const end = placeOfName(words)
  return (end === -1 ? words : words.slice(0, end)).filter((word) => OPENS.has(word))
}

/** The groups of a line. Where a loop ends without a word of its own the two ways to look for its end differ, and what stands in a group by either one is taken to have its input. */
export const groupsOf = (commands: readonly SimpleCommand[], wholes: readonly Whole[]): readonly Part[] => [...groupsInTurn(commands, wholes), ...groupsByWord(commands, wholes)]
