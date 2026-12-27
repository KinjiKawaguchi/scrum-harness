import { readdirSync, statSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { isInterpreter, unwrap } from './command-reach.ts'
import { composeWords } from './compose-options.ts'
import type { Reader } from './compose-files.ts'
import type { SimpleCommand } from './shell-words.ts'
import { bracesExpanded } from './spelled-names.ts'
import { toolOf } from './tool-names.ts'

/** The files of services that a line writes before a command of it reads them: the guard judges the line before any of it has run, so what it reads is not what the file will hold. */

/** The programs that write a file among the words they are given, and those that write the last one only and read the others. */
const WRITERS = new Set(['tee', 'sed', 'dd', 'curl', 'wget', 'touch', 'truncate', 'patch', 'ed', 'ex'])
const WRITE_THE_LAST = new Set(['cp', 'mv', 'install', 'ln', 'rsync'])
/** The programs that put into a file what they are given as words or as input. */
const SHOWS_ITS_TEXT = new Set(['echo', 'printf', 'cat', 'tee', 'sed', 'touch', ':', 'true'])

export const REASON_BUILDS = 'a line that makes, unpacks or changes what a command of it reads, or builds the name of the file it reads, cannot be judged before it runs: do that in a command of its own first'
export const REASON_WRITES = 'it writes a file of services in the same line as a command that reads it: write the file in a command of its own first'

export type Written = { readonly reason: string | null; /** The text that is put into `.env` where the line shows it. */ readonly settings: readonly string[] }

/** Whether the word names a folder: the working folder, one that ends in a slash, or one that is there. */
function isFolder(word: string, cwd: string | null): boolean {
  if (['.', '..', './', '$PWD', '${PWD}'].includes(word) || word.endsWith('/')) return true
  try {
    return statSync(resolve(cwd ?? '/', word)).isDirectory()
  } catch {
    return false
  }
}

const programOf = (command: SimpleCommand): string => toolOf(unwrap(command.words).rest[0] ?? '')

const NOT_SPELLED = /[$*?`[{]/

/** The regular expression for the last part of a pattern of the shell, or null where it cannot be told. */
function patternOf(last: string): RegExp | null {
  let source = ''
  for (let at = 0; at < last.length; at += 1) {
    const char = last[at] as string
    if (char === '*') source += '.*'
    else if (char === '?') source += '.'
    else if (char === '[') {
      const end = last.indexOf(']', at + 2)
      if (end < 0) source += '\\['
      else {
        const body = last.slice(at + 1, end)
        source += `[${/^[!^]/.test(body) ? '^' + body.slice(1) : body}]`.replace(/\\/g, '\\\\')
        at = end
      }
    } else source += char.replace(/[.+^$(){}|\\]/g, '\\$&')
  }
  try {
    return new RegExp(`^${source}$`)
  } catch {
    return null
  }
}

/** Whether a word, a pattern or a name made by the shell, may stand for one of the names: the last part of a pattern is looked at, after the braces are opened, and a name made by a variable or a command may stand for any. */
export function mayNameOne(word: string, names: ReadonlySet<string>): boolean {
  if (/[$`]/.test(word)) return true
  return bracesExpanded(word).some((one) => {
    const last = one.replace(/\/+$/, '').split('/').at(-1) ?? ''
    if (!/[*?[]/.test(last)) return names.has(last) || last === '.' || last === '..'
    const pattern = patternOf(last)
    return pattern === null || [...names].some((name) => pattern.test(name))
  })
}

/** The files that a command writes, and the folder that it copies into, with what it copies. */
function targetsOf(command: SimpleCommand, cwd: string | null): { readonly files: readonly string[]; readonly into: { readonly folder: string; readonly sources: readonly string[] } | null } {
  const program = programOf(command)
  const rest = unwrap(command.words).rest.slice(1).filter((word) => !word.startsWith('-') || WRITERS.has(program))
  const last = rest.at(-1)
  if (WRITE_THE_LAST.has(program) && last !== undefined) {
    return isFolder(last, cwd) ? { files: [...command.redirects], into: { folder: last, sources: rest.slice(0, -1) } } : { files: [...command.redirects, last], into: null }
  }
  return { files: [...command.redirects, ...(WRITERS.has(program) ? rest.map((word) => word.replace(/^of=/, '')) : [])], into: null }
}

/** The text that the command puts into a file where the line shows it: its words, the bodies of its here-documents, the files it reads. Null where the line does not show it. */
function textOf(commands: readonly SimpleCommand[], at: number, read: Reader, cwd: string | null): readonly string[] | null {
  const command = commands[at] as SimpleCommand
  if (!SHOWS_ITS_TEXT.has(programOf(command)) && !WRITE_THE_LAST.has(programOf(command))) return null
  // What the command before a pipe says goes into the file too.
  const before = at > 0 ? (commands[at - 1] as SimpleCommand) : undefined
  const piped = before?.isPiped === true ? (['echo', 'printf', 'cat'].includes(programOf(before)) ? textOf(commands, at - 1, read, cwd) : null) : []
  if (piped === null) return null
  const files = [...unwrap(command.words).rest.slice(1), ...(command.inputs ?? [])]
  const texts = [...piped, ...unwrap(command.words).rest, ...(command.heredocs ?? [])]
  for (const word of files) {
    const source = read(resolve(cwd ?? '/', word))
    if (source === 'refused') return null
    // A here-string is an input whose name is its text.
    texts.push(source === 'missing' ? word : source.text)
  }
  return texts
}

/** The reason a line is refused for what it writes, or null; and the text that it puts into `.env` for the paths in it to be judged. `readFolders` are the folders that the files of services are looked for or read in. */
export function writesReason(commands: readonly SimpleCommand[], names: ReadonlySet<string>, readFolders: ReadonlySet<string>, folders: readonly string[], read: Reader, cwd: string | null): Written {
  const settings: string[] = []
  const isRead = (folder: string): boolean => NOT_SPELLED.test(folder) || folders.some((one) => readFolders.has(resolve(one, folder)))
  for (const [at, command] of commands.entries()) {
    if (composeWords(command) !== null || isOwnCopy(command)) continue
    const { files, into } = targetsOf(command, cwd)
    const isBrought = into !== null && isRead(into.folder) && into.sources.some((word) => names.has(basename(word.replace(/\/+$/, ''))) || (NOT_SPELLED.test(word) && mayNameOne(word, names)) || (isFolder(word, cwd) && folders.some((one) => holdsAName(resolve(one, word), names))))
    if (isBrought || files.some((file) => names.has(basename(file)) && basename(file) !== '.env' && isRead(dirname(file)))) return { reason: REASON_WRITES, settings }
    if (!files.some((file) => basename(file) === '.env')) continue
    const texts = textOf(commands, at, read, cwd)
    if (texts === null || texts.some((text) => text.includes('COMPOSE_FILE'))) return { reason: REASON_WRITES, settings }
    settings.push(...texts)
  }
  return { reason: null, settings }
}

/** Whether a command is the copy of a path to itself that the guard reads a mount as: it writes nothing. */
export const isOwnCopy = ({ words }: SimpleCommand): boolean => words.length === 4 && words[0] === 'rsync' && words[1] === '-a' && words[2] === words[3]

/** The subcommands of `git` that put in what the line gives it or what is not in the repository yet (what is committed there is left to its review). */
const GIT_CHANGES = new Set(['apply', 'am', 'clone'])
const MAKES_FOLDERS = new Set(['cp', 'mv', 'rsync', 'install', 'ln', 'mkdir', 'tar', 'bsdtar', 'unzip', 'ditto'])
const READS_A_FILE_OF_ITS_OWN = new Set(['source', '.', 'eval'])
/** The programs that set a variable from what they are given. */
const SETS_VARIABLES = new Set(['read', 'mapfile', 'readarray', 'declare', 'typeset', 'local', 'let', 'printf'])
const isPlainSetting = (word: string): boolean => /^(?:export\s+)?COMPOSE_\w*=/.test(word)

/** The subcommand of `git`: the first word that is no option, past the values of `-C` and `-c`. */
function gitSubcommand(rest: readonly string[]): string {
  for (let at = 1; at < rest.length; at += 1) {
    const word = rest[at] as string
    if (word === '-C' || word === '-c' || word === '--git-dir' || word === '--work-tree') at += 1
    else if (!word.startsWith('-')) return word
  }
  return ''
}

/** Whether a `tar` or `7z` command takes files out of an archive. */
function unpacks(program: string, rest: readonly string[]): boolean {
  if (program === 'tar' || program === 'bsdtar') return rest.slice(1).some((word, at) => (word.length > 2 && ('--extract'.startsWith(word) || '--get'.startsWith(word))) || /^-[a-zA-Z]*x/.test(word) || (at === 0 && /^[a-zA-Z]*x[a-zA-Z]*$/.test(word)))
  if (program === '7z' || program === '7za') return ['x', 'e'].includes(rest[1] ?? '')
  if (program === 'unzip') return !rest.slice(1).some((word) => /^-(?!d)[a-zA-Z]*[ltpZ]/.test(word))
  if (program === 'ditto') return rest.slice(1).some((word) => /^-[a-zA-Z]*x/.test(word))
  if (program === 'gunzip' || program === 'gzip' || program === 'bunzip2' || program === 'unxz') return rest.slice(1).some((word) => /(^|\/)(\.env|[^/]*\.ya?ml)(\.gz|\.bz2|\.xz)?$/.test(word) && /\.(gz|bz2|xz)$/.test(word))
  return program === 'patch'
}

/** Whether the line makes, unpacks or changes what a compose command of it reads, or builds the name of it, in a way that the text does not show. */
export function buildsReason(commands: readonly SimpleCommand[]): string | null {
  const operands = new Set<string>()
  for (const command of commands) {
    const rest = unwrap(command.words).rest
    if (MAKES_FOLDERS.has(toolOf(rest[0] ?? ''))) for (const word of rest.slice(1)) operands.add(word.replace(/\/+$/, ''))
  }
  for (const command of commands) {
    if (composeWords(command) !== null || isOwnCopy(command)) continue
    const rest = unwrap(command.words).rest
    const program = toolOf(rest[0] ?? '')
    if (unpacks(program, rest) || (program === 'git' && GIT_CHANGES.has(gitSubcommand(rest)))) return REASON_BUILDS
    if (READS_A_FILE_OF_ITS_OWN.has(program) && !(program !== 'eval' && isSettingsFile(rest[1] ?? ''))) return REASON_BUILDS
    if (SETS_VARIABLES.has(program) && rest.slice(1).some((word) => word.includes('COMPOSE_') && !isPlainSetting(word))) return REASON_BUILDS
    if (command.words.some((word, index) => /\$\{COMPOSE_\w*:?=/.test(word) || /^COMPOSE_\w*(\+=|\[)/.test(word) || (/^COMPOSE_\w+$/.test(word) && ['for', 'select'].includes(command.words[index - 1] ?? '')))) return REASON_BUILDS
    if (['cd', 'pushd', 'chdir'].includes(program) && rest.slice(1).some((word) => operands.has(word.replace(/\/+$/, '')))) return REASON_BUILDS
    if (isInterpreter(program) && rest.slice(1).some((word) => /compose|\.env|COMPOSE_/.test(word))) return REASON_BUILDS
  }
  return null
}

/** Whether the word names the file of settings of the folder, which the program reads too. */
export const isSettingsFile = (word: string): boolean => word === '.env' || word === './.env'

/** Whether a folder holds, up to a few levels down, a file that is read as a file of services or of settings. */
export function holdsAName(folder: string, names: ReadonlySet<string>): boolean {
  let seen = 0
  const look = (path: string, depth: number): boolean => {
    let entries: readonly { readonly name: string; readonly isDirectory: () => boolean }[]
    try {
      entries = readdirSync(path, { withFileTypes: true })
    } catch {
      return false
    }
    for (const entry of entries) {
      seen += 1
      if (seen > 2000 || names.has(entry.name)) return true
      if (entry.isDirectory() && depth < 3 && look(resolve(path, entry.name), depth + 1)) return true
    }
    return false
  }
  return look(folder, 0)
}
