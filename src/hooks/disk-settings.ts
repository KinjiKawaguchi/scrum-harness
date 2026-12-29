import { homedir, userInfo } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { unwrap } from './command-reach.ts'
import { readFromDisk, type Reader } from './compose-files.ts'
import { READERS, type DiskReader, type Env, type Named } from './disk-places.ts'
import { quoted } from './handed-paths.ts'
import { checkTime } from './judging-time.ts'
import type { SimpleCommand } from './shell-words.ts'
import { bracesExpanded, MOST_WORDS } from './spelled-names.ts'
import { toolOf } from './tool-names.ts'

/**
 * The files of settings on this machine that the download tools read. The command is judged once more with the options that they give, as if those stood in the line.
 * What a line writes into such a file itself is read with the line.
 */

/** The most files that one command reads because another file names them, and the deepest chain of them. */
const MOST_INCLUDED = 32
const MOST_DEPTH = 5
/** The most values of one variable that are weighed; beyond them it counts as one that the line does not show. */
const MOST_VALUES = 16

/** The home folder at the start of a name, as a line writes it. */
const AT_HOME = /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/

/** The variables that the words set, each with its values in their order. What is added to a value is not shown. */
function assignedIn(words: readonly string[], home: string): ReadonlyMap<string, readonly Named[]> {
  const set = new Map<string, readonly Named[]>()
  for (const word of words) {
    const [, name = '', isAdded = '', value = ''] = /^([A-Z_][A-Z0-9_]*)(\+?)=(.*)$/s.exec(word) ?? []
    if (name === '') continue
    const shown = value.replace(AT_HOME, () => home)
    set.set(name, [...(set.get(name) ?? []), isAdded !== '' || /[$`]/.test(shown) ? null : shown])
  }
  return set
}

/** The variables that a command of the shell sets to a text that the line does not show. */
function setUnshown({ words }: SimpleCommand): readonly string[] {
  const [name, ...rest] = unwrap(words).rest
  if (name === 'read') return rest.filter((word) => !word.startsWith('-'))
  return name === 'printf' && rest[0] === '-v' ? rest.slice(1, 2) : []
}

/**
 * The values that a variable may have for a command. One set in front of the command itself counts alone. Of all that the rest of the line sets, any may count, and so may the value of the session:
 * whether an assignment reaches this command is not known.
 */
function envOfLine(commands: readonly SimpleCommand[], command: SimpleCommand, environment: NodeJS.ProcessEnv): Env {
  const home = environment.HOME ?? homedir()
  const own = assignedIn(command.words.slice(0, command.words.length - unwrap(command.words).rest.length), home)
  const others = assignedIn(commands.flatMap((one) => (one === command ? [] : one.words)), home)
  const unshown = new Set(commands.flatMap(setUnshown))
  return (name) => {
    const alone = own.get(name)
    if (alone !== undefined) return alone.slice(-1)
    const ofSession = name === 'HOME' ? home : environment[name]
    const all = [...new Set([...(unshown.has(name) ? [null] : []), ...(others.get(name) ?? []), ...(ofSession === undefined ? [] : [ofSession])])]
    return all.length > MOST_VALUES ? [...all.slice(0, MOST_VALUES), null] : all
  }
}

/** The paths that a name may stand for, from the folders that it may be read from; null where the line does not show it. */
function pathsOf(file: Named, bases: readonly string[], homes: readonly Named[]): readonly Named[] {
  if (file === null) return [null]
  const made = bracesExpanded(file)
  if (made.length >= MOST_WORDS) return [null]
  // Braces in quotes are letters of the name, so the name as it is written is looked for as well.
  return [...new Set([file, ...made])].flatMap((name) => pathsOfName(name, bases, homes))
}

function pathsOfName(file: string, bases: readonly string[], homes: readonly Named[]): readonly Named[] {
  const written = AT_HOME.exec(file)?.[0]
  const behind = file.slice(written?.length ?? 0)
  if (/[$`*?[]/.test(behind)) return [null]
  if (written !== undefined) return homes.map((home) => (home === null ? null : join(home, behind)))
  return isAbsolute(file) ? [file] : bases.map((base) => resolve(base, file))
}

/** The names of what a command has on an input or a pipe: no file of the disk, and read with the line. */
const OF_THE_INPUT = /^(?:-|\(\)|\/dev\/stdin|\/dev\/fd\/.*|\/proc\/[^/]+\/fd\/.*)$/

type Found = { readonly texts: readonly string[]; readonly isRefused: boolean }

/** The texts of the files that are named, and of those that they name in turn, each file once. Beyond the limits the rest counts as files that cannot be read. */
function textsOf(reader: DiskReader, files: readonly Named[], folder: string, homes: readonly Named[], read: Reader): Found {
  const texts: string[] = []
  const seen = new Set<string>()
  let isRefused = false
  let wave: readonly (readonly [Named, readonly string[]])[] = files.map((file) => [file, [folder]])
  let included = 0
  for (let depth = 0; depth <= MOST_DEPTH && wave.length > 0; depth += 1) {
    const next: (readonly [Named, readonly string[]])[] = []
    for (const [file, bases] of wave) {
      for (const path of pathsOf(file, bases, homes)) {
        checkTime()
        if (path === null) isRefused = true
        if (path === null || seen.has(path)) continue
        seen.add(path)
        const source = read(path)
        if (source === 'refused') isRefused = true
        if (typeof source === 'string') continue
        texts.push(source.text)
        // A name in a file is read from the folder of the command, or from that of the file.
        next.push(...(reader.included?.(source.text) ?? []).map((name) => [name, [folder, dirname(path)]] as const))
      }
    }
    included += next.length
    const isBeyond = included > MOST_INCLUDED || (depth === MOST_DEPTH && next.length > 0)
    if (isBeyond) isRefused = true
    wave = isBeyond ? [] : next
  }
  return { texts, isRefused }
}

/** The home folder that the account has, which is not that of `HOME`; null where the system names none. */
function homeOfAccount(): string | null {
  try {
    return userInfo().homedir
  } catch {
    return null
  }
}

/** What the guard says of a command that gets another answer with the options of its files of settings. */
const BY_SETTINGS = ' (by a file of settings that the tool reads: name the output in the line, or keep the tool from the file)'

/** Each file is read once and each command judged once for a line: one with many calls of a tool has the same ones over and over. */
function once<T>(of: (key: string) => T): (key: string) => T {
  const known = new Map<string, T>()
  return (key) => (known.has(key) ? (known.get(key) as T) : (known.set(key, of(key)).get(key) as T))
}

/** The options that the files of a command add to it, once for each way to read them. */
function optionsOfFiles(reader: DiskReader, words: readonly string[], { texts, isRefused }: Found, commands: readonly SimpleCommand[]): readonly (readonly string[])[] {
  // What the words give without the files is judged with the line already.
  const bare = new Set(reader.options(words, [], commands).map((options) => JSON.stringify(options)))
  const ofFiles = texts.length === 0 ? [] : reader.options(words, texts, commands).filter((options) => !bare.has(JSON.stringify(options)))
  return [...ofFiles, ...(isRefused && reader.unread !== undefined ? [reader.unread] : [])].filter((options) => options.length > 0)
}

export function diskSettingsReason(
  commands: readonly SimpleCommand[],
  foldersOf: ReadonlyMap<SimpleCommand, readonly (string | null)[]>,
  judge: (line: string, folder: string) => string | null,
  read: Reader = readFromDisk,
  environment: NodeJS.ProcessEnv = process.env,
  account: string | null = homeOfAccount(),
): string | null {
  const readOnce = once(read)
  // The key holds the folder and the line, with the sign between them that neither has.
  const judgeOnce = once((key) => judge(key.slice(key.indexOf('\0') + 1), key.slice(0, key.indexOf('\0'))))
  for (const command of commands) {
    const words = unwrap(command.words).rest
    const reader = READERS.get(toolOf(words[0] ?? ''))
    if (reader === undefined) continue
    const env = envOfLine(commands, command, environment)
    const files = reader.files(words.slice(1), env, account).filter((file) => file === null || !OF_THE_INPUT.test(file))
    // The shell puts its own home where a word says `$HOME`, which one in front of the command does not change.
    const homes = [...new Set([...env('HOME'), environment.HOME ?? homedir()])]
    for (const folder of new Set(foldersOf.get(command) ?? [])) {
      if (folder === null) continue
      const found = textsOf(reader, files, folder, homes, readOnce)
      for (const options of optionsOfFiles(reader, words.slice(1), found, commands)) {
        const reason = judgeOnce(`${folder}\0${[...words, ...options].map(quoted).join(' ')}`)
        if (reason !== null) return `${reason}${BY_SETTINGS}`
      }
    }
  }
  return null
}
