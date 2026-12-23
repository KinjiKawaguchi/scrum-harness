import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { isInterpreter, SHELLS } from './command-reach.ts'
import { nameOf } from './disk-names.ts'
import { checkTime } from './judging-time.ts'
import { isKeptProgramFile, isMakingAnotherName, PATTERN_CHARACTERS } from './renamed-programs.ts'
import { isSubstituted, type SimpleCommand } from './shell-words.ts'

/**
 * A program the line names in a way the guard cannot follow to the file it is (a folder or a name that a variable, a pattern, an option or the search path decides), and a link to a
 * program the guard keeps from agents that stands where it may lead: the line is then refused, since what it runs may be that program under another name.
 */

/** The most folders looked at for such a link, the most entries of one folder, and the most links among them (each is followed to the file it leads to). A line that needs more is refused. */
export const MOST_FOLDERS_LOOKED_AT = 64
export const MOST_ENTRIES_LOOKED_AT = 32768
export const MOST_LINKS_LOOKED_AT = 1024

/** The way out that every refusal of this kind names. */
const WAY_OUT = 'write the path out (./bin/tool or /abs/path/tool), or name the program itself'

/** What the guard knows of a folder: whether it holds a link that leads to a program the guard keeps from agents (under a name that is not the program's own), or more than it looks at. */
type Holding = 'link' | 'none' | 'too-many'

/** What the line is asked about links: found by looking at the folders that matter, once for each. */
export interface LinkScan {
  /** Whether a link of this kind may stand in one of the folders, or in a folder directly inside one of them. */
  readonly mayHold: (folders: readonly string[]) => boolean
  /** Whether the line sets the search path. */
  readonly isPathSet: boolean
  /** The folders the line puts in the search path, as paths from the working folder. */
  readonly pathFolders: (cwd: string | null) => readonly string[]
}

const hasExpansion = (word: string): boolean => /[$`]/.test(word) || isSubstituted(word)

interface FolderFacts {
  readonly holding: Holding
  readonly inside: readonly string[]
}

/** Whether a folder holds a link to a guarded program under a name of its own, and the folders directly in it; read with no more than the limit of entries. */
function factsOf(folder: string, canonical: (path: string) => string): FolderFacts {
  checkTime()
  let entries
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch {
    return { holding: 'none', inside: [] }
  }
  const links = entries.filter((entry) => entry.isSymbolicLink())
  if (entries.length > MOST_ENTRIES_LOOKED_AT || links.length > MOST_LINKS_LOOKED_AT) return { holding: 'too-many', inside: [] }
  const isLinkToKept = (name: string): boolean => {
    checkTime()
    return !isKeptProgramFile(name, null) && isKeptProgramFile(canonical(join(folder, name)), null)
  }
  const holding = links.some((entry) => isLinkToKept(entry.name)) ? 'link' : 'none'
  return { holding, inside: entries.filter((entry) => entry.isDirectory()).map((entry) => join(folder, entry.name)) }
}

/** Looks at the folders and the folders directly in them, for a line that needs them: a line that needs more than the limits is taken to hold such a link. */
export function linkScan(canonical: (path: string) => string, commands: readonly SimpleCommand[]): LinkScan {
  const seen = new Map<string, FolderFacts>()
  const pathFoldersAt = new Map<string | null, readonly string[]>()
  const look = (folder: string): FolderFacts => {
    const known = seen.get(folder)
    if (known !== undefined) return known
    const facts = factsOf(folder, canonical)
    seen.set(folder, facts)
    return facts
  }
  return {
    isPathSet: setsSearchPath(commands),
    pathFolders: (cwd) => {
      const known = pathFoldersAt.get(cwd)
      if (known !== undefined) return known
      const found = pathFoldersOf(commands, cwd)
      pathFoldersAt.set(cwd, found)
      return found
    },
    mayHold: (folders) => {
      if (folders.length > MOST_FOLDERS_LOOKED_AT) return true
      const roots = folders.map(look)
      if (roots.some(({ holding }) => holding !== 'none')) return true
      const inside = [...new Set(roots.flatMap((facts) => facts.inside))]
      return inside.length > MOST_FOLDERS_LOOKED_AT || inside.some((folder) => look(folder).holding !== 'none')
    },
  }
}

/** The folders that a literal `PATH=` assignment of the line puts first, as paths: `.` and an empty part are the working folder, a part with an expansion is not known. */
export function pathFoldersOf(commands: readonly SimpleCommand[], cwd: string | null): readonly string[] {
  const found: string[] = []
  for (const { words } of commands) {
    for (const word of words) {
      const value = /^PATH\+?=(.*)$/s.exec(word)?.[1]
      if (value === undefined) continue
      for (const part of value.split(':')) {
        if (hasExpansion(part) || cwd === null && !part.startsWith('/')) continue
        found.push(resolve(cwd ?? '/', part === '~' || part.startsWith('~/') ? `${homedir()}${part.slice(1)}` : part))
      }
    }
  }
  return found
}

/** Whether the line sets the search path to something that is not known (an expansion in it), or at all. */
export const setsSearchPath = (commands: readonly SimpleCommand[]): boolean => commands.some(({ words }) => words.some((word) => /^PATH\+?=/.test(word)))

/** Whether the folder a command runs in is decided by an option of what runs it (`env -C dir`, `sudo -D dir`). */
const isFolderOfOptions = (front: readonly string[]): boolean => front.some((word) => word === '-C' || word === '--chdir' || word === '-D' || /^--chdir=|^-[CD]./.test(word))

/** An option that is given the code to run (`-c`, `-e`, `-E`, `-m`, a cluster that ends in one of them, `--eval`, `--command`): the word after it is code or a module, not a file. */
const isCodeOption = (word: string): boolean => /^-[A-Za-z]*[ceEm]$/.test(word) || word === '--eval' || word === '--command'

/** The file an interpreter or a shell is given to run: the first word that is not an option, unless the code comes with an option or the program is read from the input (a lone `-`). */
function fileOfInterpreter(operands: readonly string[]): readonly string[] {
  for (const [at, word] of operands.entries()) {
    if (isCodeOption(word) || word === '-') return []
    if (!word.startsWith('-')) return operands.slice(at, at + 1)
  }
  return []
}

/** The words of a command that may name the program it runs or copies: the program itself, what an interpreter or a shell is given to run, and the sources of a copy. */
function namingWords(words: readonly string[]): readonly { readonly word: string; readonly isProgram: boolean }[] {
  const program = words[0] ?? ''
  const found = [{ word: program, isProgram: true }]
  const name = nameOf(program)
  const operands = words.slice(1).filter((word) => !word.startsWith('-'))
  if (isInterpreter(name) || SHELLS.has(name)) found.push(...fileOfInterpreter(words.slice(1)).map((word) => ({ word, isProgram: false })))
  else if (['source', '.', 'eval'].includes(name)) found.push(...operands.slice(0, 1).map((word) => ({ word, isProgram: false })))
  if (isMakingAnotherName(name)) found.push(...(operands.length > 1 ? operands.slice(0, -1) : operands).map((word) => ({ word, isProgram: false })))
  return found
}

/** Whether a word names a program in a way that cannot be followed to the file: with an expansion, a pattern in the folder part, a relative folder that is not known, or a bare name with the search path set. */
function isUnfollowable(word: string, isProgram: boolean, isFolderUnknown: boolean, isPathSet: boolean): boolean {
  if (hasExpansion(word)) return true
  const at = word.lastIndexOf('/')
  if (at !== -1 && PATTERN_CHARACTERS.test(word.slice(0, at + 1))) return true
  if (at !== -1 && !word.startsWith('/') && !word.startsWith('~') && isFolderUnknown) return true
  return at === -1 && isProgram && isPathSet
}

export interface UnclearInput {
  readonly command: SimpleCommand
  /** The words of the command with what runs it taken off. */
  readonly words: readonly string[]
  /** The folders the command may start in; `null` for one that is lost. */
  readonly places: readonly (string | null)[]
  readonly scan: LinkScan
}

/** Why a command is refused for naming a program the guard cannot follow where a link to a guarded program may stand, or `null`. */
export function unclearLinkReason({ command, words, places, scan }: UnclearInput): string | null {
  const isFolderUnknown = places.includes(null) || isFolderOfOptions(command.words.slice(0, command.words.length - words.length))
  const unclear = namingWords(words).filter(({ word, isProgram }) => isUnfollowable(word, isProgram, isFolderUnknown, scan.isPathSet))
  if (unclear.length === 0) return null
  const known = places.filter((folder): folder is string => folder !== null)
  if (!scan.mayHold([...new Set([...known, ...scan.pathFolders(known[0] ?? null)])])) return null
  return `it names a program in a way that cannot be followed to the file (a variable, a pattern, an option or the search path decides where it is), and a link to a program the guard keeps from agents may stand there: ${WAY_OUT}`
}

/** Whether a command makes a link, a copy or a file whose source or place is decided by an expansion. */
const makesUnclear = (words: readonly string[]): boolean => (isMakingAnotherName(nameOf(words[0] ?? '')) || ['tee', 'dd'].includes(nameOf(words[0] ?? ''))) && words.slice(1).some(hasExpansion)

/** Whether the line makes a link, a copy or a file whose source or place an expansion decides, and also runs a file by its path: what it makes may be that file. */
export function makesAndRunsUnclear(commands: readonly SimpleCommand[], effectiveWords: (words: readonly string[]) => readonly string[]): boolean {
  const all = commands.map((command) => effectiveWords(command.words))
  if (!all.some(makesUnclear)) return false
  // The folder that `cd` is given is read as a command too: it is not run.
  const folders = new Set(all.filter((words) => ['cd', 'pushd'].includes(nameOf(words[0] ?? ''))).flatMap((words) => words.slice(1)))
  const isRun = (words: readonly string[]): boolean => !makesUnclear(words) && (words[0] ?? '').includes('/') && !folders.has(words[0] ?? '') && !/^[A-Za-z_]\w*\+?=/.test(words[0] ?? '')
  return all.some(isRun)
}

export const REASON_MAKES_AND_RUNS = `it makes a link or a copy whose source or place a variable or a substitution decides, in a line that also runs a file by its path, which may be the file it made: ${WAY_OUT}`
