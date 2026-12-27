/**
 * A value that a substitution prints by a program that lists the files of folders (`find`, `ls`, `grep -l`, `git ls-files` and the like) stands for a file of those folders, which the
 * line shows. It is read the way a list of such a program is read. A value that anything else gives the same variable is not.
 */

import { effective } from './command-reach.ts'
import { namesOfPipe } from './list-sources.ts'
import { isInside, isPipedTo, pipeBefore } from './pipes.ts'
import type { SimpleCommand } from './shell-words.ts'
import { toolOf } from './tool-names.ts'
import { redirectedFrom } from './value-places.ts'

const MARK = '$()'

/** The commands of each substitution in the words of the command at a place, as they stand in front of it. */
function substitutionsOf(commands: readonly SimpleCommand[], at: number): readonly (readonly SimpleCommand[])[] {
  const command = commands[at] as SimpleCommand
  const groups = new Map<string, SimpleCommand[]>()
  for (let before = at - 1; before >= 0 && isInside(commands[before] as SimpleCommand, command); before -= 1) {
    const one = commands[before] as SimpleCommand
    const group = one.scope?.[command.scope?.length ?? 0] ?? ''
    groups.set(group, [one, ...(groups.get(group) ?? [])])
  }
  return [...groups.values()]
}

/** The folders whose files the substitutions of the command at a place print; null where one of them is anything but a pipe that lists files. */
export function foldersListedAt(commands: readonly SimpleCommand[], at: number, folder: string | null): readonly string[] | null {
  const groups = substitutionsOf(commands, at)
  const found = groups.map((group) => {
    if (!group.slice(0, -1).every((one) => one.isPiped === true)) return null
    const names = namesOfPipe({ commands, folder, form: 'words', isNul: false }, [...group].reverse())
    return names !== null && names.literal.length === 0 && names.finds.length > 0 ? names.finds.flatMap(({ roots }) => roots) : null
  })
  return groups.length === 0 || found.includes(null) ? null : found.flatMap((roots) => roots ?? [])
}

const READS = new Set(['read', 'mapfile', 'readarray'])
/** The programs that print their own words. */
const PRINTS_WORDS = new Set(['echo', 'printf'])
/** The commands that stand behind the lines a `read` takes: the end of a loop or of a group. */
const ENDS = new Set(['done', '}'])

/**
 * What the `read` at a place takes its lines from: the folders whose files a pipe or a substitution lists, none where the line writes every text of it out, and null where the line does not
 * show them.
 */
function foldersRead(commands: readonly SimpleCommand[], source: string, at: number, folder: string | null): readonly string[] | null {
  // A number of an open file (`-u`) is opened elsewhere.
  if ((commands[at] as SimpleCommand).words.some((word) => /^-[A-Za-z]*u/.test(word))) return null
  const found: (readonly string[] | null)[] = []
  if (isPipedTo(commands, at)) {
    const { pipe } = pipeBefore(commands, at)
    const names = namesOfPipe({ commands, folder, form: 'lines', isNul: false }, pipe)
    const isWritten = PRINTS_WORDS.has(toolOf(effective(pipe.at(-1)?.words ?? [])[0] ?? ''))
    found.push(names === null || (names.literal.length > 0 && !isWritten) ? null : names.finds.flatMap(({ roots }) => roots))
  }
  for (const [index, command] of commands.entries()) {
    if (index !== at && !ENDS.has(command.words[0] ?? '')) continue
    if (redirectedFrom(command, source).length > 0) return null
    // What a text that the line writes out holds is judged by the texts of the variable.
    found.push(...(command.inputs ?? []).map((input) => (input === '()' ? foldersListedAt(commands, index, folder) : [])), ...(command.heredocs ?? []).map(() => []))
  }
  return found.length === 0 || found.includes(null) ? null : found.flatMap((roots) => roots ?? [])
}

/** What each builtin that fills a variable takes it from, as `foldersRead` says; `printf -v` is not followed. */
export function filledFrom(commands: readonly SimpleCommand[], source: string, name: string, folder: string | null): readonly (readonly string[] | null)[] {
  return commands.flatMap(({ words }, at): readonly (readonly string[] | null)[] => {
    if (!words.includes(name)) return []
    if (words.includes('printf') && words.includes('-v')) return [null]
    return words.some((word) => READS.has(word)) ? [foldersRead(commands, source, at, folder)] : []
  })
}

/** The words that set a variable in a command: the value of an assignment, or the words of a loop over it. */
function setBy(name: string, words: readonly string[]): readonly string[] {
  const loop = words.findIndex((word) => word === 'for' || word === 'select')
  if (loop !== -1 && words[loop + 1] === name && words[loop + 2] === 'in') return words.slice(loop + 3)
  return words.filter((word) => word.startsWith(`${name}=`) || word.startsWith(`${name}+=`)).map((word) => word.slice(word.indexOf('=') + 1))
}

/** The folders whose files a variable stands for, where every setting of it in the line is such a substitution, a `read` of such a list, or a text written out; null otherwise. */
export function foldersListedIn(commands: readonly SimpleCommand[], name: string, folder: string | null, fills: readonly (readonly string[] | null)[]): readonly string[] | null {
  if (fills.includes(null)) return null
  const found: string[] = fills.flatMap((roots) => roots ?? [])
  for (const [at, command] of commands.entries()) {
    const values = setBy(name, command.words)
    if (values.every((value) => !value.includes('$'))) continue
    const listed = values.every((value) => value === MARK || !value.includes('$')) ? foldersListedAt(commands, at, folder) : null
    if (listed === null) return null
    found.push(...listed)
  }
  return found.length === 0 ? null : found
}
