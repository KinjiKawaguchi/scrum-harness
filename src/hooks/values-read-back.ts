import type { SimpleCommand } from './shell-words.ts'
import { toolOf } from './tool-names.ts'

/** Variables that a line sets and that code in the same line reads, by their names or with the whole environment: the value then counts as if it stood in the code. */

/** A word that gives a variable its value, or adds to it. */
export const SETS_A_VALUE = /^(\w+)\+?=/

/** The names by which code reads the whole environment. The `process` of node counts too, but for its parts that hold nothing of it. */
const READS_ENVIRONMENT = /(?<!-)\benv\b(?!=|-)|environ|Environ|ENVIRON|\b_?ENV\b|(?:[gG]et|print)_?env|\bglobalThis\b|child_process|subprocess|\b(?:exec|spawn|system|popen)\b|\$_SERVER\b|\bprocess\b(?!\.(?:std(?:in|out|err)|argv|exit(?:Code)?|cwd|cpuUsage|memoryUsage|hrtime|platform|pid|on|nextTick|execPath|versions?|kill)\b|[-/\w])/

/** A variable that the shell reads by a name it works out (`${!F*}`, `${(P)v}`), or gives a second name (`declare -n r=F`). */
const BY_ANOTHER_NAME = /\$\{(?:!|\([^)$]*P)|\bparameters\b/
const namesByAnother = ({ words }: SimpleCommand): boolean =>
  words.some((word) => BY_ANOTHER_NAME.test(word)) || (words.some((word) => ['declare', 'typeset', 'local', 'nameref'].includes(word)) && words.some((word) => /^-[A-Za-z]*n/.test(word) || word === 'nameref'))

/** Whether a command prints the variables with their values (`env`, `set`, `export -p`) for another one. */
const printsVariables = (command: SimpleCommand): boolean => {
  const [first = '', ...rest] = command.words.filter((word) => !SETS_A_VALUE.test(word))
  const isPrinting = toolOf(first) === 'printenv' || (['env', 'set', 'export', 'declare', 'typeset', 'local', 'readonly'].includes(toolOf(first)) && rest.every((word) => /^-[a-z0]*$/.test(word)))
  return isPrinting && (command.isPiped === true || command.redirects.length > 0 || (command.scope ?? []).length > 0)
}

/** For each command of a line, whether it gives a variable a value that code in the line reads: the code names the variable, or may read the whole environment. `isCode` says which commands run their texts or hand them on. */
export function valuesReadBack(commands: readonly SimpleCommand[], isCode: readonly boolean[]): readonly boolean[] {
  const texts = commands.flatMap(({ words, heredocs, inputs }, at) => (isCode[at] === true ? [...words.filter((word) => !SETS_A_VALUE.test(word) && !/^(?:\/usr\/bin\/)?env$/.test(word)), ...(heredocs ?? []), ...(inputs ?? [])] : []))
  const isEnvironmentRead = commands.some((command) => printsVariables(command) || namesByAnother(command)) || texts.some((text) => READS_ENVIRONMENT.test(text))
  const named = new Set(texts.flatMap((text) => text.match(/(?<![\w-])[A-Za-z_]\w*/g) ?? []))
  return commands.map(({ words }) => words.some((word) => { const name = SETS_A_VALUE.exec(word)?.[1]; return name !== undefined && (isEnvironmentRead || named.has(name)) }))
}
