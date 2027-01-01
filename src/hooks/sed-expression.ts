/**
 * Which word of a `sed` is its expression, where that can be told for sure. The guard reads a word that a `sed -i` is given as a file it may write, a pattern in it
 * as the shell would expand it. A quoted expression is never expanded, and its brackets and stars are its own, so it is read as the path it is written as and as
 * no pattern. It is still read as a path: where one `sed` takes it for a file, that file is the one the word names.
 */
import { isAssignment, unwrap } from './command-reach.ts'
import { hasPattern } from './pattern-reach.ts'
import { quotedAt } from './quoted-words.ts'
import { isPlainScript } from './sed-script.ts'
import type { SimpleCommand } from './shell-words.ts'

/** The options beside which the first operand is the expression: none gives an expression or a file of one, and none takes the next word (but see `-i` below). */
const OPTION = /^(?:-[nEr]+|-[nEr]*i(?:\.\w+)?|--in-place(?:=\.\w+)?|--quiet|--silent|--regexp-extended)$/
/** The empty suffix that BSD `sed` takes in the word behind `-i`. */
const isEmptySuffix = (word: string, before: string): boolean => word === '' && /^-[nEr]*i$/.test(before)
/** The longest expression that is read: a longer one is judged as any word is, so that reading it takes no time worth counting. */
const MOST_EXPRESSION = 4_096

/** What may stand in front of the program and hands it its words as they are. Any other may join them into a text that a shell reads again, or make other words of them. */
const PASSES_ITS_WORDS: ReadonlySet<string> = new Set(['command', 'env', 'nice', 'nohup', 'time', 'timeout'])
/** `env -S` makes words of a text. */
const SPLITS_A_TEXT = /^(?:-[^-]*S|--split-string)/

/** The programs that give a name a meaning, or read a file that may. */
const DEFINES: ReadonlySet<string> = new Set(['.', 'alias', 'autoload', 'disable', 'enable', 'functions', 'hash', 'source', 'zmodload'])
/** The programs that set the variables they are told the names of. */
const SETS: ReadonlySet<string> = new Set(['declare', 'export', 'float', 'for', 'getopts', 'integer', 'local', 'printf', 'read', 'readonly', 'select', 'set', 'typeset', 'vared'])
/** A word that gives the search path, or a table of the shell's names, a value; `function`, and a value that is `alias`. */
const GIVES = /^(?:(?:PATH|path|FPATH|fpath)(?:\+?=|\[)|(?:aliases|functions|commands|BASH_ALIASES|BASH_CMDS)(?:\+?=|\[)|function$)|=alias$/
/** The same names alone, and a name that an expansion holds, where the program sets what it is told. */
const NAMES_TO_SET = /^(?:PATH|path|FPATH|fpath|[^=]*[$`].*)$/

/**
 * Whether a line can make `sed`, or what stands in front of it, mean something else: a function, an alias, the search path, or a file that the shell reads. It asks the commands that
 * are read in the line, and not its text, where the same signs stand in an expression or in code.
 */
export function canRedefine(commands: readonly SimpleCommand[]): boolean {
  return commands.some((command) => {
    const [program = '', ...told] = unwrap(command.words).rest
    return command.definesFunction === true || DEFINES.has(program) || command.words.some((word) => GIVES.test(word)) || (SETS.has(program) && told.some((word) => NAMES_TO_SET.test(word)))
  })
}

/** Whether the program is `sed` by that name alone and gets its words as they are: what stands in front of it is named without a folder too. */
function isPlainSed(command: SimpleCommand): boolean {
  const { rest, wrappers } = unwrap(command.words)
  const front = command.words.slice(0, command.words.length - rest.length)
  return command.words[front.length] === 'sed' && [...wrappers].every((wrapper) => PASSES_ITS_WORDS.has(wrapper)) && front.every((word) => isAssignment(word) || (!word.includes('/') && !SPLITS_A_TEXT.test(word)))
}

/**
 * The place in `words` of the expression of a `sed`, or null where it cannot be told or is not one that is read as no pattern. `words` are those of `command` behind what stands in
 * front of the program. Only a word that `line` itself has in quotes, in a command that runs as it is written there, is one; and none in a line that can give a name another
 * meaning (`isRedefining`, as `canRedefine` says), where `sed` may be something else that reads its words again.
 */
export function expressionAt(command: SimpleCommand, words: readonly string[], line: string, isRedefining: boolean): number | null {
  if (isRedefining || words.slice(1).some((word) => word.startsWith('-') && !OPTION.test(word)) || !isPlainSed(command)) return null
  const at = words.findIndex((word, index) => index > 0 && !word.startsWith('-') && !isEmptySuffix(word, words[index - 1] as string))
  const word = words[at]
  if (at === -1 || word === undefined || word.length > MOST_EXPRESSION || !hasPattern(word)) return null
  const inCommand = at + command.words.length - words.length
  if (command.words[inCommand] !== word || command.expanding?.includes(inCommand) === true || command.filled?.includes(inCommand) === true) return null
  const given = quotedAt(command.words, line, inCommand)
  return given !== null && isPlainScript(given) ? at : null
}
