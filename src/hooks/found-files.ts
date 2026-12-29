import { basename } from 'node:path'
import { checkTime } from './judging-time.ts'
import { namedByOption } from './option-targets.ts'
import type { SimpleCommand } from './shell-words.ts'
import { toolOf } from './tool-names.ts'

/**
 * Files that a line writes and that a program of the line finds by itself, so that no word names them: `make` and its `Makefile`, git and its hooks, a shell that is given a pattern.
 * Which file a program looks for is in no list that is whole, so each counts but for those that only people read.
 */

/** What `text-only.ts` knows of the commands of a line: which run a text, the words of each without what stands in front, and which stand in a group or a loop. */
export type LineRead = { readonly commands: readonly SimpleCommand[]; readonly source: string; readonly runs: readonly boolean[]; readonly bare: readonly (readonly string[])[]; readonly isInPart: readonly boolean[]; readonly isKnownTool: (name: string) => boolean }

/** Files that are read by people: no program finds one by itself and runs it. */
const FOR_PEOPLE = /\.(?:md|markdown|txt|log|csv|tsv)$/i
/** Those among them that a program does find: what `cmake` and `pytest` take, and what an agent reads and acts on. */
const FOUND_ALL_THE_SAME = /(?:^|\/)(?:CMakeLists\.txt|test[^/]*\.txt|(?:CLAUDE|AGENTS?|GEMINI|SKILL|MEMORY|COPILOT-INSTRUCTIONS)[^/]*\.md)$|(?:^|\/)\.[A-Za-z][^/]*\/.*\.md$/i
const isForPeople = (file: string): boolean => FOR_PEOPLE.test(basename(file)) && !FOUND_ALL_THE_SAME.test(file)
/** The files from which git takes programs to run. */
const OF_GIT = /(?:^|\/)(?:\.git|hooks|\.husky|\.githooks)\/|(?:^|\/)(?:\.gitconfig|config|commit-msg|(?:pre|post|prepare|applypatch|sendemail|fsmonitor)-[a-z-]+)$/
/** What stands for a place to write to and is no file: a device, the number of an open file, a program (`>(…)`). */
const NO_FILE = /^(?:\/dev\/.*|&?\d*-?|\(\))$/
export const isFile = (place: string): boolean => !NO_FILE.test(place)
/** The tools that write what they read to the files they are given. */
const WRITES_ITS_INPUT = new Set(['tee', 'dd', 'sponge'])
/** The tools that give a file another name, or write what they read to one. */
export const MAKES_ANOTHER_FILE = new Set(['cp', 'mv', 'ln', 'install', 'rsync', 'ditto', ...WRITES_ITS_INPUT])

/** Whether a command may give a program a file that the line does not name whole. */
const hasPattern = ({ words, expanding }: SimpleCommand): boolean => (expanding ?? []).length > 0 || words.includes('{}') || words.some((word) => toolOf(word) === 'xargs')

/** The first and the last place in a line at which something is so. */
type Places = { readonly first: number; readonly last: number }
const placesOf = (are: readonly boolean[]): Places => ({ first: are.indexOf(true), last: are.lastIndexOf(true) })
/** For each command, the place of the first one in its pipe: the parts of a pipe run at the same time. */
export function pipeStarts(commands: readonly SimpleCommand[]): readonly number[] {
  let start = 0
  return commands.map((_command, at) => (start = commands[at - 1]?.isPiped === true ? start : at))
}
/** Whether it is so in another command than the one at `at`, from the place `start` on. */
const isElsewhere = ({ first, last }: Places, at: number, start: number): boolean => last > at || (last >= start && last !== -1 && (last !== at || (first < at && start < at)))

/** The commands that write a file on under another name (`mv a.txt Makefile`, `cat a.txt > Makefile`), by the names they give. */
function writtenOn({ commands, bare }: LineRead): ReadonlyMap<string, Places> {
  const found = new Map<string, Places>()
  for (const [at, { words, inputs, redirects, isPiped }] of commands.entries()) {
    checkTime()
    if (redirects.length === 0 && isPiped !== true && !MAKES_ANOTHER_FILE.has(toolOf(bare[at]?.[0] ?? ''))) continue
    for (const word of [...words, ...(inputs ?? [])]) { const name = basename(word.replace(/^if=/, '')); found.set(name, { first: found.get(name)?.first ?? at, last: at }) }
  }
  return found
}

/** The files that a command writes itself. */
export function filesOf(command: SimpleCommand, words: readonly string[]): readonly string[] {
  checkTime()
  const given = WRITES_ITS_INPUT.has(toolOf(words[0] ?? '')) ? words.slice(1).filter((word) => !word.startsWith('-')).map((word) => word.replace(/^of=/, '')) : []
  return [...command.redirects, ...given, ...namedByOption(words).map(({ place }) => place)].filter(isFile)
}

/** For each command of a line, whether a program of the line may run the file that its output goes to, without a word that names the file. */
export function textsFoundAndRun(line: LineRead, isOutOfOrder: boolean): readonly boolean[] {
  const { commands, bare, runs, isInPart } = line
  const files = commands.map((command, at) => filesOf(command, bare[at] ?? []))
  if (files.every((some) => some.length === 0)) return commands.map(() => false)
  const others = writtenOn(line)
  const starts = isOutOfOrder ? [] : pipeStarts(commands)
  const isForAProgram = files.map((some, at) => some.some((file) => !isForPeople(file) || isElsewhere(others.get(basename(file)) ?? { first: -1, last: -1 }, at, 0)))
  const isOfGit = files.map((some) => some.some((file) => OF_GIT.test(file)))
  const kinds = [
    { writes: files.map((some) => some.length > 0), by: placesOf(commands.map((command, at) => runs[at] === true && hasPattern(command))) },
    { writes: isForAProgram, by: placesOf(runs) },
    { writes: isOfGit, by: placesOf(bare.map((words) => toolOf(words[0] ?? '') === 'git')) },
  ].map((kind) => ({ ...kind, last: kind.writes.lastIndexOf(true) }))
  // What a pipe or a group prints goes on to what stands behind it.
  return commands.map(({ isPiped }, at) => kinds.some(({ writes, by, last }) => (writes[at] === true || ((isPiped === true || isInPart[at] === true) && last > at)) && isElsewhere(by, at, starts[at] ?? 0)))
}
