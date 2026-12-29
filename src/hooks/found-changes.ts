import { allCommands, effective, SHELLS } from './command-reach.ts'
import { reachesGuarded } from './find-tests.ts'
export { partsOfFind } from './find-tests.ts'
import type { SimpleCommand } from './shell-words.ts'
import { toolOf } from './tool-names.ts'

/**
 * What a search does to the files it finds: the program that it runs is judged like one that has a guarded file among its words. The file is not named in the line, so a mark stands for it:
 * `{}`, and in the text of a shell each variable that may hold what the shell is given.
 */

/** Tells whether a command writes to a file that one of its words names, where `isFile` tells such a word. */
export type Writes = (command: SimpleCommand, words: readonly string[], isFile: (word: string) => boolean) => boolean

export const WRITES_NOTHING: Writes = () => false

/** A word that is the file that was found, or one below it where that is a folder: the mark alone, or in front of a `/` or a pattern. With more behind it, it is the name of another file (`{}.bak`). */
const FOUND = /^(?:\.\/)?\{\}(?=$|[/*?[])/
const FOUND_IN_SHELL = /^(?:(?:\.\/)?\{\}|\$(?:\w+|[@*]|\{\w[^{}]*\}))(?=$|[/*?[])/
/** What stands in front of a file that an option or an operand of its own names (`of=…`, `--output=…`). */
const isMark = (mark: RegExp) => (word: string): boolean => mark.test(word.replace(/^(?:--?)?[\w-]+=/, ''))

/** The words of a tool that copies, with the folder that an option names at their end, where it stands without the option. */
function withPlaceLast(words: readonly string[]): readonly string[] {
  if (!/^(?:cp|install)$/.test(toolOf(words[0] ?? ''))) return words
  const at = words.findIndex((word) => /^(?:-[A-Za-z]*t.*|--target.*)$/.test(word) && !/^--target[\w-]*=$/.test(word))
  if (at === -1) return words
  const joined = /^(?:-[A-Za-z]*?t|--target[\w-]*=)(.+)$/.exec(words[at] as string)?.[1]
  return joined === undefined ? [...words.slice(0, at), ...words.slice(at + 2), words[at + 1] ?? '.'] : [...words.slice(0, at), ...words.slice(at + 1), joined]
}

const asText = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

/** Whether a command, in which `{}` stands for a file that was found, writes to that file: itself, by a program behind it, or in the text of a shell. */
export function changesFound(command: readonly string[], writes: Writes): boolean {
  const isWritten = (one: SimpleCommand, mark: RegExp): boolean => writes(one, withPlaceLast(effective(one.words)), isMark(mark))
  if (isWritten({ words: command, redirects: [] }, FOUND)) return true
  // Only a text among the words, or a shell, can hold a command that is not read from the words as they are.
  if (!command.some((word) => /\s/.test(word) || SHELLS.has(toolOf(word)))) return false
  return allCommands(command.map(asText).join(' ')).slice(1).some((one) => isWritten(one, FOUND_IN_SHELL))
}

/** Whether a `find` with these tests may hand a guarded file to a program that writes to it. */
export const changesByFind = (tests: readonly string[], guarded: readonly string[], writes: Writes): boolean => reachesGuarded(tests, guarded, (command) => changesFound(command, writes))
