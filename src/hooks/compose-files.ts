import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { SHELLS, unwrap } from './command-reach.ts'
import { toolOf } from './tool-names.ts'
import { basename, dirname, join, resolve } from 'node:path'
import { isRemote, withoutCwdScheme } from './compose-kinds.ts'
import { frontWordsOf, type Setting } from './compose-line-words.ts'
import { composeWords, filled, isUnspelled, listedFiles, optionsOf, variablesOfFile, variablesOfLine, type Options } from './compose-options.ts'
import { givesVariablesByText, setsVariablesByBuiltin } from './compose-settings.ts'
import { isInside, isPipedTo } from './pipes.ts'
import { namesIn, namesInFiles, statesFor, type Plan } from './compose-states.ts'
import { buildsReason, isSettingsFile, writesReason, REASON_WRITES } from './compose-writes.ts'
import { hintOfName, type BakeHint } from './compose-bake-values.ts'
import { MOST_PATHS, scanCompose } from './compose-yaml.ts'
import { asCopy } from './handed-paths.ts'
import { temporaryFolder } from './home-values.ts'
import { checkTime } from './judging-time.ts'
import { BEFORE_A_COMMAND } from './loop-heads.ts'
import { withoutWebPaths } from './pod-web-paths.ts'
import { simpleCommands, type SimpleCommand } from './shell-words.ts'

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
const REASON_INPUT = 'a command reads a file of services from its input, and the line does not show which one (a name or a text made by a pattern, a variable or a command, a copied descriptor, or more than one input): write the name of the file out'
const REASON_UNKNOWN_FOLDER = 'a command that reads a file of services runs in a folder that the guard cannot tell (a name made by a pattern, a variable or a command): name the folder in full'
const REASON_VARIABLES = 'a command that reads a file of services is given variables or options by a word that the shell makes (a substitution, a variable, a pattern): write it out'
const REASON_UNREAD = 'a file of services that a command reads is too large, too deep, too long, or cannot be read, or its name is not in the line: name a smaller one that can'

const absolute = (path: string, base: string): string => (path.startsWith('~') ? resolve(homedir(), path.slice(2)) : resolve(base, path))

const BAKE_NAMES = [...DEFAULT_NAMES, ...OVERRIDE_NAMES, 'docker-bake.json', 'docker-bake.override.json', 'docker-bake.hcl', 'docker-bake.override.hcl']

/** One way of judging a command in a folder: whether the file of settings of `bake` is read, and whether the variables that the guard knows are put in. */
type Judging = { readonly withSettings: boolean; readonly withKnown: boolean }

/** The judgings of a command. The first is for a session that holds none of the variables the guard knows, the second for one that holds them. */
function judgingsOf(options: Options): readonly Judging[] {
  if (options.kind === 'kube') return [{ withSettings: false, withKnown: false }]
  return options.kind === 'bake' ? [{ withSettings: false, withKnown: false }, { withSettings: true, withKnown: true }] : [{ withSettings: true, withKnown: false }, { withSettings: true, withKnown: true }]
}

type Place = { readonly files: readonly string[]; readonly project: string; readonly variables: ReadonlyMap<string, string> }

/** The variables that the guard knows the value of: those that a file of settings does not take the place of for a command (the variables of the session come before it). */
const KNOWN_NAMES = ['HOME', 'TMPDIR', 'PWD'] as const
/** The variables that the guard knows, each standing for its own name, so that it counts as set and no default or file of settings takes its place; `walk` puts its value in place of the name. */
const knownVariables = (): ReadonlyMap<string, string> => new Map(KNOWN_NAMES.map((name) => [name, '$' + name]))
const knownValues = (folder: string): ReadonlyMap<string, string> => new Map([['HOME', homedir()], ['TMPDIR', temporaryFolder()], ['PWD', folder]])
/** The path with the name of a known variable at its start (`$HOME`) replaced by its value. */
function withKnownValue(path: string, known: ReadonlyMap<string, string>): string {
  const found = /^\$(HOME|TMPDIR|PWD)/.exec(path)
  const value = found === null ? undefined : known.get(found[1] as string)
  return found === null || value === undefined ? path : value + path.slice(found[0].length)
}

/** The files that the command reads in a folder, the folder that is the project, and the variables that are set: from the options, the line, the files of settings, or the file that the program looks for. `bake` reads the file of settings of the folder only when the judging has `withSettings`. */
function placeIn(folder: string, options: Options, fromLine: ReadonlyMap<string, string>, read: Reader, judging: Judging): Place | 'refused' {
  if (options.kind !== 'compose') return placeOfOwnFiles(folder, options, fromLine, read, judging)
  const assumed = judging.withKnown ? knownVariables() : new Map<string, string>()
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
    if (source !== 'missing') variables = new Map([...variables, ...variablesOfFile(source.text, assumed)])
  }
  variables = new Map([...variables, ...assumed, ...fromLine])
  if (named.length > 0) return { files: named.map((file) => (file === '-' ? file : absolute(file, folder))), project, variables }
  const listed = listedFiles(variables)
  if (listed.some(isUnspelled)) return 'refused'
  if (listed.length > 0) return { files: listed.map((file) => (file === '-' ? file : absolute(file, project))), project, variables }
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

/** The files that a `kube play` or `bake` command reads: the ones it names, or for `bake` those that it looks for in the folder (all of them, as it reads each that is there). `bake` reads the file of settings of the folder it runs in, and no other. */
function placeOfOwnFiles(folder: string, options: Options, fromLine: ReadonlyMap<string, string>, read: Reader, judging: Judging): Place | 'refused' {
  const named = options.files.map((file) => filled(file, fromLine))
  const listedAs = new Map([...fromLine].map(([name, value]) => [name, name === 'BUILDX_BAKE_FILE' ? withoutCwdScheme(value) : value] as const))
  const listed = options.kind === 'bake' && named.length === 0 ? listedFiles(listedAs, 'BUILDX_BAKE_FILE', 'BUILDX_BAKE_PATH_SEPARATOR') : []
  if ([...named, ...listed].some((file) => file !== '-' && !isRemote(file) && isUnspelled(file))) return 'refused'
  const files = named.length > 0 || options.kind === 'kube' ? named : listed.length > 0 ? listed : BAKE_NAMES.filter((name) => read(resolve(folder, name)) !== 'missing')
  const own = files.filter((file) => !isRemote(file)).map((file) => (file === '-' ? file : absolute(file, folder)))
  const given = judging.withKnown ? knownVariables() : new Map<string, string>()
  const known = new Map([...given, ...fromLine])
  if (!judging.withSettings) return { files: own, project: folder, variables: known }
  const settings = read(resolve(folder, '.env'))
  if (settings === 'refused') return 'refused'
  return { files: own, project: folder, variables: settings === 'missing' ? known : new Map([...variablesOfFile(settings.text, given), ...known]) }
}

/** The folders that the options of a command hand to a build: the one named, and for a pod built from the folder of its file, that folder. Null where one is not spelled. */
function handedFolders(options: Options, place: Place, folder: string, fromLine: ReadonlyMap<string, string>): readonly string[] | null {
  const named = options.contexts.map((context) => filled(context, fromLine))
  if (named.some(isUnspelled)) return null
  return [...named.map((context) => absolute(context, folder)), ...(options.isBuild ? place.files.filter((file) => file !== '-').map((file) => dirname(file)) : [])]
}

type Walk = { readonly known: ReadonlyMap<string, string>; readonly read: Reader; readonly softRead: Reader; readonly project: string; readonly variables: ReadonlyMap<string, string>; readonly seen: Set<string>; readonly soft: Set<string>; readonly lines: Set<string> }

/** Puts the paths that a text gives, and those of the files that it points to, among the lines to be judged. Refused where a file that must be read cannot be, or there is too much. */
function walk(text: string, folderOfFile: string, depth: number, w: Walk, isSoft = false, hint: BakeHint = 'none'): 'refused' | null {
  checkTime()
  if (depth > MOST_DEPTH) return isSoft ? null : 'refused'
  const scanned = scanCompose(text, w.variables, hint)
  if (scanned.isTooMany && !isSoft) return 'refused'
  for (const written of isSoft ? scanned.paths.slice(0, MOST_SOFT_PATHS) : scanned.paths) {
    const path = withKnownValue(written, w.known)
    const bases = /^[/~$]/.test(path) ? [''] : [...new Set([folderOfFile, w.project])]
    for (const base of bases) w.lines.add(asCopy(base === '' ? path : resolve(base, path)))
  }
  if (w.lines.size > MOST_LINES) return isSoft ? null : 'refused'
  for (const [isHard, files] of [[true, scanned.files], [false, scanned.softFiles]] as const) {
    for (const file of files) {
      const path = absolute(withKnownValue(file, w.known), folderOfFile)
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

/** A line of a text that is nothing but what the shell makes of it (quotes and a comment aside), or that starts with a command of its own: a whole file may stand in its place. */
const MADE_BY_SHELL = /^["' \t]*(?:(?:(?:\$(?:\w+|[@*])|\$\{(?:[^{}\n]|\$\{[^{}\n]*\})*\})["' \t]*)+(?:#.*)?$|\$\(|`)/m

type FolderContext = { readonly commands: readonly SimpleCommand[]; readonly fromLine: ReadonlyMap<string, string>; readonly recording: Reader; readonly read: Reader; readonly lines: Set<string> }

/** The loops whose words stand in parentheses (`for x (a b) program`) and `case`, whose patterns do: the shell gives the program behind them no input that comes to the whole. */
const GIVES_ITS_WORDS = new Set(['for', 'foreach', 'select', 'case'])
/** Whether the command is the head of such a loop. The word is one of the shell only where a command starts: as a word of another program (`env -u for x=a(b) program`) it is any text. */
const givesItsWords = ({ words }: SimpleCommand): boolean => GIVES_ITS_WORDS.has(words.find((word) => !BEFORE_A_COMMAND.has(word) && word !== 'coproc') ?? '')
/**
 * What stands in front of a command: whether a pipe does, and the parts of the command that end in a parenthesis (`x=(a b) program`, `x=a(b) program`, `> a(b) program`). The reader takes such a
 * part for a command of its own, but the shell gives the program behind it the input of all of them.
 */
function inFront(commands: readonly SimpleCommand[], command: SimpleCommand): { readonly isPiped: boolean; readonly parts: readonly SimpleCommand[] } {
  const depth = command.scope?.length ?? 0
  const before = (one: SimpleCommand): SimpleCommand | undefined => commands.slice(0, commands.indexOf(one)).findLast((other) => !isInside(other, one))
  const parts: SimpleCommand[] = []
  let first = command
  while (first.isBehindParenthesis === true) {
    let part = before(first)
    // One group may stand right behind another (`x=a(b)(c)`), with no part of the command between.
    for (let group = part?.scope?.[depth]; group !== undefined; group = part?.scope?.[depth]) {
      const inside = group
      part = commands[commands.findIndex(({ scope }) => scope?.[depth] === inside) - 1]
    }
    if (part === undefined || givesItsWords(part)) return { isPiped: false, parts }
    parts.push(part)
    first = part
  }
  return { isPiped: before(first)?.isPiped === true, parts }
}

type Given = { /** Null where there is no such file */ readonly text: string | null; /** Whether the text stands in the line, and not in a file */ readonly isInLine: boolean }
/**
 * What the command reads from its input, a file there being read as one that is named on the line, or the reason to refuse where the line does not show what it is. zsh gives a command all of its
 * inputs, one after the other, and a pipe is one of them, as is the one that `coproc` makes.
 */
function givenByInput({ commands, recording }: FolderContext, command: SimpleCommand, folder: string, variables: ReadonlyMap<string, string>): Given | string {
  const { inputs = [], heredocs = [] } = command
  const front = inFront(commands, command)
  const isCoprocess = [...front.parts.flatMap((part) => part.words), ...command.words.slice(0, command.words.length - unwrap(command.words).rest.length)].includes('coproc')
  if (front.isPiped || isPipedTo(commands, commands.indexOf(command)) || isCoprocess || inputs.length + heredocs.length === 0) return REASON_PIPE
  if (command.isInputCopied === true || front.parts.some((part) => part.isInputCopied === true || [...(part.inputs ?? []), ...(part.heredocs ?? [])].length > 0) || inputs.length + heredocs.length > 1) return REASON_INPUT
  const given = [...inputs, ...heredocs][0] as string
  if (command.isInputText === true || heredocs.length > 0) return MADE_BY_SHELL.test(given) ? REASON_INPUT : { text: given, isInLine: true }
  const name = filled(given, variables)
  if (isUnspelled(name)) return REASON_INPUT
  const source = recording(absolute(name, folder))
  return source === 'refused' ? REASON_UNREAD : { text: source === 'missing' ? null : source.text, isInLine: false }
}

/** The settings that the programs in front of the command give it, and those that the programs in front of a shell that the line runs give (the command may be run by it): the variables they set and those of the files they name. 'refused' where a file is not spelled, cannot be read or is read as a script. */
function frontSettings(context: FolderContext, command: SimpleCommand, folder: string): readonly Setting[] | 'refused' {
  const settings: Setting[] = []
  for (const source of context.commands.filter((one) => one === command || SHELLS.has(toolOf(unwrap(one.words).rest[0] ?? '')))) {
    const front = frontWordsOf(source.words)
    if (front.hasUnreadableFile) return 'refused'
    settings.push(...front.settings)
    for (const file of front.files) {
      if (isUnspelled(file)) return 'refused'
      const read = context.recording(absolute(file, folder))
      if (read === 'refused') return 'refused'
      if (read !== 'missing') settings.push(...variablesOfFile(read.text))
    }
  }
  return settings
}

const MOST_VARIANTS = 40

/** The variables to judge a command with: those of the line alone, and, where programs in front give settings, the line with them put in, whichever of them has the say: the line, the first or the last, or each value that one name is given. Null where there are too many. */
function variantsOf(base: ReadonlyMap<string, string>, settings: readonly Setting[]): readonly ReadonlyMap<string, string>[] | null {
  const all = new Map([...base, ...settings])
  const values = new Map<string, Set<string>>()
  for (const [name, value] of [...base, ...settings]) values.set(name, (values.get(name) ?? new Set()).add(value))
  const each = settings.filter(([name]) => (values.get(name) as Set<string>).size > 1).map((setting) => new Map([...all, setting]))
  const variants = [base, new Map([...base, ...[...settings].reverse()]), new Map([...settings, ...base]), ...each]
  const unique = [...new Map(variants.map((one) => [JSON.stringify([...one].sort()), one])).values()]
  return unique.length > MOST_VARIANTS ? null : unique
}

/** Puts the paths that the command gives when it runs in the folder among the lines to be judged; the reason to refuse where something cannot be read or is too much, or null. */
function reasonInFolder(context: FolderContext, command: SimpleCommand, options: Options, folder: string, judging: Judging): string | null {
  const sourced = context.commands.filter((one) => ['source', '.'].includes(toolOf(unwrap(one.words).rest[0] ?? '')) && isSettingsFile(unwrap(one.words).rest[1] ?? '')).length > 0 ? context.recording(resolve(folder, '.env')) : 'missing'
  if (sourced === 'refused') return REASON_UNREAD
  const settings = frontSettings(context, command, folder)
  if (settings === 'refused') return REASON_UNREAD
  const variants = variantsOf(sourced === 'missing' ? context.fromLine : new Map([...variablesOfFile(sourced.text), ...context.fromLine]), settings)
  if (variants === null) return REASON_UNREAD
  for (const here of variants) {
    const reason = reasonWithVariables(context, command, options, folder, judging, here)
    if (reason !== null) return reason
  }
  return null
}

/** Puts the paths that the command gives, with the variables it is given, among the lines to be judged. */
function reasonWithVariables(context: FolderContext, command: SimpleCommand, options: Options, folder: string, judging: Judging, here: ReadonlyMap<string, string>): string | null {
  const place = placeIn(folder, options, here, context.recording, judging)
  if (place === 'refused') return REASON_UNREAD
  const w: Walk = { known: judging.withKnown ? knownValues(folder) : new Map(), read: context.recording, softRead: context.read, project: place.project, variables: place.variables, seen: new Set(), soft: new Set(), lines: context.lines }
  const ofPods = (text: string): string => (options.kind === 'kube' ? withoutWebPaths(text) : text)
  for (const file of place.files.filter((one) => one !== '-')) {
    w.seen.add(file)
    const source = context.recording(file)
    if (source === 'refused') return REASON_UNREAD
    if (source !== 'missing' && walk(ofPods(source.text), dirname(file), 0, w, false, options.kind === 'bake' ? hintOfName(file) : 'none') === 'refused') return REASON_UNREAD
  }
  const handed = handedFolders(options, place, folder, here)
  if (handed === null) return REASON_UNREAD
  for (const one of handed) context.lines.add(asCopy(one))
  if (options.texts.some((text) => walk(text, folder, 0, w) === 'refused')) return REASON_UNREAD
  if (place.files.includes('-')) {
    const given = givenByInput(context, command, folder, here)
    if (typeof given === 'string') return given
    // The shell may put other lines in the place of a variable or a command of a text in the line, so such a text is judged as it is written.
    const isAsWritten = given.isInLine && /[$`]/.test(given.text ?? '')
    if (given.text !== null && walk(isAsWritten ? given.text : ofPods(given.text), folder, 0, w, false, options.kind === 'bake' ? 'sniff' : 'none') === 'refused') return REASON_UNREAD
  }
  return null
}

/** The variables that the programs themselves read. */
const OF_PROGRAMS = /^(?:COMPOSE_|DOCKER_|BUILDX_|BUILDKIT_|PODMAN_)/
/** The most times the judging is made again because a file that was read uses variables that were left out. */
const MOST_ROUNDS = 8

/** The reason a line that runs a compose command is refused for what its files of services name, or null. `judge` is the guard's judgement of a line of shell. */
export function composeReason(commands: readonly SimpleCommand[], foldersOf: ReadonlyMap<SimpleCommand, readonly (string | null)[]>, judge: (line: string) => string | null, read: Reader = readFromDisk, line = ''): string | null {
  const composed = commands.map((command, at) => ({ command, at, words: composeWords(command) })).flatMap(({ command, at, words }) => (words === null ? [] : [{ command, at, words, options: optionsOf(words) }])).filter(({ options }) => options.isReading)
  if (commands.some(givesVariablesByText) || setsVariablesByBuiltin(commands)) return REASON_VARIABLES
  if (composed.length === 0) return null
  const names = new Set<string>(['.env'])
  const readFolders = new Set<string>()
  const texts = new Map<string, string>()
  // Every text that is read is kept for the variables that it uses, also that of a file that is read only where it can be.
  const noting: Reader = (path) => {
    const source = read(path)
    if (source !== 'missing' && source !== 'refused') texts.set(path, source.text)
    return source
  }
  const recording: Reader = (path) => {
    names.add(basename(path))
    readFolders.add(dirname(path))
    return noting(path)
  }
  const builds = buildsReason(commands)
  if (builds !== null) return builds
  const lastOfLine = variablesOfLine(commands)
  const placesFor = new Map(composed.map(({ command, at }) => [command, placesOf(commands, at, foldersOf.get(command) ?? [null])] as const))
  const folders = [...new Set([...placesFor.values()].flat())]
  if (folders.includes(null) || isRunPerFolder(commands, composed.map(({ command }) => command))) return REASON_UNKNOWN_FOLDER
  if (folders.length > MOST_FOLDERS) return REASON_UNREAD
  const cwd = (folders[0] as string | undefined) ?? null
  const lines = new Set<string>()
  // The variables that the judging looks at are those of the programs, those that the line names and those that the files read use: a variable that none of them uses cannot change the answer, so
  // the ways it may stand are left out, and the judging is made again where a file that was read first uses more of them.
  // A text that stands in the line (a here-document, a here-string) is read as a file is, so the variables that it names count as well.
  const lineNames = new Set([...namesIn(commands.flatMap(({ words }) => words).join('\n')), ...namesInFiles(commands.flatMap(({ heredocs, inputs }) => [...(heredocs ?? []), ...(inputs ?? [])]).join('\n'))])
  let used: ReadonlySet<string> = new Set()
  const directCount = simpleCommands(line).length
  /** The states that each command may run in, weighing the variables of the programs and those that are given. */
  const plansWith = (weighed: ReadonlySet<string>) => {
    const isTaken = (name: string): boolean => OF_PROGRAMS.test(name) || weighed.has(name)
    return composed.map(({ command, at, options }) => ({ command, options, plan: statesFor(commands, at, line, directCount, isTaken, (name) => lineNames.has(name)) }))
  }
  for (let round = 0; ; round += 1) {
    const plans = plansWith(used)
    if (plans.some(({ plan }) => plan === null)) return REASON_VARIABLES
    for (const { command, options, plan } of plans) {
      for (const fromLine of (plan as Plan).states) {
        const context: FolderContext = { commands, fromLine, recording, read: noting, lines }
        for (const folder of (placesFor.get(command) ?? []) as readonly string[]) {
          checkTime()
          for (const judging of judgingsOf(options)) {
            const reason = reasonInFolder(context, command, options, folder, judging)
            if (reason !== null) return reason
          }
        }
      }
    }
    const grown = new Set([...used, ...namesInFiles([...texts.values()].join('\n'))])
    if (!plans.some(({ plan }) => (plan as Plan).hasLeftOut) || grown.size === used.size) break
    if (round >= MOST_ROUNDS) return REASON_UNREAD
    used = grown
  }
  names.delete('-')
  for (const name of [...DEFAULT_NAMES, ...OVERRIDE_NAMES]) names.add(name)
  for (const folder of folders as readonly string[]) readFolders.add(folder)
  const written = writesReason(commands, names, readFolders, folders as readonly string[], recording, cwd)
  if (written.reason !== null) return written.reason
  if (written.settings.length > 0) {
    // The program fills in the settings with the variables that it runs with, in any state that the line leaves them in.
    const plans = plansWith(namesInFiles(written.settings.join('\n')))
    if (plans.some(({ plan }) => plan === null)) return REASON_VARIABLES
    for (const variables of [lastOfLine, ...plans.flatMap(({ plan }) => (plan as Plan).states)]) {
      checkTime()
      for (const path of written.settings.flatMap((text) => scanCompose(text, variables).paths)) lines.add(asCopy(/^[/~$]/.test(path) ? path : resolve(cwd ?? '/', path)))
    }
  }
  return lines.size === 0 ? null : judge([...lines].join('\n'))
}

export { REASON_WRITES }
