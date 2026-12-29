import { unwrap } from './command-reach.ts'
import { BUILDX_PROGRAMS, CONTAINER_PROGRAMS, GLOBAL_LETTERS, givenOf, kindOf, type Kind } from './compose-kinds.ts'
import { optionOf } from './compose-words.ts'
import { interpolated } from './compose-yaml.ts'
import type { SimpleCommand } from './shell-words.ts'
import { toolOf } from './tool-names.ts'

/** What a command line of a container program's `compose` tells about the files that it reads: the options, the variables of the line, and the file of settings. */

/** The subcommands that start, build or print what the files describe: the others read no file of services. */
const READING = new Set(['up', 'run', 'scale', 'create', 'start', 'restart', 'build', 'config', 'convert', 'watch', 'alpha', 'publish', 'bridge', 'deploy', 'bake'])
/** The options in front of the subcommand that take the next word as their value. */
const VALUED = new Set(['-f', '--file', '-p', '--project-name', '--profile', '--project-directory', '--workdir', '--env-file', '--ansi', '--parallel', '--progress', '-c', '--context', '-H', '--host', '--log-level', '--compatibility-mode', '--tlscacert', '--tlscert', '--tlskey'])

/** The letters of the options of `compose` and of a stack that take a value. */
const LETTERS = 'fpcH'

/** The options in front of the subcommand of `docker` that take the next word as their value. */
const DOCKER_VALUED = new Set(['--config', '-H', '--host', '-c', '--context', '-l', '--log-level', '--tlscacert', '--tlscert', '--tlskey'])

/** The place of the word after the subcommand `compose` or `stack` of a container program, or -1 where the words are no such command. */
function afterSubcommand(rest: readonly string[]): number {
  for (let at = 1; at < rest.length; at += 1) {
    const word = rest[at] as string
    const { name, value } = optionOf(word, GLOBAL_LETTERS)
    if (DOCKER_VALUED.has(name) && value === null) at += 1
    else if (!word.startsWith('-')) return word === 'compose' || word === 'stack' ? at + 1 : -1
  }
  return -1
}

/** The programs that are only `compose`, and the names of every program that a command with files of its own is told by. */
const STANDALONE: readonly string[] = ['docker-compose', 'podman-compose']
export const READING_PROGRAMS: readonly string[] = [...CONTAINER_PROGRAMS, ...STANDALONE, ...BUILDX_PROGRAMS]

/** The words of a command that is a container program's `compose` (or a stack), behind the wrappers; or null. */
export function composeWords(command: SimpleCommand): readonly string[] | null {
  const rest = unwrap(command.words).rest
  const name = toolOf(rest[0] ?? '')
  if (kindOf(rest) !== null) return rest
  return STANDALONE.includes(name) || (CONTAINER_PROGRAMS.includes(name) && afterSubcommand(rest) !== -1) ? rest : null
}

export type Options = {
  readonly kind: Kind
  /** The text that options give in place of a file, the folders that they hand to a build, and whether the program builds from the folder of its file. */
  readonly texts: readonly string[]
  readonly contexts: readonly string[]
  readonly isBuild: boolean
  readonly files: readonly string[]
  readonly projectDirectory: string | null
  readonly envFiles: readonly string[]
  /** Whether the subcommand is one that reads the files of services. */
  readonly isReading: boolean
}

/** The files, the project folder and the files of settings that the options of the command name, up to its subcommand. */
export function optionsOf(all: readonly string[]): Options {
  const given = givenOf(all)
  if (given !== null) return { ...given, projectDirectory: null, envFiles: [], isReading: true }
  const files: string[] = []
  const envFiles: string[] = []
  let projectDirectory: string | null = null
  const stack = all.includes('stack')
  const start = Math.max(afterSubcommand(all), 1)
  let subcommand: string | null = null
  for (let at = start; at < all.length; at += 1) {
    const word = all[at] as string
    const { name, value: joined } = optionOf(word, LETTERS)
    const value = joined ?? all[at + 1] ?? ''
    if (stack && (name === '-c' || name === '--compose-file')) files.push(value)
    if (name === '-f' || name === '--file') files.push(value)
    else if (name === '--project-directory' || name === '--workdir') projectDirectory = value
    else if (name === '--env-file') envFiles.push(value)
    if (VALUED.has(name) && joined === null) at += 1
    else if (!word.startsWith('-') && !stack) {
      subcommand = word
      break
    }
  }
  const isReading = stack || subcommand === null || READING.has(subcommand)
  return { kind: 'compose', texts: [], contexts: [], isBuild: false, files: files.filter((file) => file !== ''), projectDirectory, envFiles, isReading }
}

const isAssignment = (word: string): boolean => /^[A-Za-z_]\w*=/.test(word)

/** The variables that the commands of the line set in front of their program or with `export`: the one that comes last has the say. */
export function variablesOfLine(commands: readonly SimpleCommand[]): ReadonlyMap<string, string> {
  const set = new Map<string, string>()
  for (const command of commands) {
    const { words } = command
    const isCompose = composeWords(command) !== null
    let isBare = true
    // Every word in front of the program counts, whatever runs the program (`sudo`, `nice env`, `timeout 5 env`); behind it only the words that set variables do.
    const inFront = words.length - unwrap(words).rest.length
    for (let at = 0; at < words.length; at += 1) {
      const word = words[at] as string
      const name = word.slice(0, word.indexOf('='))
      if (isAssignment(word)) {
        // What a program sets for another command does not take the place of what is set already.
        if (isBare || isCompose || !set.has(name)) set.set(name, word.slice(word.indexOf('=') + 1).replace(/^(['"])(.*)\1$/s, '$2'))
      } else if (word === '-u' || word === '--unset') at += 1
      else if (!['export', 'env', 'declare', 'typeset', 'readonly', 'local', 'command', '--'].includes(word) && !word.startsWith('-')) {
        if (at >= inFront) break
        isBare = false
      }
    }
  }
  return set
}

/** The variables of a file of settings (`NAME=value` or `NAME: value` a line), a value that names an earlier one having it put in. The variables that are given first are looked up first, and the file does not replace them. */
export function variablesOfFile(text: string, given: ReadonlyMap<string, string> = new Map()): ReadonlyMap<string, string> {
  const set = new Map<string, string>(given)
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim().replace(/^export\s+/, '')
    const at = line.search(/[=:]/)
    if (at < 1 || line.startsWith('#') || !/^[A-Za-z_]\w*$/.test(line.slice(0, at).trim())) continue
    const name = line.slice(0, at).trim()
    if (!given.has(name)) set.set(name, interpolated(line.slice(at + 1).trim().replace(/^(['"])(.*)\1(?:\s.*)?$/s, '$2'), set))
  }
  return set
}

/** The word with the variables of the line put in. */
export const filled = (word: string, variables: ReadonlyMap<string, string>): string => interpolated(word, variables)

/** Whether a word still holds what the shell or the line makes into other words, so that the name it stands for is not in the text. */
export const isUnspelled = (word: string): boolean => /[$*?[\]{}`()<>|&;]/.test(word.startsWith('~') ? word.slice(1) : word)

/** The files that a variable names (`COMPOSE_FILE` for compose, `BUILDX_BAKE_FILE` for bake), with the separator that the variable of the separator gives. */
export function listedFiles(variables: ReadonlyMap<string, string>, name = 'COMPOSE_FILE', separatorName = 'COMPOSE_PATH_SEPARATOR'): readonly string[] {
  const value = variables.get(name)
  if (value === undefined || value === '') return []
  const separator = variables.get(separatorName) ?? ':'
  return value.split(new RegExp(`[${[':', ';', separator].map((one) => one.replace(/[\\\]^-]/g, '\\$&')).join('')}]`)).filter((file) => file !== '')
}
