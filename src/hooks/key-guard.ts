import { basename, dirname, join, sep } from 'node:path'
import type { KeyScope } from '../tickets/key-scope.ts'
import { fileOfAddress, readingsOf, wordsExpanded } from './folder-paths.ts'
import { bracketReadings, patternReaches } from './pattern-reach.ts'
import { SETS_A_VALUE } from './values-read-back.ts'
import { bracesExpanded, MOST_WORDS } from './spelled-names.ts'
import { formFiles } from './curl-fields.ts'
import type { ShownText } from './curl-variables.ts'
import { SHELLS } from './command-reach.ts'
import { printedBy } from './shown-values.ts'
import { isInsideOnDisk, isSameOnDisk, nameOf, onDisk } from './disk-names.ts'
import { throughLinks } from './link-patterns.ts'
import { AROUND_A_VALUE, pathsInCode, runsCode } from './code-paths.ts'
import { pathsIn, wordsInFront } from './front-files.ts'
import { homeWritten } from './folder-shorthands.ts'
import { mayLeadTo } from './name-chain.ts'
import { namedByOption } from './option-targets.ts'
import { namedForOutput } from './output-options.ts'
import { foldersSearched, noFolderPlaces, searchProgram } from './search-operands.ts'
import { isSubstituted, type SimpleCommand } from './shell-words.ts'
import { foldersUnpacked } from './unpacks.ts'
import { isSetting, isSetToPath, runsItsEnvironment, runsNoText } from './text-only.ts'
import { toolOf } from './tool-names.ts'
import { canonical, targetsOf } from './real-paths.ts'
import { filesOf, foldersPrintedFrom } from './tool-paths.ts'
import { isHomeOrAbove, isWidePattern, type WrittenPart } from './written-part.ts'

/** What the guard needs of the file system and of the `agency` command line, which self-guard.ts has. */
export type KeyTools = {
  /** A word as a path, with `~` and the variables the harness knows taken out; null for a word that has another variable in it */
  readonly expand: (word: string) => string | null
  /** What a word with another variable in it names in the part that is written out, `~` and the known variables taken out */
  readonly written: (word: string) => WrittenPart
  /** The path with its symlinks resolved */
  readonly canonical: (path: string) => string
  /** The first non-option word after `agency` */
  readonly subcommand: (rest: readonly string[]) => string
  /** What the line shows of its variables and of the texts on its inputs, which `curl` may take for values of its own */
  readonly shown: ShownText
}

export const KEY_REASON = 'it reaches a key the harness keeps from the session (a Worker\'s, or the one the merge train comments with), which the session\'s tools do not touch'

/** The commands that read a whole folder: a word that names a folder above the key folder is read through them. */
const RECURSIVE = new Set(['grep', 'rg', 'find', 'cp', 'tar', 'rsync', 'scp', 'ditto', 'zip', 'ag', 'fd', 'mv', 'ln'])
/** The commands that copy or move whole folders: a folder that holds a key folder is read by them. */
const COPIES = new Set(['cp', 'tar', 'rsync', 'ditto', 'zip', 'mv', 'ln'])
const GLOBS = /[*?[{]|(?<=[^$])\(\)/

/** Whether a path is a folder or inside it. The root folder holds every path: its name ends in the separator already, so the comparison of names does not find it. */
const isInside = (path: string, folder: string): boolean => folder === sep || isInsideOnDisk(path, folder)

/** A relative word that names the folder it is judged in (`.`, `./`). */
const THAT_FOLDER = /^\.(?:\/\.?)*$/

/** Whether a path starts with a text, the names compared as the disk compares them. */
const startsOnDisk = (path: string, start: string): boolean => onDisk(path).startsWith(onDisk(start))

/** The paths a word with a pattern may be: each reading of its `..`, as it is and with the links in the folders in front of the pattern followed. */
function patternedPaths(path: string, tools: KeyTools): readonly string[] {
  return readingsOf('/', path).flatMap((reading) => {
    const parts = reading.split('/')
    const first = parts.findIndex((part) => GLOBS.test(part))
    return first === -1 ? [reading] : [reading, join(tools.canonical(parts.slice(0, first).join('/') || '/'), ...parts.slice(first))]
  })
}

/** Whether what follows a pattern in a path may lead into a key folder, or to one above it, from a folder that a link leads to: nothing follows it, or its names (a pattern stands for any) are on the way down to the key folder. */
const mayFollowLink = (rest: readonly string[], scope: KeyScope): boolean => rest.every((part) => part === '' || part === '.') || mayLeadTo(rest.join('/'), scope.dirs, 'hold', 0)

/** What a word is to the shell: `pattern` is expanded as the line is read, `quoted` may be expanded later, and `text` is a message or code. */
type Reading = 'pattern' | 'quoted' | 'text'

/**
 * Whether a word reaches a key folder. `isSought` is for a word that names no folder that is read (what a search looks for, a filter): the root folder is not taken to hold
 * the keys, and a pattern is not matched against the folders above them, though `//` or a comment's `/*` is spelled like a way there.
 */
function reaches(word: string, scope: KeyScope, tools: KeyTools, isRecursive: boolean, reading: Reading, isSought: boolean): boolean {
  const path = tools.expand(word)
  if (path !== null) return pathReaches(path, scope, tools, isRecursive, reading, isSought, false)
  // A value that the line does not show may be empty, and it may be, or be a part of, any name in the folder that stands in front of it.
  const part = tools.written(word)
  return part.paths.some((one) => !isWidePattern(one, part.front, GLOBS) && pathReaches(one, scope, tools, isRecursive, reading, isSought, true)) || pathReaches(part.front.slice(0, part.front.lastIndexOf(sep) + 1), scope, tools, false, reading, isSought, true)
}

/** `isWrittenPart`: the path is what a word names without the values in it. It counts for what is below it, but not where it is the home folder or one above it. */
function pathReaches(path: string, scope: KeyScope, tools: KeyTools, isRecursive: boolean, reading: Reading, isSought: boolean, isWrittenPart: boolean): boolean {
  if (!path.startsWith('/')) return false
  const glob = path.search(GLOBS)
  const literal = glob === -1 ? path : path.slice(0, glob)
  return scope.dirs.some((dir) => {
    const dirs = [dir, tools.canonical(dir)]
    const readings = readingsOf('/', literal)
    const targets = [...readings, ...readings.map(tools.canonical)]
    if (targets.some((target) => dirs.some((one) => isInside(target, one)))) return true
    // A pattern that stands for something in the key folder, from whatever folder above it the pattern starts, or a command that reads a whole folder from a folder that holds the key folder
    // A `**` stands for any number of folders, so what comes after it is not counted: the folders in front of it are looked at for the key folder or one above it.
    // A text in quotes is no pattern: the brackets of a filter of jq would stand for any folder.
    if (glob !== -1 && reading === 'text') return dirs.some((one) => startsOnDisk(path, `${dirname(one)}${sep}`) && startsOnDisk(one, literal))
    if (glob !== -1) {
      // A pattern may stand for a link (`l*`), which leads where its name does not say: each link it matches is put in its place, and the path that makes is read as it is. Where more would have to be looked at than the limits allow, the path counts as reaching.
      const viaLinks = throughLinks(path, tools.canonical, (rest) => mayFollowLink(rest, scope))
      if (viaLinks === null || viaLinks.some((one) => pathReaches(one, scope, tools, isRecursive, reading, isSought, isWrittenPart))) return true
      return patternedPaths(path, tools).some((one) => {
        const parts = one.split('/')
        const deep = parts.findIndex((part) => /^\*{2,}$/.test(part))
        const front = one.slice(0, Math.max(one.search(GLOBS), 0))
        if (dirs.some((kept) => startsOnDisk(one, `${dirname(kept)}${sep}`) && startsOnDisk(kept, front))) return true
        // The code of sed has brackets with a `/` in them (`s/[^/]*//`), which do not stand for anything: in quotes they are read as the shells read them. Out of quotes, a bracket that is not closed may stand for anything, too.
        const spelled = reading === 'quoted' ? bracketReadings(one) : [one, ...bracketReadings(one)]
        return (deep > 0 && patternReaches(parts.slice(0, deep).join('/') || '/', dirs, [])) || spelled.some((path) => patternReaches(path, (isRecursive && !isSought) || one.includes('()') ? dirs : [], dirs))
      })
    }
    return isRecursive && targets.some((target) => !(isSought && target === sep) && !(isWrittenPart && isHomeOrAbove(target)) && dirs.some((one) => isInside(one, target)))
  })
}

/** Whether a word is a relative path that is written out, with no variable or home folder in it. */
const isRelativeName = (word: string): boolean => !word.startsWith('/') && !word.startsWith('~') && !word.startsWith('-') && !word.includes('$') && !word.includes('=')

/** A relative word with a value in it, as a path from the folder: none where nothing of it is written out, or where it starts at the root or the home folder. */
const inFolderWritten = (cwd: string, word: string, tools: KeyTools): readonly string[] => (tools.written(word).paths.some((one) => !one.startsWith('/')) ? [`${cwd}/${word}`] : [])

/** The words of a command that are paths: the folders of a search, or else its words that are not options. */
const folderWords = (searched: readonly string[] | null, rest: readonly string[]): readonly string[] => (searched ?? rest.filter((word) => !word.startsWith('-')))

/** Where `cp`, `rsync`, `scp` and `ditto` write, which they do not read: the last of two or more operands, unless an option gives the place. */
function placeWritten(name: string, rest: readonly string[]): string | null {
  const operands = rest.filter((word) => !word.startsWith('-'))
  const isPlaceAnOption = ['cp', 'mv', 'ln'].includes(name) && rest.some((word) => /^-[A-Za-z]*t|^--target-directory/.test(word))
  return ['cp', 'rsync', 'scp', 'ditto', 'mv', 'ln'].includes(name) && operands.length > 1 && !isPlaceAnOption ? (operands.at(-1) as string) : null
}

/** Whether a text that a program is given, or that a command may hand on to one (`isHandedOn`), names a file in a key folder: by its whole path, by the home folder, or by the names on the way down to it (`join(home, '…/x.key')`). */
function namesKeyInCode(command: SimpleCommand, words: readonly string[], scope: KeyScope, tools: KeyTools, isHandedOn: boolean, isValueRead: boolean): boolean {
  const isRun = isHandedOn || !runsNoText(words) || words.some(runsCode)
  if (!isRun && !isValueRead && !runsItsEnvironment(command)) return false
  const isNoText = (word: string): boolean => !isValueRead && isSetToPath(word)
  // What stands in front of a program is its environment, which a program may run that runs none of its words.
  const front = command.words.slice(0, Math.max(command.words.length - words.length, 0)).filter((word) => !isNoText(word))
  const given = isRun ? [...front, ...(isSetting(words) ? words.filter((word) => !isNoText(word)) : words)] : isValueRead ? command.words.filter((word) => SETS_A_VALUE.test(word)) : front
  const written = [...given.filter((word) => AROUND_A_VALUE.test(word)), ...(isRun ? [...(command.heredocs ?? []), ...(command.inputs ?? [])] : [])]
  return [...pathsInCode(written)].some((path) => mayLeadTo(path.replace(/^\/+/, ''), scope.dirs, 'inside') || (!isRelativeName(path) && reaches(homeWritten(path), scope, tools, false, 'text', false)))
}

/** The part of a word after its first `=`, where an option gives its value (`--key=/path`, `of=/path`). */
const valueOf = (word: string): string => fileOfAddress(word.startsWith('-') || /^[a-z]+=/.test(word) ? word.slice(word.indexOf('=') + 1) : word)
/** The most `@` of one word behind which a file is looked for: more stand in a text, not in front of a file. */
const MOST_SIGNS = 8
/** The files that a word may give besides a path of its own: behind the letter of an option (`-F/path`), and by name behind a `@` (`-d @/path`, `field=@/path`, `name@/path`). */
function filesGiven(word: string): readonly string[] {
  const behindLetter = /^-[A-Za-z]([^-].*)$/s.exec(word)?.[1]
  return [...(behindLetter === undefined ? [] : [behindLetter]), ...[...word.matchAll(/@/g)].slice(0, MOST_SIGNS).map(({ index }) => word.slice(index + 1))].map(fileOfAddress)
}

/** The `agency` commands that make, grant or use a Worker's key, the command the launch configuration starts the node's MCP server with, and `scrum epic-team`. */
function isWorkerKeyCommand(name: string, words: readonly string[], rest: readonly string[], scope: KeyScope, tools: KeyTools): boolean {
  const isAgency = name === 'agency' || isSubstituted(words[0] ?? '')
  if (isAgency && (['agent-key', 'mcp'].includes(tools.subcommand(rest)) || rest.some((word) => word === '--key' || word.startsWith('--key=')))) return true
  const launcher = tools.expand(words[0] ?? '')
  if (launcher !== null && scope.launchers.some((one) => isSameOnDisk(one, launcher))) return true
  return (name === 'scrum' || name === 'scrum.sh') && rest.find((word) => !word.startsWith('-')) === 'epic-team'
}

/** Whether a shell or `env` is given a text in which `curl` may be named: what stands on its input is then the input of `curl`. */
const runsCurlFromText = (words: readonly string[]): boolean => words.some((word) => SHELLS.has(basename(word)) || basename(word) === 'env') && words.some((word) => word.includes('curl'))

/**
 * Why a command is refused a session on account of a key folder, or null. A command is judged where it starts, as in self-guard.ts: `agency` with
 * `agent-key` or `mcp`, or with `--key`; the command the launch configuration starts the MCP server with; `scrum epic-team`; and any word that is a path in a key
 * folder (or a pattern that matches into one), as written and as the file it really is. After a `cd` into a key folder every command is refused.
 */
export function keysReason(command: SimpleCommand, words: readonly string[], scope: KeyScope, cwd: string | null, tools: KeyTools, isHandedOn = false, isValueRead = false): string | null {
  const name = toolOf(words[0] ?? '')
  const rest = words.slice(1)
  if (scope.isPathsOnly !== true && isWorkerKeyCommand(name, words, rest, scope, tools)) return KEY_REASON
  if (cwd !== null && basename(words[0] ?? '') !== 'cd' && basename(words[0] ?? '') !== 'pushd' && scope.dirs.some((dir) => [dir, tools.canonical(dir)].some((one) => isInside(cwd, one)))) return KEY_REASON
  if (namesKeyInCode(command, words, scope, tools, isHandedOn, isValueRead)) return KEY_REASON
  const isRecursive = RECURSIVE.has(searchProgram(name))
  // A search that names no folder looks in the working folder: it is judged as one that names it.
  const searched = foldersSearched(name, rest)
  const implied = searched !== null && searched.length === 0 && cwd !== null ? ['.'] : []
  // What stands in front of the command and is taken off names files too (`xargs -a file`, `xargs -afile`, `bwrap --ro-bind dir dir`), and behind an option that is not known the file may stand where the command would.
  const taken = wordsInFront(command.words)
  // A root folder in front (`chroot /`) is where the command starts, and no folder that it reads: what is handed to a sandbox is judged by the line that stands for it.
  const front = taken.length === 0 ? [] : [...taken.flatMap(pathsIn).filter((path) => join(path) !== sep), ...words.slice(0, 1)]
  // The settings of `curl` are on its input, on the input of a shell or `env` that runs it, or in a text of another command that may reach it, as that command is given it or as it prints it.
  const isGivenSettings = name === 'curl' || isHandedOn || runsCurlFromText(command.words)
  const settings = isGivenSettings ? [...(command.heredocs ?? []), ...(command.inputs ?? []), ...(isHandedOn ? [...rest, rest.join(' '), ...printedBy(command)] : [])] : []
  const fields = formFiles(name === 'curl' ? rest : [], settings, tools.shown)
  if (fields === null) return KEY_REASON
  const written = [...rest, ...command.redirects, ...(command.inputs ?? []), ...implied, ...front, ...[...namedForOutput(words, command.words), ...namedByOption(words)].map(({ place }) => place), ...foldersUnpacked(words, command.words).map(({ place }) => place).filter((place) => place !== '.'), ...fields]
  // The braces come first, as in the shell: each word they make is a path of its own, and braces that make more words than are read leave the line unjudged.
  if (written.some((word) => bracesExpanded(word).length >= MOST_WORDS)) return KEY_REASON
  const isReached = (some: readonly string[], isRead: boolean, reading: Reading, isSought: boolean): boolean => {
    const spelled = some.flatMap(bracesExpanded)
    const given = spelled.flatMap(filesGiven)
    // A way up may be read from a folder that the line moved to already (`tar -C .. -xf a.tar` is judged in `..` too), so the root folder that it ends in is not judged.
    const inFolder = (words: readonly string[]): readonly string[] => (cwd === null ? [] : words.filter((word) => !word.startsWith('/') && !word.startsWith('-') && !word.startsWith('~')).flatMap((word) => (word.includes('$') ? inFolderWritten(cwd, word, tools) : readingsOf(cwd, word).filter((path) => path !== sep || THAT_FOLDER.test(word)))))
    const whole = [...spelled, ...spelled.map(valueOf)]
    return [...whole, ...inFolder(whole)].some((word) => reaches(word, scope, tools, isRecursive && isRead, reading, isSought)) || [...given, ...inFolder(given)].some((word) => reaches(word, scope, tools, false, reading, isSought))
  }
  const asWritten = (word: string): readonly string[] => [word, ...(word.includes('$') ? tools.written(word).paths : [])]
  // Where the folder is not known, a relative path that has the name of the key folder in it may be the key folder.
  if (cwd === null && written.flatMap(bracesExpanded).flatMap(asWritten).some((word) => !word.startsWith('/') && !word.startsWith('~') && word.split('/').length > 1 && word.split('/').some((part) => scope.dirs.some((dir) => isSameOnDisk(part, basename(dir)))))) return KEY_REASON
  // Where the folder is not known, a relative path whose names are the names on the way down to a key folder, from any folder above it, may lead there; so may the folder that a search looks in, with names on the way down to the key folder or above it.
  if (cwd === null && [...folderWords(searched, rest), ...command.redirects, ...(command.inputs ?? [])].flatMap(bracesExpanded).flatMap(asWritten).some((word) => isRelativeName(word) && mayLeadTo(word, scope.dirs, searched !== null || COPIES.has(name) ? 'hold' : 'inside'))) return KEY_REASON
  // Only the operand in the last place is not read: the same folder may also be a source (`rsync a b a`).
  const place = placeWritten(name, rest)
  const at = place === null ? -1 : rest.lastIndexOf(place)
  const expanded = wordsExpanded(command)
  // A word in quotes with a space in it is a text (a message, the code of sed or jq). By place, not by spelling: an input may be spelled like a text of the command.
  const readingAt = written.map((word, index): Reading => (index >= rest.length || expanded.has(word) ? 'pattern' : /\s/.test(word) ? 'text' : 'quoted'))
  const sought = new Set(noFolderPlaces(name, rest))
  const isReadAs = (reading: Reading): boolean => [false, true].some((isSought) => isReached(written.filter((_word, index) => index !== at && sought.has(index) === isSought && readingAt[index] === reading), true, reading, isSought))
  return isReadAs('pattern') || isReadAs('quoted') || isReadAs('text') || (place !== null && isReached([place], false, 'pattern', false)) ? KEY_REASON : null
}

/** Why a file tool is refused on account of a key folder, or null: a path in one, as written and as the file it really is, or a search that prints what is in the files below a folder that holds one. */
export function keysFileReason(input: Record<string, unknown>, keys: KeyScope | null | undefined): string | null {
  const dirs = (keys?.dirs ?? []).flatMap((dir) => [dir, canonical(dir)])
  const isInKeys = (path: string): boolean => targetsOf(path).some((target) => dirs.some((dir) => isInsideOnDisk(target, dir)))
  const holdsKeys = (path: string): boolean => targetsOf(path).some((target) => dirs.some((dir) => target === '/' || isInsideOnDisk(dir, target)))
  return filesOf(input).some(isInKeys) || foldersPrintedFrom(input).some((path) => isInKeys(path) || holdsKeys(path)) ? KEY_REASON : null
}
