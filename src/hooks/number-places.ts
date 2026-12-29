import { endOfBody, NO_END } from './substitution-end.ts'

/**
 * Where a shell works out a number or the name of an element, it runs a command substitution that it finds in the text, also one that stood in single quotes when the line was read:
 * the offset of a parameter, the subscript of an element, and the value of a variable that is worked out later. The commands in such a text are read as commands of the line.
 */

/** The programs that work out the words they are given as numbers or as names of elements. */
const WORKING_OUT = new Set(['let', '[[', '[', 'test', 'unset', 'declare', 'typeset', 'local', 'readonly', 'export', 'read', 'getopts', 'mapfile', 'readarray', 'wait'])
/** The words that may stand in front of a program. */
const IN_FRONT = /^(?:if|then|elif|else|do|while|until|!|\{|\}|always|time|builtin|command|exec|noglob|nocorrect|coproc|--?|-p|[A-Za-z_]\w*(?:\[[\s\S]*\])?\+?=[\s\S]*)$/
/** The words that stand in front of a program with one word of their own: a name or a count. */
const WITH_A_WORD = new Set(['function', 'repeat'])
/** The programs that work out a name behind an option of theirs. */
const NAMES_AN_ELEMENT: ReadonlyMap<string, RegExp> = new Map([['printf', /^-v/], ['print', /^-[A-Za-z]*v/], ['set', /^[-+][A-Za-z]*A/]])
/** A word that sets a variable or an element of one. */
const SETS_A_VARIABLE = /^[A-Za-z_]\w*(?:\[.*\])?\+?=/
/** A word that sets an element by a subscript of its own. */
const SETS_AN_ELEMENT = /^[A-Za-z_]\w*\[.*\]\+?=/
/** What stands in front of a bracket where zsh reads it as the subscript of a parameter without braces. */
const BEHIND_A_PARAMETER = /\$[~=^#+]*(?:\w+|[@*?$!#-])$/
/** The longest name that is looked for in front of a bracket. */
const LONGEST_NAME = 256
/** The character in front of a bracket that opens a subscript: the end of a name or of a group, or a special parameter. */
const ENDS_A_NAME = /[\w\]}@*]/
/** The special parameters that a bracket may follow behind `{`. */
const SPECIAL_PARAMETER = /[?$!#-]/

export type InNumberPlaces = {
  /** The commands that the substitutions hold, as text. */
  readonly bodies: readonly string[]
  /** Whether a substitution stands where the shell works it out, and what it holds cannot be read as commands. */
  readonly isUnread: boolean
}

/** Whether the shell works out the words of this command itself. */
export function worksOutNumbers(words: readonly string[]): boolean {
  let isTaken = false
  for (const word of words) {
    if (isTaken) isTaken = false
    else if (WITH_A_WORD.has(word)) isTaken = true
    else if (!IN_FRONT.test(word)) return isWorkingOutProgram(word, words)
  }
  return false
}

/** Whether a program, with the words of its command, works out the words it is given: by its name, or by an option of its own that is followed by the name of an element. */
function isWorkingOutProgram(program: string, words: readonly string[]): boolean {
  const names = NAMES_AN_ELEMENT.get(program)
  return WORKING_OUT.has(program) || (names !== undefined && words.some((word) => names.test(word)))
}

/** Whether a line works out a number somewhere, so that the value of a variable may be worked out. */
export const hasNumbers = (source: string): boolean => /\(\(|\$\[|\$\{[^}]*(?::(?![-=+?])|\[)|[\w}]\[[\s\S]{0,200}\]\+?=/.test(source)

/** Whether what stands in front of the position `at` lets a bracket there open a subscript: a name, a group, or a special parameter in braces. */
function isBehindAName(word: string, at: number): boolean {
  const before = word.charAt(at - 1)
  return ENDS_A_NAME.test(before) || (word.charAt(at - 2) === '{' && SPECIAL_PARAMETER.test(before))
}

type Open = { readonly kind: 'brace'; readonly hasOffset: boolean } | { readonly kind: 'bracket'; readonly isSubscript: boolean; readonly isOfParameter: boolean }
type Place = 'expansion' | 'subscript' | 'value'

/** Where the text in front of a position stands: in a `${…}` that has an offset or a subscript, in a subscript, in the value of a word that sets a variable, or in none. */
function placeOf(stack: readonly Open[], isSet: boolean): Place | null {
  const isInBraces = stack.some((open) => open.kind === 'brace')
  if (stack.some((open) => (open.kind === 'brace' ? open.hasOffset : open.isOfParameter))) return 'expansion'
  if (stack.some((open) => open.kind === 'bracket' && open.isSubscript)) return isInBraces ? 'expansion' : 'subscript'
  return isSet ? 'value' : null
}

/** The stack of what is open in front of the character at `at`, after it. A bracket in the value of a word that sets a variable, from `valueStart` on, is text. */
function afterCharacter(stack: readonly Open[], word: string, at: number, valueStart: number): readonly Open[] {
  const c = word[at]
  const top = stack[stack.length - 1]
  if (c === '$' && word[at + 1] === '{') return [...stack, { kind: 'brace', hasOffset: false }]
  if (c === '}' && top?.kind === 'brace') return stack.slice(0, -1)
  if (c === '[') return [...stack, { kind: 'bracket', isSubscript: at < valueStart && (at === 0 || isBehindAName(word, at)), isOfParameter: BEHIND_A_PARAMETER.test(word.slice(Math.max(0, at - LONGEST_NAME), at)) }]
  if (c === ']' && top?.kind === 'bracket') return stack.slice(0, -1)
  if (c === ':') return stack.map((open, place) => (place === stack.length - 1 ? { ...open, hasOffset: true } : open))
  return stack
}

/** Where a substitution starts at `at`: the first place of its body and the character that ends it, or none. */
function substitutionAt(word: string, at: number): { readonly from: number; readonly closer: string } | null {
  const two = word.slice(at, at + 2)
  if (two === '$(' || two === '<(' || two === '>(') return { from: at + 2, closer: ')' }
  if (word[at] === '`') return { from: at + 1, closer: '`' }
  if (two === '${' && /[ \t\n|]/.test(word[at + 2] ?? '')) return { from: at + 2 + (word[at + 2] === '|' ? 1 : 0), closer: '}' }
  return null
}

/** Whether a substitution that cannot be read stands where the shell works out its text itself, and the line is judged as unread. */
function isHeldUnread(place: Place, word: string, isWorkingOut: boolean, isWorkedOutLater: boolean): boolean {
  if (place === 'expansion') return true
  if (place === 'subscript') return isWorkingOut || SETS_AN_ELEMENT.test(word)
  return isWorkedOutLater
}

/** The commands that the substitutions hold, in the words of a command where the shell works out a number or the name of an element, and whether one of them cannot be read where it matters. */
export function inNumberPlaces(words: readonly string[], isWorkedOutLater = false): InNumberPlaces {
  const bodies: string[] = []
  let isUnread = false
  const isWorkingOut = worksOutNumbers(words)
  for (const word of words) {
    const setting = SETS_A_VARIABLE.exec(word)
    const isSet = setting !== null
    const valueStart = setting?.[0].length ?? word.length
    let stack: readonly Open[] = []
    for (let at = 0; at < word.length; at += 1) {
      const substitution = substitutionAt(word, at)
      const place = substitution === null ? null : placeOf(stack, isSet)
      if (substitution === null || place === null) {
        stack = afterCharacter(stack, word, at, valueStart)
        continue
      }
      const end = endOfBody(word, substitution.from, substitution.closer)
      if (end === NO_END) {
        isUnread ||= isHeldUnread(place, word, isWorkingOut, isWorkedOutLater)
        break
      }
      const body = word.slice(substitution.from, end)
      // `$((…))` is arithmetic, which holds no command of its own: what stands in it is found on the way on.
      if (word.startsWith('$((', at) && endOfBody(body, 1, ')') === body.length - 1) continue
      bodies.push(body)
      at = end
    }
  }
  return { bodies, isUnread }
}
