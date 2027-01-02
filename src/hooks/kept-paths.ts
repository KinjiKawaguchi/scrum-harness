import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { configPath } from '../config.ts'
import type { Paths } from '../store.ts'
import { pathsWritten } from './written-part.ts'
import { hasPattern, patternReaches } from './pattern-reach.ts'
import { bracesExpanded, MOST_WORDS } from './spelled-names.ts'
import { includesOnDisk, isInsideOnDisk, isSameOnDisk, nameOf, onDisk } from './disk-names.ts'
import { mayLeadTo } from './name-chain.ts'
import { canonical, targetsOf } from './real-paths.ts'
import { checkTime } from './judging-time.ts'
import { temporaryFolder } from './home-values.ts'
import { readingsOf } from './folder-paths.ts'
import { type SimpleCommand } from './shell-words.ts'
import { isStoreWord, type IsStoreFile } from './store-readers.ts'

/** Whether a word or a path of a line is one that the guard keeps: the configuration, the stores of the messages and what the hook decides by. */

/** The names under the state directory that only the message store has, which are written relative to it after a `cd`. */
export const STORE_NAMES = ['cache/shell-patterns', 'talk/messages', 'talk/inbox', 'talk/agent-messages', 'talk/agent-inbox', 'talk/definitions', 'talk/awaiting', 'talk/feed', 'talk/queued', 'talk/definition-version', 'cache/ticket-sessions.json', 'cache/node-proof', 'cache/kpi-figures']

/**
 * Whether a path is the configuration file, inside the message store or the mailboxes of the notices, or the ticket session records (whose members the org chart
 * is told), as a lexical path and as the file it really is.
 */
export function isProtected(path: string, p: Paths): boolean {
  const stores = storeFolders(p)
  const inStore = isInsideOnDisk
  const isExact = (target: string): boolean => guardInputs(p).some((one) => isSameOnDisk(target, one) || isSameOnDisk(target, canonical(one)))
  return targetsOf(path).some((target) => isSameOnDisk(target, resolve(configPath(p.dir))) || isSameOnDisk(target, canonical(configPath(p.dir))) || isExact(target) || stores.some((store) => inStore(target, store) || inStore(target, canonical(store))))
}

/** The folders of the message store and the files kept beside it, in which what is there is guarded. */
export const storeFolders = (p: Paths): readonly string[] => [join(p.dir, 'talk'), p.notices, p.ticketSessions, ...p.keptBesides]

/** The paths that a pattern in a written name must not be able to name: the configuration, the stores, and what the hook decides by, each as it is written and as the file it really is. */
export function guardedTargets(p: Paths): readonly string[] {
  const targets = [configPath(p.dir), ...storeFolders(p), ...guardInputs(p)]
  return [...new Set([...targets, ...targets.map(canonical)])]
}

/**
 * Whether a folder is known to be neither in what the guard keeps nor above any of it, as it is written and as the file it really is: no name that is written from there
 * stands for a guarded file unless it says the way to it.
 */
export function isAwayFromGuarded(folder: string | null, p: Paths): boolean {
  if (folder === null || folder === UNTRACED) return false
  const kept = [p.dir, ...storeFolders(p)]
  const targets = guardedTargets(p)
  return [folder, canonical(folder)].every((one) => !targets.some((target) => isInsideOnDisk(target, one)) && !kept.some((store) => isInsideOnDisk(one, store) || isInsideOnDisk(one, canonical(store))))
}

/**
 * What the hook decides by, which a session must not move, remove or link away: the file of patterns and the folder it is in, the state directory, the folders above
 * it down from the home, and the folders above those kept beside it (a link to one would give what is below it a way that names none of them). Each is protected as
 * itself (what is in a folder is not the folder), so that the node's own cache is still written.
 */
function guardInputs(p: Paths): readonly string[] {
  const home = homedir()
  const above: string[] = []
  for (let folder = dirname(p.dir); onDisk(folder).startsWith(`${onDisk(home)}${sep}`); folder = dirname(folder)) above.push(folder)
  return [p.shellPatterns, dirname(p.shellPatterns), p.dir, ...above, ...p.keptBesides.map((folder) => dirname(folder))]
}

/** The names that only the guard's own files have, whatever folder a variable stands for in front of them: the configuration, the settings the org's definition gave it (`talk/applied-settings.json`), what was found of who holds a delegation (`talk/held-delegations.json`), and the file of patterns. */
const PROTECTED_FILES = ['config.json', 'applied-settings.json', 'held-delegations.json', 'shell-patterns']

/** The files that make up the configuration a team runs with: the file, the settings the org's definition gave, and what was found of who holds a delegation in it. */
export const CONFIGURATION_FILES = ['config.json', 'applied-settings.json', 'held-delegations.json']

/** Whether the parts of a path that are written out (what is not a variable or a substitution) name a protected file: `$dir/config.json`, `${base}/talk/inbox/x`. */
function namesProtected(path: string): boolean {
  const literals = path.split(/\$\{[^}]*\}|\$\([^)]*\)?|\$[A-Za-z_][A-Za-z0-9_]*|\$/)
  return literals.some((part) => STORE_NAMES.some((name) => includesOnDisk(part, name)) || part.split('/').some((segment) => isOneOnDisk(segment, PROTECTED_FILES)))
}

/** A word of a command as a path: `~`, `$HOME` and `$SCRUM_STATE_DIR` are what they stand for. A word with another variable in it is not read. */
export function expanded(word: string, p: Paths, cwd: string | null = null, reassigned: ReadonlySet<string> = NONE): string {
  checkTime()
  const known = (name: string, value: string | null): ((text: string) => string) => (text) => (value === null || reassigned.has(name) ? text : text.replace(new RegExp(`\\$\\{?${name}\\}?`, 'g'), () => value))
  const home = reassigned.has('HOME') ? null : homedir()
  const steps = [
    (text: string): string => (home === null ? text : text.replace(/^~(?=\/|$)/, home)),
    known('HOME', home),
    known('SCRUM_STATE_DIR', p.dir),
    known('TMPDIR', temporaryFolder()),
    // Where a `cd` that the line does not show went is not known, so `$PWD` stands for nothing then.
    known('PWD', cwd === UNTRACED ? null : (cwd ?? process.cwd())),
  ]
  return steps.reduce((text, step) => step(text), word)
}

export const NONE: ReadonlySet<string> = new Set()
/** What the working folder is after a `cd` whose target the line does not show: relative words and `$PWD` stand for nothing that can be told. */
export const UNTRACED = '\u0000untraced'
/** The variables the hook can tell the value of, that a line may set again before the command that uses them. */
const KNOWN_VARIABLES = ['HOME', 'TMPDIR', 'PWD', 'SCRUM_STATE_DIR', 'CDPATH']

/** The known variables that the line sets again anywhere (`HOME=x cmd`, `export HOME=x`, `env HOME=x cmd`, `unset HOME`): what they stand for at a later command is not what the hook sees. */
export function reassignedIn(commands: readonly SimpleCommand[]): ReadonlySet<string> {
  const found = new Set<string>()
  for (const command of commands) {
    command.words.forEach((word, index) => {
      const name = KNOWN_VARIABLES.find((one) => word.startsWith(`${one}=`) || word.startsWith(`${one}+=`) || (nameOf(command.words[0] ?? '') === 'unset' && index > 0 && word === one))
      if (name !== undefined) found.add(name)
    })
  }
  return found
}

/**
 * Whether a word names the configuration or something in the message store. After a `cd` into somewhere, a relative word is that place's. A variable that the line sets may still hold
 * what it did before (`HOME=x a; b ~/c`), so it is read with that too. `isNoPattern` is for a word that no shell expands and no program takes for a pattern of names.
 */
export function isProtectedWord(word: string, p: Paths, cwd: string | null = null, reassigned: ReadonlySet<string> = NONE, isNoPattern = false): boolean {
  if (reassigned.size > 0 && isProtectedWord(word, p, cwd, NONE, isNoPattern)) return true
  const path = expanded(word.replace(/^of=/, ''), p, cwd, reassigned)
  if (path.includes('$')) return namesProtected(path) || pathsWritten(path).some((one) => isProtectedPath(one, p, cwd, isNoPattern))
  return isProtectedPath(path, p, cwd, isNoPattern)
}

/** The same for a path that is written out. A `$` in it stands for itself. */
function isProtectedPath(path: string, p: Paths, cwd: string | null, isNoPattern: boolean): boolean {
  if (!isNoPattern && hasPattern(path) && patternIsGuarded(path, p, cwd)) return true
  // What stands in front of a group is judged as a path of its own too, where the working folder is not known as well.
  const group = path.indexOf('()')
  if (group >= 0 && isProtectedPath(path.slice(0, group), p, cwd, isNoPattern)) return true
  if (path.startsWith('/')) return isProtected(path, p) || namesStoreFile(path)
  if (cwd === UNTRACED) return !path.startsWith('-') && (namesStoreFile(path) || path.split('/').some((segment) => isOneOnDisk(segment, CONFIGURATION_FILES)) || mayLeadTo(path, [...storeFolders(p), ...STORE_NAMES.map((name) => join(p.dir, name)), configPath(p.dir)], 'reach'))
  if (cwd !== null && !path.startsWith('-') && readingsOf(cwd, path).some((reading) => isProtected(reading, p))) return true
  return namesStoreFile(path)
}

export const storeFileIn = (p: Paths, cwd: string | null, reassigned: ReadonlySet<string>): IsStoreFile => (word) =>
  [reassigned, NONE].some((set) => isStoreWord(expanded(word, p, cwd, set), cwd === UNTRACED ? null : cwd, { files: [resolve(configPath(p.dir)), p.shellPatterns], folders: storeFolders(p), isNamed: (path) => namesStoreFile(path) || (cwd === UNTRACED && path.split('/').some((segment) => isOneOnDisk(segment, CONFIGURATION_FILES))), isNamedInParts: namesProtected }))

/** A sign by which the shell looks names up on the disk. Braces are spelled out wherever a word is judged. */
const WILDCARD = /[*?[]/

/** Whether a word is the state folder, in the meaning of `folders` (the folder and what is in it) or `files` (the folder alone). */
const isStateFolder = (path: string, cwd: string | null, as: { readonly files: readonly string[]; readonly folders: readonly string[] }): boolean =>
  isStoreWord(path, cwd === UNTRACED ? null : cwd, { ...as, isNamed: () => false, isNamedInParts: () => false })

/** Whether the shell may put the state folder, or a file of the store, in the place of a pattern. */
function mayFindStore(path: string, p: Paths, cwd: string | null): boolean {
  const targets = [p.dir, configPath(p.dir), p.shellPatterns, ...storeFolders(p)]
  return WILDCARD.test(path) && patternReachesFrom(path, cwd, [...targets, ...targets.map(canonical)], storeFolders(p))
}

/** Whether a folder that `find` starts in is the state folder or one in it, written out or by a pattern. */
export const storeFolderIn = (p: Paths, cwd: string | null, reassigned: ReadonlySet<string>): IsStoreFile => (word) =>
  [reassigned, NONE].some((set) => {
    const path = expanded(word, p, cwd, set)
    return isStateFolder(path, cwd, { files: [], folders: [p.dir] }) || mayFindStore(path, p, cwd)
  })

/** Whether a word is a pattern written behind the state folder which the shell may put a file of the store in the place of. */
export const storeHandedBy = (p: Paths, cwd: string | null, reassigned: ReadonlySet<string>): IsStoreFile => (word) =>
  [reassigned, NONE].some((set) => {
    const path = expanded(word, p, cwd, set)
    const parts = path.split('/')
    const first = parts.findIndex((part) => WILDCARD.test(part))
    const front = parts.slice(0, first).join('/') || (path.startsWith('/') ? '/' : '.')
    return first !== -1 && isStateFolder(front, cwd, { files: [p.dir], folders: [] }) && mayFindStore(path, p, cwd)
  })

/**
 * The words that a word stands for when it has a brace that is not closed in it (the reader cuts a word at a group in parentheses, so that what the braces held after it is not in the word):
 * what stands in front of the brace, with each of the parts that the brace holds, split at its commas, in place of it.
 */
function openBraceWords(word: string): readonly string[] {
  let depth = 0
  let opening = -1
  for (let index = 0; index < word.length; index += 1) {
    if (word[index] === '{') {
      if (depth === 0) opening = index
      depth += 1
    } else if (word[index] === '}' && depth > 0) depth -= 1
  }
  if (depth === 0) return [word]
  return word.slice(opening + 1).split(',').map((part) => `${word.slice(0, opening)}${part}`)
}

/** Whether a name with a pattern in it (a wildcard, a class, braces, a group in parentheses that the reader writes as `()`) may be a guarded file: it is judged where the working folder is known, as the path it makes. */
function patternIsGuarded(path: string, p: Paths, cwd: string | null): boolean {
  return patternReachesFrom(path, cwd, guardedTargets(p), storeFolders(p))
}

/** The same for guarded paths that are given: a pattern that matches one of `targets` or a folder above it, or that leads into one of `stores`. */
function patternReachesFrom(path: string, cwd: string | null, targets: readonly string[], stores: readonly string[]): boolean {
  if (path.startsWith('-')) return false
  const folder = cwd === UNTRACED ? null : cwd
  // The braces come first, as in the shell: each word they make is a path of its own, absolute or not. The folders written out in front of the first pattern are the ones they really are.
  const absolute = (word: string): readonly string[] => {
    if (!word.startsWith('/') && folder === null) return []
    return readingsOf(folder ?? '/', word).flatMap((reading) => {
      const parts = reading.split('/')
      const first = parts.findIndex((part) => hasPattern(part))
      if (first === -1) return [reading, canonical(reading)]
      return [reading, join(canonical(parts.slice(0, first).join('/') || '/'), ...parts.slice(first))]
    })
  }
  const words = bracesExpanded(path).flatMap(openBraceWords)
  return words.length >= MOST_WORDS || words.flatMap(absolute).some((one) => patternReaches(one, targets, stores.flatMap((store) => [store, canonical(store)])))
}

/** Whether a path names the guard's own files by the names they have in any folder: the store's names and the file of patterns. */
const namesStoreFile = (path: string): boolean => STORE_NAMES.some((name) => includesOnDisk(path, name)) || path.split('/').some((segment) => isSameOnDisk(segment, 'shell-patterns'))

/** Whether a name is one of the names, as the disk compares them. */
const isOneOnDisk = (name: string, names: readonly string[]): boolean => names.some((one) => isSameOnDisk(name, one))

/**
 * The names of the files only the harness has (`config.json` as a whole name, so not `tsconfig.json`; the settings the org's definition gave it; what was found of who holds a
 * delegation): code an interpreter is given that names one of them is refused unless all it does is read.
 */
export const PROTECTED_NAMES = /(?<![\w.-])config\.json|applied-settings\.json|held-delegations\.json/
/** The spellings by which code names the harness's store: the names under the state directory, its configuration, its `talk` folder, the variable that holds the folder, and the folders kept beside it. */
export const storeSpellings = (p: Paths): readonly string[] => [...STORE_NAMES, configPath(p.dir), join(p.dir, 'talk'), '$SCRUM_STATE_DIR', ...p.keptBesides]
