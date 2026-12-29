import { isInterpreter } from './command-reach.ts'
import type { SimpleCommand } from './shell-words.ts'
import { EDITORS, toolOf } from './tool-names.ts'

/**
 * A dollar sign that the shell puts nothing in the place of belongs to the code of the program that is run: the end of a line in a regular expression, or a part it found. It makes no path
 * unknown, so the guard judges the word without it. One that stands for a variable of the code itself can be any file, and stays.
 */

/** Every word of a line that the shell puts a value in, in quotes or not. */
export const wordsFilled = (commands: readonly SimpleCommand[]): ReadonlySet<string> => new Set(commands.flatMap(({ words, filled }) => (filled ?? []).map((at) => words[at] ?? '')))

/** The end of a line, or of a text: no name, brace, digit or sign of a variable follows it. */
const AT_AN_END = /\$(?![\w{(@&$!~+`'<>[-])/g

/** The text of a pattern: a dollar sign stands only at an end in it, so that no variable is read there and none of its places are worked out, and nothing in it is run (`(?{…})`, `(*{…})`, `#{…}`). */
const patternUpTo = (sign: string): string => `(?:(?!\\(\\s*[?*]\\s*(?:\\?\\s*)?\\{)(?:\\\\[^\\n]|[^\\\\$@#${sign}\\n]|\\$(?=[)|${sign}])))*`
/** A text that is put in: the parts that a pattern found, and no other variable. */
const textUpTo = (sign: string): string => `(?:\\\\[^\\n]|[^\\\\$@#${sign}\\n]|\\$(?:\\d+|[_&])(?![\\w[{-]))*`
const PATTERN = `/${patternUpTo('/')}/[imosx]*`
const SUBSTITUTION = ['/', '|', ',', '!'].map((sign) => `s\\${sign}${patternUpTo(sign)}\\${sign}${textUpTo(sign)}\\${sign}[gimosx]*`).join('|')
const conditionOn = (pattern: string): string => `(?:\\(\\s*)?(?:!\\s*)?${pattern}(?:\\s*(?:&&|\\|\\||and|or)\\s*(?:!\\s*)?${pattern})*(?:\\s*\\))?`
const PRINTED = `(?:"${textUpTo('"')}"|\\$(?:\\d+|[_&])(?![\\w[{-]))`
/**
 * Code that is, from its first character to its last, substitutions and prints, each perhaps under a pattern. It is read from the start because only there is it known what a `/` is: one in a
 * string, in a comment or behind a number starts no pattern. A substitution, and a pattern behind an `m`, are perl's alone: in ruby the letter calls a function with the code behind it.
 */
const made = (statement: string): RegExp => new RegExp(`^\\s*${statement}(?:\\s*;\\s*${statement})*(?:\\s*;)?\\s*$`)
const PRINT = `(?:print|puts)(?:\\s*${PRINTED}(?:\\s*,\\s*${PRINTED})*)?`
const READS_AND_PRINTS = {
  perl: made(`(?:${SUBSTITUTION}|${PRINT}|next|last)(?:\\s+(?:if|unless)\\s*${conditionOn(`m?${PATTERN}`)})?(?![\\w])`),
  ruby: made(`(?:${PRINT}|next)(?:\\s+(?:if|unless)\\s*${conditionOn(PATTERN)})?(?![\\w])`),
}

/** The word of a command without the dollar signs that stand for nothing outside it, where the line shows that the shell leaves them alone. */
export function withoutOwnSigns(word: string, program: string, filled: ReadonlySet<string>): string {
  if (!word.includes('$') || filled.has(word)) return word
  const name = toolOf(program)
  // A word of an editor that starts with `+` is a command of its own; in its other words a variable that the editor puts in the place of a name stays.
  if (name === 'sed' || (EDITORS.has(name) && word.startsWith('+'))) return word.replaceAll('$', '')
  if (EDITORS.has(name)) return word.replace(AT_AN_END, '')
  if (!isInterpreter(name)) return word
  const language = /^(?:perl|ruby)/.exec(name)?.[0] as keyof typeof READS_AND_PRINTS | undefined
  if (language !== undefined) return READS_AND_PRINTS[language].test(word) ? word.replaceAll('$', '') : word
  return word.replace(AT_AN_END, '')
}
