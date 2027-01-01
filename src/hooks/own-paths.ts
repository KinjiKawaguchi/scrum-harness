import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { effective } from './command-reach.ts'
import { gitSubcommand } from './git-commands.ts'
import type { ShownCommand } from './shown-values.ts'
import { toolOf } from './tool-names.ts'

/**
 * Some programs read a path in a syntax of their own: a mark in front of it, or an option around it. Each such word is written here as the plain path of the file that the program reads or
 * writes through it, and a line with such a word is judged once more so written, by the same rules as a path written out. The line as it stands is judged as before. Each form follows the
 * program's own documentation.
 */

interface Place {
  /** The word in front of the one that is read */
  readonly before: string
  /** The top folders of the working trees that the line may stand in */
  readonly tops: () => readonly string[]
  /** Whether the program matches every name of the line in either case */
  readonly isAnyCase: boolean
}

/** The paths that a word stands for, or null where it has no syntax of the program. */
type Reader = (word: string, place: Place) => readonly string[] | null

const unique = (all: readonly string[]): readonly string[] => [...new Set(all)]

const plain = (...texts: readonly string[]): readonly string[] | null => {
  const left = texts.filter((text) => text !== '')
  return left.length === 0 ? null : left
}

/** What stands behind a mark. */
const behind = (mark: RegExp): Reader => (word) => {
  const found = mark.exec(word)
  return found === null ? null : plain(word.slice(found.index + found[0].length))
}

/** A name in either case, as a pattern. */
const inAnyCase = (text: string): string => text.replace(/[A-Za-z]/g, (letter) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`)

const LONG_MAGIC = /^:\(([^)]*)\)/
const SHORT_MAGIC = /^:([/!^]*):?/

/** A pathspec of git with magic in front: `:/x` and `:(top)x` start at the top of the working tree; `:x` also names a file of the index. An excluded one names nothing that is read: it is left out. */
export const gitPathspec: Reader = (word, { tops, isAnyCase }) => {
  if (!word.startsWith(':')) return null
  const long = LONG_MAGIC.exec(word)
  const found = long ?? SHORT_MAGIC.exec(word)
  if (found === null) return null
  const magic: readonly string[] = long === null ? [...(found[1] as string)] : (found[1] as string).split(',')
  if (['!', '^', 'exclude'].some((sign) => magic.includes(sign))) return []
  const named = word.slice(found[0].length)
  const rest = isAnyCase || magic.includes('icase') ? inAnyCase(named) : named
  const fromTop = tops().map((top) => join(top, rest))
  const isTop = magic.includes('/') || magic.includes('top')
  return isTop ? fromTop : [rest, ...(long === null && magic.length === 0 ? fromTop : [])]
}

const decoded = (text: string): string => text.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))

/** A `file:` URI of SQLite: `%HH` stands for a byte, and a query and a fragment are no part of the path. */
const sqliteUri: Reader = (word) => {
  const uri = /^file:(?:\/\/(?:localhost)?(?=\/))?([^?#]*)/.exec(word)
  return uri === null ? null : plain(decoded(uri[1] as string))
}

/** The quotes and backslashes that socat takes out of an address. */
const unquoted = (text: string): string => text.replace(/["'\\]/g, '')

/**
 * The files of one address of socat: the path behind a type that opens one, or a path with a `/` in front of the first `:` or `,`, and the value of each option (`cert=`, `key=`,
 * `link=` and the like).
 */
function filesOfAddress(address: string, isAlone: boolean): readonly string[] {
  const [head = '', ...options] = address.split(',')
  const typed = /^(?:open|gopen|creat|create|file):(.*)$/is.exec(head)?.[1]
  const bare = /^[^:]*\//.test(head) && (options.length > 0 || !isAlone) ? head : undefined
  const values = options.flatMap((option) => (option.includes('=') ? [option.slice(option.indexOf('=') + 1)] : []))
  return [typed ?? bare ?? '', ...values].map(unquoted)
}

const socatAddress: Reader = (word) => {
  const addresses = word.split('!!')
  return plain(...addresses.flatMap((address) => filesOfAddress(address, addresses.length === 1)))
}

const PROTOCOL = /^(?:(?:[a-z0-9]+\+)?(?:file|concatf?|cache|async|crypto)[:+]|subfile,.*?,,:)/

/** An input or output of ffmpeg with protocols in front, one inside another; `concat:` puts several in one word. */
const ffmpegUrl: Reader = (word) => {
  if (!PROTOCOL.test(word)) return null
  const bare = (part: string): string => (PROTOCOL.test(part) ? bare(part.replace(PROTOCOL, '')) : part)
  return plain(...bare(word).split('|').map(bare))
}

/** A remote of rclone that is made in the word itself (`:backend,key=value:path`, `name,key=value:path`): its path, and each value, which may be a path too. */
const rcloneRemote: Reader = (word) => {
  const found = /^(:[A-Za-z0-9_-]+|[A-Za-z0-9_-]+(?=,))((?:,[A-Za-z0-9_]+(?:=(?:"[^"]*"|'[^']*'|[^,:"']*))?)*):(.*)$/s.exec(word)
  if (found === null) return null
  const [, , options = '', path = ''] = found
  const values = [...options.matchAll(/=("[^"]*"|'[^']*'|[^,]*)/g)].map(([, value]) => unquoted(value as string))
  return plain(path, ...values.flatMap((value) => [value, join(value, path)]))
}

const javaAgent: Reader = (word) => {
  const found = /^-(?:javaagent|agentpath|Xbootclasspath(?:\/[ap])?):([^=]*)/.exec(word)
  return found === null ? null : plain(...(found[1] as string).split(':'))
}

/** Every `file://` of a value: the shorthand of a command of aws can hold several. */
const fileScheme: Reader = (word) => plain(...[...word.matchAll(/(?:^|[=,])fileb?:\/\/([^,]*)/g)].map(([, path]) => path as string))

/** A value of gcloud that is a list of `key=value`, cut at commas, or at the text that `^…^` in front of it gives; a value may be a `file://` too. */
const gcloudValue: Reader = (word, place) => {
  const value = word.replace(/^--?[\w-]+=/, '')
  const [, delimiter = ',', items = value] = /^\^([^^]+)\^(.*)$/s.exec(value) ?? []
  const named = items.split(delimiter).flatMap((item) => (item.includes('=') ? [item.slice(item.indexOf('=') + 1)] : []))
  return plain(...named, ...(fileScheme(word, place) ?? []))
}

/** The options of ssh that name a file it reads. */
const READ_BY_SSH = /^(?:-[A-Za-z0-9]*o)?(?:IdentityFile|CertificateFile|IdentityAgent|UserKnownHostsFile|GlobalKnownHostsFile|RevokedHostKeys)\b/i

/** An option whose value ssh fills the signs in (`-i`, `-o`, `-S`, `-L`, `-R`), alone or last in a group of letters, so that the next word is its value; or one that holds its value. */
const VALUE_NEXT = /^-[A-Za-z0-9]*[ioSLR]$/
const VALUE_HERE = /^-[A-Za-z0-9]*?[ioSLR]./
/** Letters that take no value, in front of `-i` with its value in the same word: that word is written as `-i` with the value. */
const FLAGS_BEFORE_IDENTITY = /^-[346AaBCfGgKkMNnOpqRrsTtVvXxYy]+i(?=.)/

/** `%d` of ssh is the home folder; what else stands behind `%` in the name of a file that it reads (a user, a host) can be any part of a name. ssh fills these in the values of its options. */
const sshTokens: Reader = (word, { before }) => {
  const isFile = /^-[A-Za-z0-9]*i$/.test(before) || /^-[A-Za-z0-9]*?i./.test(word) || READ_BY_SSH.test(word)
  if (!isFile && !VALUE_NEXT.test(before) && !VALUE_HERE.test(word)) return null
  const text = word.replace(FLAGS_BEFORE_IDENTITY, '-i').replace(/%(.)/g, (written, sign: string) => (sign === 'd' ? homedir() : isFile ? '*' : written))
  return text === word ? null : [text]
}

/** An option of ssh that takes the next word: its letter ends the group, and no letter in front of it takes a value. */
const TAKES_NEXT = /^-[^-BbcDEeFIiJLlmOoPpQRSWw]*[BbcDEeFIiJLlmOoPpQRSWw]$/

/** Where the command for the other host starts: at the second word that is no option and no value of one. The first is the host, and options may stand behind it too. */
function commandForHost(words: readonly string[], from: number): number {
  let isHostRead = false
  for (let at = from + 1; at < words.length; at += 1) {
    const word = words[at] as string
    if (TAKES_NEXT.test(word)) at += 1
    else if (!word.startsWith('-')) {
      if (isHostRead) return at
      isHostRead = true
    }
  }
  return words.length
}

/** A URI of scp or sftp, as the `host:path` that it stands for; `%HH` stands for a byte in it. */
const copyUri: Reader = (word, place) => {
  const uri = /^(?:scp|sftp):\/\/([^/]*)\/(.*)$/s.exec(word)
  return uri === null ? sshTokens(word, place) : plain(`${(uri[1] as string).replace(/:\d+$/, '')}:${decoded(uri[2] as string)}`)
}

const packageSpec = behind(/(?:^|@)(?:file|link|portal):/)
const imageFormat = behind(/^[A-Za-z][A-Za-z0-9-]*:(?!\/\/)/)

const READERS: ReadonlyMap<string, Reader> = new Map<string, Reader>([
  ['git', gitPathspec],
  ['aws', fileScheme],
  ['gsutil', fileScheme],
  ['openssl', behind(/(?:^|=)file:/)],
  ['sqlite3', sqliteUri],
  ['socat', socatAddress],
  ['rclone', rcloneRemote],
  ['java', javaAgent],
  ['gcloud', gcloudValue],
  ['ssh', sshTokens],
  ['scp', copyUri],
  ['sftp', copyUri],
  ...['ffmpeg', 'ffprobe', 'ffplay'].map((name): [string, Reader] => [name, ffmpegUrl]),
  ...['magick', 'convert', 'identify', 'mogrify', 'compare', 'composite', 'montage', 'stream', 'gm'].map((name): [string, Reader] => [name, imageFormat]),
  ...['npm', 'npx', 'pnpm', 'yarn', 'bun'].map((name): [string, Reader] => [name, packageSpec]),
])

const FOLDER_WORDS = new Set(['cd', 'pushd', '-C', '--work-tree'])
/** The options of `cd` and `pushd` that stand in front of the folder. */
const MOVE_OPTION = /^-(?:[LPqse@]+|-)?$/
const WORK_TREE = /^(?:--work-tree=|GIT_WORK_TREE=|core\.worktree=)(.+)$/s
const MOST_PLACES = 32

const fromHome = (path: string): string => path.replace(/^~(?=\/|$)/, () => homedir())

function topOf(folder: string): string {
  for (let dir = folder; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir
    if (dirname(dir) === dir) return folder
  }
}

/** The folder as the disk has it, which is where git looks up from when a link leads to it. */
function realOf(folder: string): string {
  try {
    return realpathSync(folder)
  } catch {
    return folder
  }
}

/**
 * Where a pathspec may start: the top of the working tree of each folder of the line, as written and as the disk has it; each work tree that the line gives; and each folder itself,
 * which is the top where the line gives git its folder (`--git-dir`). A folder that the line names is looked for from each one before it; past the most that are kept, the folder of the
 * line and the newest ones stay.
 */
function topsOf(commands: readonly ShownCommand[], cwd: string): readonly string[] {
  let places: readonly string[] = [cwd]
  const given: string[] = []
  for (const { words } of commands) {
    for (const [index, word] of words.entries()) {
      const tree = WORK_TREE.exec(word)?.[1]
      if (tree !== undefined) given.push(...places.map((at) => resolve(at, fromHome(tree))))
      const next = words.slice(index + 1).find((one) => !MOVE_OPTION.test(one))
      if (!FOLDER_WORDS.has(word) || next === undefined) continue
      places = unique([cwd, ...places.map((at) => resolve(at, fromHome(next))), ...places]).slice(0, MOST_PLACES)
    }
  }
  return unique([...given, ...places, ...places.map(topOf), ...places.map(realOf).map(topOf)])
}

/** `zip -R` walks the folder it runs in for the names that a pattern matches: as `zip -r` of that folder. A long name of an option may be cut short. */
const walksHere = (words: readonly string[]): boolean => words.some((word) => /^-[A-Za-z]*R[A-Za-z]*$/.test(word) || word.startsWith('--recurse-p'))

/** `terraform -chdir=DIR` starts in DIR: the words behind it that may be paths, read from there. */
function changedFolder(words: readonly string[]): readonly string[] | null {
  const at = words.findIndex((word) => /^-chdir=[^$`]+$/.test(word))
  if (at === -1) return null
  const folder = fromHome((words[at] as string).slice('-chdir='.length))
  const inside = (word: string): string => {
    const [, option = '', value = word] = /^(-[^=]*=)([\s\S]*)$/.exec(word) ?? []
    return value === '' || /^[-/~$]/.test(value) ? word : `${option}${join(folder, value)}`
  }
  return words.map((word, index) => (index > at ? inside(word) : word))
}

/** Whether git is told to match every name in either case. */
const matchesAnyCase = (words: readonly string[]): boolean => words.some((word) => word === '--icase-pathspecs' || /^GIT_ICASE_PATHSPECS=(?!0|false)/.test(word))

/** A name of git without magic, matched in either case: each one behind the subcommand. */
function anyCaseName(command: ShownCommand, from: number): Reader {
  const names = new Set(command.words.slice(startOfNames(command, from)))
  return (word) => (names.has(word) && !/^[-:/]/.test(word) ? [inAnyCase(word)] : null)
}

/** The words behind the subcommand of git, by their place in the command. */
const startOfNames = (command: ShownCommand, from: number): number => command.words.length - (gitSubcommand(command.words.slice(from + 1))?.after.length ?? 0)

/** Whether a command excludes a name and gives git no other one: git then takes all of the folder but those. Only the reader of git leaves a word out. */
const takesAllBut = (command: ShownCommand, from: number, read: readonly (readonly string[] | null)[]): boolean =>
  read.some((paths) => paths?.length === 0) && command.words.every((word, at) => at < startOfNames(command, from) || word.startsWith('-') || read[at]?.length === 0)

/** The command with each word behind the program's name, up to `end`, that the reader takes for a path of its own syntax written as the plain path. */
function withRead(command: ShownCommand, from: number, end: number, reader: Reader, tops: () => readonly string[], isAnyCase: boolean): ShownCommand {
  const read = command.words.map((word, at) => (at > from && at < end ? reader(word, { before: command.words[at - 1] as string, tops, isAnyCase }) : null))
  if (read.every((paths) => paths === null)) return command
  const all = command.words.flatMap((word, at) => {
    const isExpanding = command.expanding?.includes(at) === true
    return (read[at] ?? [word]).map((text) => ({ text, isExpanding }))
  })
  return { ...command, words: [...all.map(({ text }) => text), ...(takesAllBut(command, from, read) ? ['.'] : [])], expanding: all.flatMap(({ isExpanding }, at) => (isExpanding ? [at] : [])) }
}

/** The command with the words of its program's own syntax written as plain paths, or the command itself where it has none. */
function ownPathsWritten(command: ShownCommand, tops: () => readonly string[]): ShownCommand {
  const run = effective(command.words)
  const name = toolOf(run[0] ?? '')
  const from = command.words.length - run.length
  if (name === 'zip') return walksHere(run) ? { ...command, words: [...command.words, '.'] } : command
  if (name === 'terraform' || name === 'tofu') {
    const words = changedFolder(command.words)
    return words === null ? command : { ...command, words }
  }
  const reader = READERS.get(name)
  if (reader === undefined) return command
  if (name !== 'git' || !matchesAnyCase(command.words)) return withRead(command, from, name === 'ssh' ? commandForHost(command.words, from) : command.words.length, reader, tops, false)
  const named = anyCaseName(command, from)
  return withRead(command, from, command.words.length, (word, place) => reader(word, place) ?? named(word, place), tops, true)
}

/** The reason that the line gives as it stands, and, where a program of it reads a path in its own syntax, with that path written out. */
export function inOwnPaths(commands: readonly ShownCommand[], cwd: string | null, reasonOf: (commands: readonly ShownCommand[]) => string | null): string | null {
  const reason = reasonOf(commands)
  if (reason !== null) return reason
  let found: readonly string[] | null = null
  const tops = (): readonly string[] => (found ??= topsOf(commands, cwd ?? process.cwd()))
  const written = commands.map((command) => ownPathsWritten(command, tops))
  return written.every((command, at) => command === commands[at]) ? null : reasonOf(written)
}
