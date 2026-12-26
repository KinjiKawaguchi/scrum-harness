/**
 * Where the head of a loop or a condition ends, and its body or the next part starts in the same words: the shells ask for no `;` or line break there (`for x do …`, `while { …; } do …`, `repeat 2 …`).
 */

/** The words that end a part of a compound command. What follows one is the next part (`} do …`, `fi then …`, `} else …`). */
const CLOSES = new Set(['}', 'fi', 'done', 'esac'])
const OPENS_A_BODY = new Set(['do', '{'])
/** The loops that name a variable. */
const NAMES_A_VARIABLE = new Set(['for', 'foreach', 'select'])
/** The words of the shell's syntax that a command may follow. */
export const BEFORE_A_COMMAND = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'time'])

/** The words of the command that is being read. */
export type Head = {
  readonly words: readonly string[]
  /** The place of its first word that no syntax of the shell puts in front of a command, or -1 where there is none yet. */
  readonly from: number
  /** The places of the words that had a quote or a backslash in them: those are no syntax. */
  readonly quoted: ReadonlySet<number>
}

/** Whether the word that comes next starts a command of its own, whichever shell reads the line. */
export function endsBefore({ words, from, quoted }: Head, next: string, isNextQuoted: boolean): boolean {
  const first = words[0] ?? ''
  if (words.length === 1 && !quoted.has(0) && (CLOSES.has(first) || (first === 'always' && next === '{' && !isNextQuoted))) return true
  if (from === -1 || quoted.has(from) || words.length === from + 1) return false
  if (words[from] === 'repeat') return true
  return NAMES_A_VARIABLE.has(words[from] as string) && !isNextQuoted && OPENS_A_BODY.has(next)
}

/** The place of the first word of the command that is no syntax in front of it, once the next word stands behind the others; -1 where there is none yet. */
export function fromWith({ words, from, quoted }: Head, next: string, isNextQuoted: boolean): number {
  if (isNextQuoted) return from === -1 ? words.length : from
  if (quoted.has(from)) return from
  // A loop with a list has no body in the same words. The name of the variable may be `in` too, so the list is looked for behind it.
  if (next === 'in' && NAMES_A_VARIABLE.has(words[from] ?? '') && words.length >= from + 2) return words.length
  if (from === -1) return BEFORE_A_COMMAND.has(next) || next === 'coproc' || (words.at(-1) === 'time' && /^-[-p]$/.test(next)) ? -1 : words.length
  // `function name` and `coproc name` stand in front of a command that is a loop, a condition or a group.
  if (words[from] !== 'function' && !(words[from - 1] === 'coproc' && words.length === from + 1)) return from
  if (BEFORE_A_COMMAND.has(next)) return -1
  return next === 'repeat' || NAMES_A_VARIABLE.has(next) ? words.length : from
}

/** Whether the last word is a brace that zsh takes for the end of a group wherever it stands (`{ true } do …`), and bash for a word of the command. */
export const endsInZsh = ({ words, quoted }: Head): boolean => words.length > 1 && words.at(-1) === '}' && !quoted.has(words.length - 1)
