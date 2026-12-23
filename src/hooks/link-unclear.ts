import { lstatSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { isInterpreter, SHELLS, TEXT_TOOLS } from './command-reach.ts'
import { nameOf, onDisk } from './disk-names.ts'
import { checkTime } from './judging-time.ts'
import { fromFolder, isKeptProgramFile, isMakingAnotherName, literalAssignments, PATTERN_CHARACTERS, withKnownVariables } from './renamed-programs.ts'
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

/** What the line is asked about links: found by looking at the folders that matter, once for each. */
export interface LinkScan {
  /** Whether a link of this kind may stand in one of the folders or in one directly inside them: under the name, or under any name when it is `null`. */
  readonly mayHold: (folders: readonly string[], name?: string | null) => boolean
  /** The folder a path leads to from another, by its text (as `cd` reads `..`) and by the disk (as a program is looked for). */
  readonly foldersOf: (place: string, path: string) => readonly string[]
  /** A word with the variables put in that the line sets to one text and nothing else fills; other words as they are. */
  readonly shown: (word: string) => string
  /** Whether the line decides where a bare name is looked for. */
  readonly isPathSet: boolean
  /** Whether the line has `find` run something in the folder of each file it finds. */
  readonly runsInFoundFolders: boolean
  /** The folders that the words of the line name, or only those of the words that say where something is looked for (`cd`, the search path, a list of a loop); `null` for more than are looked at. */
  readonly namedFolders: (places: readonly string[], isAll: boolean) => readonly string[] | null
}

const hasExpansion = (word: string): boolean => /[$`]/.test(word) || isSubstituted(word)

/** A pattern of any shell, and braces. */
const isPattern = (text: string): boolean => PATTERN_CHARACTERS.test(text) || /[({<^#]/.test(text)

interface FolderFacts {
  readonly isThere: boolean
  /** The links in it; `null` for a folder that cannot be read or holds more than is looked at. */
  readonly links: readonly string[] | null
  readonly inside: readonly string[]
}

const isFolderBehind = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

const isOwn = (path: string): boolean => {
  try {
    return statSync(path).uid === process.getuid?.()
  } catch {
    return true
  }
}

/** The links of a folder, and the folders directly in it, also those that a link leads to. */
function factsOf(folder: string): FolderFacts {
  let entries
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch (error) {
    const isMissing = ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes((error as NodeJS.ErrnoException).code ?? '')
    // One of this user's own that cannot be read may have been closed to hide what is in it; one of the system is not the agent's.
    return { isThere: !isMissing, links: isMissing || !isOwn(folder) ? [] : null, inside: [] }
  }
  const links = entries.filter((entry) => entry.isSymbolicLink()).map((entry) => join(folder, entry.name))
  const isTooMany = entries.length > MOST_ENTRIES_LOOKED_AT || links.length > MOST_LINKS_LOOKED_AT
  const folders = entries.filter((entry) => entry.isDirectory()).map((entry) => join(folder, entry.name))
  return { isThere: true, links: isTooMany ? null : links, inside: [...folders, ...links.slice(0, MOST_LINKS_LOOKED_AT).filter((link) => {
    checkTime()
    return isFolderBehind(link)
  })] }
}

/** Looks at the folders and the folders directly in them, for a line that needs them: a line that needs more than the limits is taken to hold such a link. The time is looked at before each look at the disk. */
export function linkScan(canonical: (path: string) => string, commands: readonly SimpleCommand[]): LinkScan {
  const seen = new Map<string, FolderFacts>()
  const named = new Map<string, readonly string[] | null>()
  const kept = new Map<string, boolean>()
  const look = (folder: string): FolderFacts => {
    const known = seen.get(folder)
    if (known !== undefined) return known
    checkTime()
    const facts = factsOf(folder)
    seen.set(folder, facts)
    return facts
  }
  const leadsToKept = (path: string): boolean => {
    const known = kept.get(path)
    if (known !== undefined) return known
    checkTime()
    const found = !isKeptProgramFile(path, null) && isLink(path) && isKeptProgramFile(canonical(path), null)
    kept.set(path, found)
    return found
  }
  const holds = (folder: string, name: string | null): boolean => (name !== null ? leadsToKept(join(folder, name)) : (look(folder).links?.some(leadsToKept) ?? true))
  const known = literalAssignments(commands)
  // A variable that a loop or a command fills (`for F in`, `read F`) stands there as a word of its own.
  const filled = new Set(commands.flatMap(({ words }) => words.filter((word) => known.has(word))))
  const once = new Map([...known].filter(([name]) => !filled.has(name)))
  const shown = (word: string): string => withKnownVariables(word, once) ?? word
  const foldersOf = (place: string, path: string): readonly string[] => [...new Set([resolve(place, path), ...(path.split('/').includes('..') ? [canonical(fromFolder(place, path))] : [])])]
  return {
    foldersOf,
    shown,
    isPathSet: setsSearchPath(commands),
    runsInFoundFolders: commands.some(({ words }) => words.includes('-execdir') || words.includes('-okdir')),
    namedFolders: (places, isAll) => {
      const key = JSON.stringify([isAll, places])
      const known = named.get(key)
      if (known !== undefined) return known
      const found = foldersNamedIn(isAll ? commands : commands.map(placesOf), { places, isWithParents: isAll, shown, foldersOf })
      named.set(key, found)
      return found
    },
    mayHold: (folders, name = null) => {
      const there = folders.filter((folder) => look(folder).isThere)
      if (there.length > MOST_FOLDERS_LOOKED_AT || there.some((folder) => holds(folder, name))) return true
      const inside = [...new Set(there.flatMap((folder) => look(folder).inside))]
      // One name in a folder is a single look at the disk; every link of a folder is a reading of it.
      return inside.length > (name === null ? MOST_FOLDERS_LOOKED_AT : MOST_ENTRIES_LOOKED_AT) || inside.some((folder) => holds(folder, name))
    },
  }
}

/** The words of a command that say where something is looked for. */
function placesOf(command: SimpleCommand): SimpleCommand {
  const { words } = command
  const isMoving = words.some((word) => ['cd', 'pushd', 'for', 'select', 'set'].includes(word))
  return { ...command, inputs: [], words: isMoving ? words : words.filter((word, index) => /^(?:PATH|path|CDPATH|OLDPWD)\+?=/.test(word) || /^(?:-[A-Za-z]*[CDP]|--chdir)$/.test(words[index - 1] ?? '') || /^(?:--chdir=|-[A-Za-z]*[CDP].)/.test(word)).map((word) => word.replace(/^(?:--chdir=|-[A-Za-z]*?[CDP])/, '')) }
}

/** The most folders that the words of a line are read for. */
const MOST_FOLDERS_NAMED = 4096

/** The folder a word names, as far as its text shows it: up to the part that a pattern or an expansion decides; the working folder and the home folder are known by their variables. */
function folderShown(word: string): string | null {
  const spelled = word.replace(/^(?:~\+|\$PWD|\$\{PWD\}|`pwd`|\$\(pwd\))(?=\/|$)/, '.').replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir())
  const unclear = spelled.search(/[$`*?[({<^#]/)
  const shown = unclear === -1 ? spelled : spelled.slice(0, spelled.lastIndexOf('/', unclear) + 1)
  return shown === '' || shown.startsWith('-') || shown.startsWith('~') || shown.length > 1024 ? null : shown
}

interface Naming {
  readonly places: readonly string[]
  readonly isWithParents: boolean
  readonly shown: (word: string) => string
  readonly foldersOf: (place: string, path: string) => readonly string[]
}

/** The folders that the words of the line name (what a variable is set to, the search path, the folder of a pattern or of an option), and those the files they name stand in, from each folder it may be in. */
function foldersNamedIn(commands: readonly SimpleCommand[], { places, isWithParents, shown: withVariables, foldersOf }: Naming): readonly string[] | null {
  const shown = new Set(commands.flatMap(({ words, inputs }) => [...words, ...(inputs ?? [])]).flatMap((word) => [word, withVariables(word)]).flatMap((word) => [word, ...word.split(/[:=]/)]).map(folderShown).filter((folder): folder is string => folder !== null))
  const found = new Set<string>()
  for (const place of places.length === 0 ? ['/'] : places) {
    for (const folder of shown) {
      if (places.length === 0 && !folder.startsWith('/')) continue
      for (const itself of foldersOf(place, folder)) {
        found.add(itself)
        if (isWithParents) found.add(dirname(itself))
      }
      if (found.size > MOST_FOLDERS_NAMED) return null
    }
  }
  return [...found]
}

/** Whether the line decides where a bare name is looked for: it sets the search path (`path` in zsh), as an assignment or as the name of a variable that a command fills, or a table of names. */
export const setsSearchPath = (commands: readonly SimpleCommand[]): boolean =>
  commands.some(({ words }) => (words[0] === 'hash' && words.length > 1) || (words.some((word) => nameOf(word) === 'env') && words.some((word) => /^-[A-Za-z]*P/.test(word))) || words.some((word) => /^(?:PATH|path)(?:$|\[|\+?=)/.test(word)))

/** Whether the folder a command runs in is decided by an option of what runs it (`env -C dir`, `sudo -D dir`). */
const isFolderOfOptions = (front: readonly string[]): boolean => front.some((word) => /^--chdir(?:=|$)|^-[A-Za-z]*[CD]/.test(word))

const isLink = (path: string): boolean => {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

/** An option that may have the next word for its value, which is then not the file (`bash -o errexit x`, `node --require m x`); whether it has depends on the program. */
const MAY_TAKE_NEXT_WORD = /^[-+][A-Za-z]*[oO]$|^--(?:rcfile|init-file|emulate|import|require|loader)$|^-[A-Za-z]*[WXrIEC]$/

/** Whether an option gives the program the code itself, or says that the code is the input: no file is run then. A letter means another thing to each program (`-e` ends a shell at an error). */
function givesCode(name: string, word: string): boolean {
  if (SHELLS.has(name)) return /^-[A-Za-z]*[cs][A-Za-z]*$/.test(word)
  if (word === '-') return true
  if (/^python/.test(name)) return /^-[A-Za-z]*[cm]$/.test(word)
  if (/^node/.test(name)) return /^-(?:e|p|pe)$|^--(?:eval|print)(?:=|$)/.test(word)
  if (/^perl/.test(name)) return /^-[A-Za-z]*[eE]$/.test(word)
  return /^-[A-Za-z]*e$/.test(word)
}

/** The words that may be the file a shell or an interpreter is given to run: the first that is no option, and the one behind it when the first may be the value of an option. */
function filesGiven(words: readonly string[]): readonly string[] {
  const name = nameOf(words[0] ?? '')
  const found: string[] = []
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at] as string
    if (givesCode(name, word)) return found
    // A lone `-` ends the options of a shell, as `--` does.
    if (word === '--' || word === '-') return [...found, ...words.slice(at + 1, at + 2)]
    if (/^[-+]/.test(word)) continue
    found.push(word)
    if (!MAY_TAKE_NEXT_WORD.test(words[at - 1] ?? '')) return found
  }
  return found
}

const runsAFile = (name: string): boolean => isInterpreter(name) || SHELLS.has(name) || ['source', '.', 'eval'].includes(name)

/** The words of a command that may name the program it runs or copies: the program itself, what an interpreter or a shell is given to run, and the sources of a copy. */
function namingWords(words: readonly string[]): readonly { readonly word: string; readonly isProgram: boolean }[] {
  const program = words[0] ?? ''
  const found = [{ word: program, isProgram: true }]
  const name = nameOf(program)
  const operands = words.slice(1).filter((word) => !word.startsWith('-'))
  if (runsAFile(name)) found.push(...filesGiven(words).map((word) => ({ word, isProgram: false })))
  if (isMakingAnotherName(name)) found.push(...(operands.length > 1 ? operands.slice(0, -1) : operands).map((word) => ({ word, isProgram: false })))
  return found
}

/** Whether a word names a program in a way that cannot be followed to the file: with an expansion, a pattern in the folder part, a relative folder that is not known, or a bare name with the search path set. */
function isUnfollowable(word: string, isProgram: boolean, isFolderUnknown: boolean, isPathSet: boolean): boolean {
  if (hasExpansion(word)) return true
  const at = word.lastIndexOf('/')
  if (at !== -1 && isPattern(word.slice(0, at + 1))) return true
  // `~+`, `~-` and the home of another user.
  if (/^~[^/]/.test(word)) return true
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
  const isFolderUnknown = places.includes(null) || scan.runsInFoundFolders || isFolderOfOptions(command.words.slice(0, command.words.length - words.length))
  const unclear = namingWords(words).filter(({ word, isProgram }) => isUnfollowable(word, isProgram, isFolderUnknown, scan.isPathSet))
  if (unclear.length === 0) return null
  const known = places.filter((folder): folder is string => folder !== null)
  const mayBeOne = (word: string): boolean => {
    // The name is known only where the word itself spells it: a variable may hold something else than the line shows, and one without quotes may be several words.
    const last = basename(word)
    const isSpelled = !hasExpansion(last) && !isPattern(last) && !(command.expanding ?? []).some((index) => command.words[index] === word)
    const named = scan.namedFolders(known, isSpelled)
    // What the line sets the variables to is one more place to look in (the folder, or the one the file stands in), not instead of the others.
    const shown = scan.shown(word)
    const isWhole = !hasExpansion(shown) && !isPattern(shown)
    const own = [word, shown].map(folderShown).filter((folder): folder is string => folder !== null)
    const itself = (known.length === 0 ? ['/'] : known).flatMap((place) => own.flatMap((path) => scan.foldersOf(place, path).flatMap((folder) => (isWhole ? [folder, dirname(folder)] : [folder]))))
    return named === null || scan.mayHold([...new Set([...known, ...named, ...itself])], isSpelled ? last : null)
  }
  if (!unclear.some(({ word }) => mayBeOne(word))) return null
  return `it names a program in a way that cannot be followed to the file (a variable, a pattern, an option or the search path decides where it is), and a link to a program the guard keeps from agents may stand there: ${WAY_OUT}`
}

const isMaker = (words: readonly string[]): boolean => isMakingAnotherName(nameOf(words[0] ?? '')) || ['tee', 'dd', 'ditto', 'link'].includes(nameOf(words[0] ?? ''))

/** The names of what a maker leaves behind, as far as the text shows them: the last part of the place, and the name of the source where the place is a folder. */
function madeBy(words: readonly string[]): readonly string[] {
  const isDash = (word: string): boolean => word.startsWith('-')
  const maker = nameOf(words[0] ?? '')
  const operands = maker === 'dd' ? words.flatMap((word) => (word.startsWith('of=') ? [word.slice(3)] : [])) : words.slice(1).filter((word) => !isDash(word))
  const place = operands.at(-1) ?? ''
  const isIntoFolder = ['.', '..', ''].includes(basename(place)) || operands.length === 1 || words.some((word) => word === '-t' || word.startsWith('--target-directory'))
  // An option behind the operands may have its value last (`install "$x" t -m 755`): each operand may then be the place.
  const isPlaceUnclear = words.slice(words.findIndex((word, index) => index > 0 && !isDash(word))).some(isDash)
  const made = (maker === 'tee' || isIntoFolder || isPlaceUnclear ? operands : [place]).map((word) => basename(word)).filter((name) => !['.', '..', ''].includes(name))
  return made.filter((name) => !hasExpansion(name) && !isPattern(name)).map(onDisk)
}

/** The folders that only the system writes to: a program there is not one that the line made. */
const OF_THE_SYSTEM = /^\/(?:bin|sbin|usr\/(?:bin|sbin|libexec)|nix\/store|run\/current-system)\/(?!.*\.\.)/

/** Programs that run the command that their words are, and are not taken off in front of it as `env` is. */
const RUNS_ITS_WORDS = new Set(['script', 'caffeinate', 'arch', 'watch', 'expect', 'entr', 'parallel', 'sandbox-exec', 'lldb', 'gdb'])

/** Code that runs a command, in the languages of the interpreters and of awk. */
const CODE_RUNS = /\b(?:system|exec\w*|popen\w*|spawn\w*|subprocess|qx)\b|[`|]/i

/** The code of sed that runs a command: `e` as a command, or as a flag of `s`. */
const SED_RUNS = /(?:^|[\s;{}\d$/,!|#])e(?:\s|$)/m

/** The names the line made as they stand in a text: as a whole name, not as a part of another one. */
const madeIn = (names: ReadonlySet<string>) => {
  const spelled = [...names].map((name) => name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
  const anyOf = spelled.length === 0 ? null : new RegExp(`(?<![\\w.-])(?:${spelled.join('|')})(?![\\w-]|\\.\\w)`)
  return (text: string): boolean => anyOf?.test(onDisk(text)) === true
}

/**
 * Whether a command may run what the line made: any program by its path, but for one of the system; a bare name, and a file given to a shell or an interpreter, when it has a name
 * that the line made, or one that is not shown. A program that runs its words or the code in them runs what they name; a program of the system by its path may do so too, but for a tool that shows text.
 */
function runsMade(words: readonly string[], names: ReadonlySet<string>, isMadeIn: (text: string) => boolean, shown: (word: string) => string): boolean {
  const program = words[0] ?? ''
  if (program.includes('/') && !OF_THE_SYSTEM.test(program)) return true
  const name = nameOf(program)
  const isNamed = (word: string): boolean => word.includes('{}') || word.split('/').some((part) => names.has(onDisk(part)))
  const isNotShown = (word: string): boolean => {
    const last = basename(shown(word))
    return isNamed(shown(word)) || hasExpansion(last) || isPattern(last)
  }
  const given = runsAFile(name) ? filesGiven(words) : []
  if ([program, ...given].some(isNamed) || given.some(isNotShown)) return true
  const others = words.slice(1)
  if (RUNS_ITS_WORDS.has(name) || (program.includes('/') && !TEXT_TOOLS.has(name) && !isMaker(words))) return others.some(isMadeIn)
  if (isInterpreter(name) || /^[gmn]?awk$/.test(name)) return others.some((word) => CODE_RUNS.test(word) && isMadeIn(word))
  return /^g?sed$/.test(name) && others.some((word) => SED_RUNS.test(word) && isMadeIn(word))
}

/** An assignment (`f+=a/b`, `a[0]=x`) runs nothing by itself, whatever the value looks like, and the program stands behind it. */
const withoutAssignments = (words: readonly string[]): readonly string[] => {
  const at = words.findIndex((word) => !/^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/.test(word))
  return at === -1 ? [] : words.slice(at)
}

/** Whether the line makes a link, a copy or a file whose source or place an expansion decides, and also runs what it may have made. */
export function makesAndRunsUnclear(commands: readonly SimpleCommand[], effectiveWords: (words: readonly string[]) => readonly string[]): boolean {
  const all = commands.map((command) => ({ words: withoutAssignments(effectiveWords(command.words)), isAlone: command.words.length === 1, isFilledByInput: command.words.some((word) => nameOf(word) === 'xargs') }))
  const names = new Set<string>()
  let isMade = false
  for (const { words, isFilledByInput } of all) {
    if (!isMaker(words)) continue
    // A copy of what was made is made too.
    const isUnclear = isFilledByInput || words.slice(1).some((word) => hasExpansion(word) || word.includes('{}') || names.has(onDisk(basename(word))))
    if (!isUnclear) continue
    isMade = true
    for (const name of madeBy(words)) names.add(name)
  }
  const known = literalAssignments(commands)
  const shown = (word: string): string => withKnownVariables(word, known) ?? word
  const isMadeIn = madeIn(names)
  // The reader gives the folder of a `cd` as a command of its own too, which names the folder and runs nothing.
  const folders = new Set(all.filter(({ words }) => ['cd', 'pushd'].includes(nameOf(words[0] ?? ''))).map(({ words }) => words.at(-1)))
  // `xargs ./t` is one word too once `xargs` is taken off, and runs it.
  return isMade && all.some(({ words, isAlone }) => (checkTime(), words.length > 0 && !(isAlone && folders.has(words[0])) && runsMade(words, names, isMadeIn, shown)))
}

export const REASON_MAKES_AND_RUNS = `it makes a link or a copy whose source or place a variable or a substitution decides, in a line that also runs a file which may be the one it made: ${WAY_OUT}`
