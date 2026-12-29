/**
 * The names that a program takes from a list (`xargs`, `tar -T`, `git --pathspec-from-file` and the like) are not words of its command. Each such command is judged once more as what
 * it comes to with the names in place, in the folders it runs in: the names written out, and, for the files of folders, the reading of those files by `xargs`. Only what the line and the
 * disk show is judged: a list whose names are not seen adds nothing to the answer.
 */

import { effective, unwrap, xargsMarks } from './command-reach.ts'
import { checkTime } from './judging-time.ts'
import { type Asked, type Names, namesOfFile, namesOnInput } from './list-sources.ts'
import { takingOf } from './list-takers.ts'
import { literal, written } from './list-words.ts'
import { linesOfParallel, PARALLELS, readBy } from './parallel-lines.ts'
import type { SimpleCommand } from './shell-words.ts'
import { toolOf } from './tool-names.ts'

type Folders = ReadonlyMap<SimpleCommand, readonly (string | null)[]>
/** A line to judge; `isReading` where it stands for the reading of the files of folders, which is judged without reading its list once more. */
type Line = { readonly text: string; readonly isReading: boolean }
/** The lines that a command comes to in one of its folders. */
type Lines = (folder: string | null) => readonly Line[]
/** The command with words of a line, already written, where the names go. */
type Filled = (names: readonly string[]) => readonly string[]

const writtenAll = (command: SimpleCommand): readonly string[] => command.words.map((word, at) => written(word, command.filled?.includes(at) === true))
const asWritten = (text: string): Line => ({ text, isReading: false })

/** The programs that only print their words: a list adds nothing to what they do. */
const ONLY_PRINTS = new Set(['echo', 'printf'])
/** The programs that read and write no file that a word names, so the files of folders are not read for them. */
const TOUCHES_NO_FILE = new Set(['basename', 'dirname', 'true', 'false'])

/** The lines with the names written out, and the reading of the files of the folders that are seen. `asWord` writes a name for the line it goes into. */
function filledWith(names: Names, together: Filled, program: string, asWord: (name: string) => string = literal): readonly Line[] {
  if (names === null || ONLY_PRINTS.has(program)) return []
  const out = names.literal.length === 0 ? [] : together(names.literal.map(asWord)).map(asWritten)
  if (TOUCHES_NO_FILE.has(program)) return out
  return [...names.finds.map((find) => ({ text: `${find.line} | xargs cat`, isReading: true })), ...out]
}

/** The lines of a program that names its list in an option. */
function ofTaker(commands: readonly SimpleCommand[], at: number): Lines | null {
  const command = commands[at] as SimpleCommand
  const words = effective(command.words)
  const taking = takingOf(words)
  if (taking === null) return null
  const quoted = writtenAll(command)
  const front = quoted.slice(0, command.words.length - words.length)
  const filled: Filled = (names) => [[...front, ...taking.written(quoted.slice(front.length), names)].join(' ')]
  return (folder) => {
    const asked: Asked = { commands, folder, form: taking.form, isNul: taking.isNul }
    const names = taking.place === '-' ? namesOnInput(asked, at) : namesOfFile(asked, taking.place.file, command)
    return filledWith(names, filled, toolOf(words[0] ?? ''))
  }
}

/** The command of `xargs` with a name in the place of the mark. A word that holds more than the mark keeps the rest. */
function marked(rest: readonly string[], isFilled: (at: number) => boolean, marks: readonly string[], name: string): string {
  const bare = name.replace(/^(['"])([\s\S]*)\1$/, '$2')
  return rest.map((word, at) => {
    const mark = marks.find((one) => word.includes(one))
    if (mark === undefined) return written(word, isFilled(at))
    return word === mark ? name : written(word.split(mark).join(bare), isFilled(at))
  }).join(' ')
}

/** The option that names the file of `xargs`, alone or behind options that take no value; what stands behind it is the file. */
const ARG_FILE = /^-[0oprtx]*a|^--arg-file=?/

/** Where `xargs` reads its names: a file that an option names, or its input. */
function fileOfXargs(options: readonly string[]): string | null {
  const at = options.findIndex((word) => ARG_FILE.test(word))
  if (at === -1) return null
  const stuck = (options[at] as string).replace(ARG_FILE, '')
  return stuck !== '' ? stuck : (options[at + 1] ?? '')
}

/** The lines of the command that `xargs` runs: with all the names behind it, or with each in the place of its mark. */
function ofXargs(commands: readonly SimpleCommand[], at: number): Lines | null {
  const command = commands[at] as SimpleCommand
  const { rest, wrappers } = unwrap(command.words)
  if (!wrappers.has('xargs') || rest.length === 0) return null
  const behind = command.words.length - rest.length
  const options = command.words.slice(0, behind)
  const file = fileOfXargs(options)
  const isNul = options.some((word) => /^-[A-Za-z]*0|^--null/.test(word))
  const marks = options.some((word) => /^-[A-Za-z0]*[IJi]|^--replace/.test(word)) ? xargsMarks(options) : []
  const isFilled = (index: number): boolean => command.filled?.includes(behind + index) === true
  const isMarked = rest.some((word) => marks.some((mark) => word.includes(mark)))
  const plain = rest.map((word, index) => written(word, isFilled(index)))
  // With a mark there is a command for each name. They are judged as one line, since a line is judged with its own setting up and a list has hundreds of names.
  const each: Filled = (names) => [isMarked ? names.map((name) => marked(rest, isFilled, marks, name)).join(' ; ') : [...plain, ...names].join(' ')]
  return (folder) => {
    const asked: Asked = { commands, folder, form: 'words', isNul }
    return filledWith(file === null ? namesOnInput(asked, at) : namesOfFile(asked, file, command), each, toolOf(rest[0] ?? ''))
  }
}

const unquoted = (word: string): string => word.replace(/^(['"])([\s\S]*)\1$/, '$2')

/** The lines of `parallel` that reads its values from its input or from files. It quotes each value by itself, so the names are given to it as they stand. */
function ofParallel(commands: readonly SimpleCommand[], at: number): Lines | null {
  const command = commands[at] as SimpleCommand
  const words = effective(command.words)
  const name = toolOf(words[0] ?? '')
  if (!PARALLELS.has(name)) return null
  const { files, isInputRead } = readBy(name, words.slice(1))
  if (files.length === 0 && !isInputRead) return null
  const each: Filled = (names) => linesOfParallel(name, words.slice(1), [names.map(unquoted).join('\n')]) ?? []
  return (folder) => {
    const asked: Asked = { commands, folder, form: 'lines', isNul: false }
    const all = [...(isInputRead ? [namesOnInput(asked, at)] : []), ...files.filter((file) => file !== '-').map((file) => namesOfFile(asked, file, command))]
    // `parallel` gives its words to a shell, where a program that only prints, or that reads no file, can do more than that: none is passed over.
    return all.flatMap((names) => filledWith(names, each, '', (one) => one))
  }
}

function linesOf(commands: readonly SimpleCommand[], at: number): Lines | null {
  const command = commands[at] as SimpleCommand
  if (command.isGiven === true) return null
  return unwrap(command.words).wrappers.has('xargs') ? ofXargs(commands, at) : (ofParallel(commands, at) ?? ofTaker(commands, at))
}

/** Why a command that takes names from a list is refused with those names, or null. `judge` answers for a line that runs in a folder. */
export function listedReason(commands: readonly SimpleCommand[], foldersOf: Folders, judge: (line: string, folder: string, isReading: boolean) => string | null): string | null {
  const judged = new Set<string>()
  for (const [at, command] of commands.entries()) {
    checkTime()
    const found = linesOf(commands, at)
    if (found === null) continue
    for (const folder of foldersOf.get(command) ?? [null]) {
      for (const { text, isReading } of found(folder)) {
        // Where the folder is lost, the names are judged at the root, and the files of a folder are not seen.
        const key = `${folder ?? '/'}\0${text}`
        if (judged.has(key) || (folder === null && isReading)) continue
        judged.add(key)
        const reason = judge(text, folder ?? '/', isReading)
        if (reason !== null) return `a command takes names from a list, and with them ${reason}`
      }
    }
  }
  return null
}
