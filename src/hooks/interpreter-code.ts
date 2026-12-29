import { changesOrRuns, isMerelyRead } from './code-reads.ts'
import { isInterpreter } from './command-reach.ts'
import { nameOf } from './disk-names.ts'
import type { SimpleCommand } from './shell-words.ts'
import { toolOf } from './tool-names.ts'

/** The longest code an interpreter is given that is read: a longer one is refused without being read, since reading it takes time the hook does not have. */
export const MOST_INTERPRETER_CODE = 32_768

/** Whether a word of an interpreter's command is code: it has a space, a parenthesis or a quote in it, or is an option that carries code (`-e...`, `--eval=...`). Code too long to judge counts. A file's name is not code. */
export const isCodeWord = (word: string): boolean => word.length > MOST_INTERPRETER_CODE || /[\s()'"]/.test(word) || (/^-[ceE]./.test(word) && /[^\w.\/=-]/.test(word)) || /^--(?:eval|command|print)=/.test(word)

/** Whether the code an interpreter may take from its input does more than read, or changes or runs what the guard knows of, or is too long to judge. */
export function isCodeOnInputBeyondReading(code: ReturnType<typeof codeOnInput>): boolean {
  return code.mustOnlyRead.some(({ code: one, programs }) => one.length > MOST_INTERPRETER_CODE || !isMerelyRead(one, programs)) || code.mustNotChange.some((one) => one.length > MOST_INTERPRETER_CODE || changesOrRuns(one))
}

/**
 * What an interpreter on a command line may take as its code from its input: the bodies of its here-documents, what a printing command says, and what a command is redirected from.
 * Code can also reach it from a variable, a group, another program, so every code word of every command is looked at for what changes or runs, too.
 */
export function codeOnInput(commands: readonly SimpleCommand[]): { readonly mustOnlyRead: readonly { readonly code: string; readonly programs: readonly string[] }[]; readonly mustNotChange: readonly string[] } {
  const feeders = commands.filter((command) => ['echo', 'printf', 'cat'].includes(toolOf(command.words[0] ?? ''))).flatMap((command) => command.words.slice(1).filter(isCodeWord))
  const all = commands.flatMap(({ words }) => words.filter((word) => isInterpreter(nameOf(word))))
  // What stands on the input of an interpreter is its own code; what another command is given may reach any of them.
  const own = ({ words }: SimpleCommand): readonly string[] => (isInterpreter(nameOf(words[0] ?? '')) ? words.slice(0, 1) : all)
  return {
    mustOnlyRead: [...commands.flatMap((command) => [...(command.heredocs ?? []), ...(command.inputs ?? [])].map((code) => ({ code, programs: own(command) }))), ...feeders.map((code) => ({ code, programs: all }))],
    mustNotChange: commands.flatMap((command) => command.words.filter(isCodeWord)),
  }
}
