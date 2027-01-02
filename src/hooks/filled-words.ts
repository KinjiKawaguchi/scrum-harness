import type { SimpleCommand } from './shell-words.ts'

/** Every word of a line that the shell puts a value in, in quotes or not. */
export const wordsFilled = (commands: readonly SimpleCommand[]): ReadonlySet<string> => new Set(commands.flatMap(({ words, filled }) => (filled ?? []).map((at) => words[at] ?? '')))
