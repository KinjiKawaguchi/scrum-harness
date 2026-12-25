import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { unwrap } from './command-reach.ts'
import { toolOf } from './tool-names.ts'
import { basename, dirname, join, resolve } from 'node:path'
import { isRemote } from './compose-kinds.ts'
import { composeWords, filled, isUnspelled, listedFiles, optionsOf, variablesOfFile, variablesOfLine, type Options } from './compose-options.ts'
import { givesVariablesByText, setsVariablesByBuiltin } from './compose-settings.ts'
import { buildsReason, isSettingsFile, writesReason, REASON_WRITES } from './compose-writes.ts'
import { MOST_PATHS, scanCompose } from './compose-yaml.ts'
import { asCopy } from './handed-paths.ts'
import { checkTime } from './judging-time.ts'
import type { SimpleCommand } from './shell-words.ts'

/**
 * The mounts that a command of a container program gets from a file of services (`docker compose up`) stand in that file, and not in the line. The file is read where the line names it, or
 * where the program looks for it, and each host path in it is judged as a path that the program hands over, as for `docker run -v`.
 */

export type Source = { readonly text: string } | 'missing' | 'refused'
/** How a file is read: its text, or that it is not there, or that it is there and cannot be read. */
export type Reader = (path: string) => Source

/** The most a file of services may hold, the most files and the deepest chain of them that one command reads, and the most folders that a line may run it in. */
const MOST_BYTES = 256 * 1024
const MOST_FILES = 32
const MOST_SOFT_FILES = 64
/** The most paths that a file which is only mounted gives: it is no file of services, and the rest of it is let go. */
const MOST_SOFT_PATHS = 500
const MOST_DEPTH = 5
const MOST_FOLDERS = 16
const MOST_LINES = 2 * MOST_PATHS

export const readFromDisk: Reader = (path) => {
  try {
    const found = statSync(path)
    if (!found.isFile()) return 'refused'
    return found.size > MOST_BYTES ? 'refused' : { text: readFileSync(path, 'utf8') }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'refused'
  }
}

const DEFAULT_NAMES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml']
const OVERRIDE_NAMES = ['compose.override.yaml', 'compose.override.yml', 'docker-compose.override.yaml', 'docker-compose.override.yml']

const REASON_PIPE = 'a command that is given its file of services by a pipe cannot be read: write the file first and name it'
const REASON_UNKNOWN_FOLDER = 'a command that reads a file of services runs in a folder that the guard cannot tell (a name made by a pattern, a variable or a command): name the folder in full'
const REASON_VARIABLES = 'a command that reads a file of services is given variables or options by a word that the shell makes (a substitution, a variable, a pattern): write it out'
const REASON_UNREAD = 'a file of services that a command reads is too large, too deep, too long, or cannot be read, or its name is not in the line: name a smaller one that can'

const absolute = (path: string, base: string): string => (path.startsWith('~') ? resolve(homedir(), path.slice(2)) : resolve(base, path))

const BAKE_NAMES = [...DEFAULT_NAMES, ...OVERRIDE_NAMES, 'docker-bake.json', 'docker-bake.override.json', 'docker-bake.hcl', 'docker-bake.override.hcl']

type Place = { readonly files: readonly string[]; readonly project: string; readonly variables: ReadonlyMap<string, string> }

/** The files that the command reads in a folder, the folder that is the project, and the variables that are set: from the options, the line, the files of settings, or the file that the program looks for. */
function placeIn(folder: string, options: Options, fromLine: ReadonlyMap<string, string>, read: Reader): Place | 'refused' {
  if (options.kind !== 'compose') return placeOfOwnFiles(folder, options, fromLine, read)
  const named = options.files.map((file) => filled(file, fromLine))
  const given = [...named.filter((file) => file !== '-'), ...options.envFiles.map((file) => filled(file, fromLine)), ...(options.projectDirectory === null ? [] : [filled(options.projectDirectory, fromLine)])]
  if (given.some(isUnspelled)) return 'refused'
  const project = options.projectDirectory !== null ? absolute(filled(options.projectDirectory, fromLine), folder) : named.length > 0 ? dirname(absolute(named[0] as string, folder)) : folder
  const listedSettings = (fromLine.get('COMPOSE_ENV_FILES') ?? '').split(',').filter((file) => file !== '')
  if (listedSettings.some(isUnspelled)) return 'refused'
  const settings = options.envFiles.length > 0 ? options.envFiles.map((file) => absolute(filled(file, fromLine), folder)) : listedSettings.length > 0 ? listedSettings.map((file) => absolute(file, folder)) : [resolve(project, '.env')]
  let variables = new Map<string, string>()
  for (const file of settings) {
    const source = read(file)
    if (source === 'refused') return 'refused'
    if (source !== 'missing') variables = new Map([...variables, ...variablesOfFile(source.text)])
  }
  variables = new Map([...variables, ...fromLine])
  if (named.length > 0) return { files: named.map((file) => (file === '-' ? file : absolute(file, folder))), project, variables }
  const listed = listedFiles(variables)
  if (listed.some(isUnspelled)) return 'refused'
  if (listed.length > 0) return { files: listed.map((file) => absolute(file, project)), project, variables }
  for (let dir = project; ; dir = dirname(dir)) {
    checkTime()
    const name = DEFAULT_NAMES.find((one) => read(resolve(dir, one)) !== 'missing')
    if (name !== undefined) {
      const override = OVERRIDE_NAMES.find((one) => one.startsWith(name.startsWith('compose') ? 'compose' : 'docker-compose') && read(resolve(dir, one)) !== 'missing')
      return { files: [resolve(dir, name), ...(override === undefined ? [] : [resolve(dir, override)])], project: dir, variables }
    }
    if (dirname(dir) === dir) return { files: [], project, variables }
  }
}

/** The files that a `kube play` or `bake` command reads: the ones it names, or for `bake` those that it looks for in the folder (all of them, as it reads each that is there). */
function placeOfOwnFiles(folder: string, options: Options, fromLine: ReadonlyMap<string, string>, read: Reader): Place | 'refused' {
  const named = options.files.map((file) => filled(file, fromLine))
  const listed = options.kind === 'bake' && named.length === 0 ? listedFiles(fromLine, 'BUILDX_BAKE_FILE', 'BUILDX_BAKE_PATH_SEPARATOR') : []
  if ([...named, ...listed].some((file) => file !== '-' && !isRemote(file) && isUnspelled(file))) return 'refused'
  const files = named.length > 0 || options.kind === 'kube' ? named : listed.length > 0 ? listed : BAKE_NAMES.filter((name) => read(resolve(folder, name)) !== 'missing')
  return { files: files.filter((file) => !isRemote(file)).map((file) => (file === '-' ? file : absolute(file, folder))), project: folder, variables: fromLine }
}

/** The folders that the options of a command hand to a build: the one named, and for a pod built from the folder of its file, that folder. Null where one is not spelled. */
function handedFolders(options: Options, place: Place, folder: string, fromLine: ReadonlyMap<string, string>): readonly string[] | null {
  const named = options.contexts.map((context) => filled(context, fromLine))
  if (named.some(isUnspelled)) return null
  return [...named.map((context) => absolute(context, folder)), ...(options.isBuild ? place.files.filter((file) => file !== '-').map((file) => dirname(file)) : [])]
}

type Walk = { readonly read: Reader; readonly softRead: Reader; readonly project: string; readonly variables: ReadonlyMap<string, string>; readonly seen: Set<string>; readonly soft: Set<string>; readonly lines: Set<string> }

/** Puts the paths that a text gives, and those of the files that it points to, among the lines to be judged. Refused where a file that must be read cannot be, or there is too much. */
function walk(text: string, folderOfFile: string, depth: number, w: Walk, isSoft = false): 'refused' | null {
  checkTime()
  if (depth > MOST_DEPTH) return isSoft ? null : 'refused'
  const scanned = scanCompose(text, w.variables)
  if (scanned.isTooMany && !isSoft) return 'refused'
  for (const path of isSoft ? scanned.paths.slice(0, MOST_SOFT_PATHS) : scanned.paths) {
    const bases = /^[/~$]/.test(path) ? [''] : [...new Set([folderOfFile, w.project])]
    for (const base of bases) w.lines.add(asCopy(base === '' ? path : resolve(base, path)))
  }
  if (w.lines.size > MOST_LINES) return isSoft ? null : 'refused'
  for (const [isHard, files] of [[true, scanned.files], [false, scanned.softFiles]] as const) {
    for (const file of files) {
      const path = absolute(file, folderOfFile)
      const seen = isHard && !isSoft ? w.seen : w.soft
      if (seen.has(path)) continue
      if (seen.size >= (isHard ? MOST_FILES : MOST_SOFT_FILES)) {
        if (isHard && !isSoft) return 'refused'
        continue
      }
      seen.add(path)
      const source = (isHard && !isSoft ? w.read : w.softRead)(path)
      if (source === 'missing' || (source === 'refused' && !(isHard && !isSoft))) continue
      if (source === 'refused' || walk(source.text, dirname(path), depth + 1, w, isSoft || !isHard) === 'refused') return 'refused'
    }
  }
  return null
}

const MOVES = new Set(['cd', 'pushd', 'chdir', 'popd'])
const isMove = (command: SimpleCommand): boolean => MOVES.has(toolOf(unwrap(command.words).rest[0] ?? ''))
/** `cd "$(git rev-parse --show-toplevel)"`: a move to the top folder of the working tree that the line stands in. */
const isToTop = (commands: readonly SimpleCommand[], at: number): boolean => {
  const before = commands[at - 1]?.words
  return commands[at]?.words.length === 2 && commands[at]?.words[0] === 'cd' && commands[at]?.words[1] === '$()' && before?.length === 3 && before[0] === 'git' && before[1] === 'rev-parse' && before[2] === '--show-toplevel'
}
/** The top folder of the working tree that a folder is in, or null where it is in none. */
function topOf(folder: string): string | null {
  for (let dir = folder; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return isWorkTreeSet(dir) ? null : dir
    if (dirname(dir) === dir) return null
  }
}

/** Whether the configuration of the repository in a folder moves its working tree, or cannot be read. */
function isWorkTreeSet(dir: string): boolean {
  try {
    if (!statSync(join(dir, '.git')).isDirectory()) return false
    return /^\s*worktree\s*=/im.test(readFileSync(join(dir, '.git', 'config'), 'utf8'))
  } catch {
    return false
  }
}

/** Whether the line changes what `git` answers: a variable of git, a function or an alias in the way of it, or a change of its configuration. */
const changesGit = (commands: readonly SimpleCommand[]): boolean =>
  commands.some((command) => command.definesFunction === true || command.words.some((word) => word.includes('GIT_')) || ['alias', 'unalias'].includes(toolOf(unwrap(command.words).rest[0] ?? '')) || (toolOf(unwrap(command.words).rest[0] ?? '') === 'git' && unwrap(command.words).rest.includes('config')))

/** The folders that a command may run in: those that the guard follows the line to, where a move to the top of the working tree stands in for the one it could not follow. */
function placesOf(commands: readonly SimpleCommand[], at: number, places: readonly (string | null)[]): readonly (string | null)[] {
  if (!places.includes(null)) return places
  const moves = commands.flatMap((command, index) => (index < at && isMove(command) ? [index] : []))
  const lost = moves.filter((index) => (commands[index] as SimpleCommand).words.slice(1).some((word) => word === '$()' || isUnspelled(word)))
  const known = places.filter((place): place is string => place !== null)
  if (lost.length === 0 || changesGit(commands) || !lost.every((index) => isToTop(commands, index)) || moves.some((index) => index > (lost.at(-1) as number)) || known.length === 0) return places
  const tops = known.map(topOf)
  return tops.includes(null) ? places : [...new Set([...known, ...(tops as string[])])]
}

/** Whether a command is run by `find` in the folder of each file it finds (`-execdir`, `-okdir`): the folders are below the ones the line names, and are not known. */
function isRunPerFolder(commands: readonly SimpleCommand[], composed: readonly SimpleCommand[]): boolean {
  return commands.some(({ words }) => (words.includes('-execdir') || words.includes('-okdir')) && (words.some((word) => word.includes('compose')) || composed.some((command) => words.join('\u0000').includes(command.words.join('\u0000')))))
}

/** The reason a line that runs a compose command is refused for what its files of services name, or null. `judge` is the guard's judgement of a line of shell. */
export function composeReason(commands: readonly SimpleCommand[], foldersOf: ReadonlyMap<SimpleCommand, readonly (string | null)[]>, judge: (line: string) => string | null, read: Reader = readFromDisk): string | null {
  const composed = commands.map((command, at) => ({ command, at, words: composeWords(command) })).flatMap(({ command, at, words }) => (words === null ? [] : [{ command, at, words, options: optionsOf(words) }])).filter(({ options }) => options.isReading)
  if (commands.some(givesVariablesByText) || setsVariablesByBuiltin(commands)) return REASON_VARIABLES
  if (composed.length === 0) return null
  const names = new Set<string>(['.env'])
  const readFolders = new Set<string>()
  const recording: Reader = (path) => {
    names.add(basename(path))
    readFolders.add(dirname(path))
    return read(path)
  }
  const builds = buildsReason(commands)
  if (builds !== null) return builds
  const fromLine = variablesOfLine(commands)
  const placesFor = new Map(composed.map(({ command, at }) => [command, placesOf(commands, at, foldersOf.get(command) ?? [null])] as const))
  const folders = [...new Set([...placesFor.values()].flat())]
  if (folders.includes(null) || isRunPerFolder(commands, composed.map(({ command }) => command))) return REASON_UNKNOWN_FOLDER
  if (folders.length > MOST_FOLDERS) return REASON_UNREAD
  const cwd = (folders[0] as string | undefined) ?? null
  const lines = new Set<string>()
  for (const { command, options } of composed) {
    for (const folder of (placesFor.get(command) ?? []) as readonly string[]) {
      checkTime()
      const sourced = commands.filter((one) => ['source', '.'].includes(toolOf(unwrap(one.words).rest[0] ?? '')) && isSettingsFile(unwrap(one.words).rest[1] ?? '')).length > 0 ? recording(resolve(folder, '.env')) : 'missing'
      if (sourced === 'refused') return REASON_UNREAD
      const here = sourced === 'missing' ? fromLine : new Map([...variablesOfFile(sourced.text), ...fromLine])
      const place = placeIn(folder, options, here, recording)
      if (place === 'refused') return REASON_UNREAD
      const w: Walk = { read: recording, softRead: read, project: place.project, variables: place.variables, seen: new Set(), soft: new Set(), lines }
      for (const file of place.files.filter((one) => one !== '-')) {
        w.seen.add(file)
        const source = recording(file)
        if (source === 'refused') return REASON_UNREAD
        if (source !== 'missing' && walk(source.text, dirname(file), 0, w) === 'refused') return REASON_UNREAD
      }
      const handed = handedFolders(options, place, folder, here)
      if (handed === null) return REASON_UNREAD
      for (const one of handed) lines.add(asCopy(one))
      if (options.texts.some((text) => walk(text, folder, 0, w) === 'refused')) return REASON_UNREAD
      if (place.files.includes('-')) {
        const own = [...(command.heredocs ?? [])]
        if (own.length === 0 && (command.inputs ?? []).length === 0) return REASON_PIPE
        for (const file of command.inputs ?? []) {
          const source = recording(absolute(file, folder))
          if (source === 'refused') return REASON_UNREAD
          // A here-string reaches the command as an input whose name is its text.
          own.push(source === 'missing' ? file : source.text)
        }
        if (own.some((text) => walk(text, folder, 0, w) === 'refused')) return REASON_UNREAD
      }
    }
  }
  names.delete('-')
  for (const name of [...DEFAULT_NAMES, ...OVERRIDE_NAMES]) names.add(name)
  for (const folder of folders as readonly string[]) readFolders.add(folder)
  const written = writesReason(commands, names, readFolders, folders as readonly string[], recording, cwd)
  if (written.reason !== null) return written.reason
  for (const text of written.settings) for (const path of scanCompose(text, fromLine).paths) lines.add(asCopy(/^[/~$]/.test(path) ? path : resolve(cwd ?? '/', path)))
  return lines.size === 0 ? null : judge([...lines].join('\n'))
}

export { REASON_WRITES }
