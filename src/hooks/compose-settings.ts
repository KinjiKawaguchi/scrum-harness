import { existsSync, readFileSync, statSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { unwrap } from './command-reach.ts'
import { composeWords, optionsOf } from './compose-options.ts'
import type { SimpleCommand } from './shell-words.ts'
import { toolOf } from './tool-names.ts'

const MOST_SETTINGS_BYTES = 64 * 1024
/** A line of a file of settings that sets a variable to text the shell does not run, or says nothing. */
const PLAIN_LINE = /^\s*(?:#.*|(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*=(?:[^`$\\"'\s;&|<>()]*|"[^`$\\"]*"|'[^']*')\s*)?$/

/** Whether a file holds only lines that set variables to plain text (nothing in it runs, moves the folder or reads a file). */
export function isPlainSettings(path: string): boolean {
  try {
    if (!statSync(path).isFile() || statSync(path).size > MOST_SETTINGS_BYTES) return false
    return readFileSync(path, 'utf8').split('\n').every((line) => PLAIN_LINE.test(line))
  } catch {
    return false
  }
}

/** A word that sets a variable to plain text, or names one. */
const PLAIN_EXPORT = /^[A-Za-z_][A-Za-z0-9_]*(?:=[^`$\\"'();&|<>]*)?$/

/** Whether a command cannot write a file or change what a later `source` reads: `set`, `true`, `:`, `echo` with no redirection, and `export` of plain values. */
function writesNothing(command: SimpleCommand): boolean {
  if (command.redirects.length > 0 || (command.heredocs ?? []).length > 0) return false
  const rest = unwrap(command.words).rest
  const program = toolOf(rest[0] ?? '')
  if (command.words.length !== rest.length) return false
  if (['set', 'true', ':', 'echo'].includes(program)) return rest.slice(1).every((word) => !/[`$]/.test(word))
  return program === 'export' && rest.slice(1).every((word) => word.startsWith('-') || (PLAIN_EXPORT.test(word) && !/^PATH(=|$)/.test(word)))
}

/** The variables that say where a `cd` goes, which the shell uses where no word of the line names them. */
const SETS_THE_WAY = /^(?:CDPATH|HOME)$/i
/** The names of the variables that a file of settings sets. */
const namesSet = (text: string): readonly string[] => [...text.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/gm)].map((match) => match[1] as string)

/** Whether a word names a variable among the names, by `$NAME`, `${NAME`, a name given to a program that prints variables, or an indirect expansion. */
const usesOne = (word: string, names: readonly string[]): boolean => word.includes('${!') || names.some((name) => word === name || word.endsWith(`=${name}`) || new RegExp(`\\$\\{?${name}(?![A-Za-z0-9_])`).test(word))

/**
 * Whether a command is `source .env` or `. ./.env` in a line where nothing in front of it can change that file or the folder, where the file in the folder the line starts in
 * is plain settings, and where no word of the line names a variable that the file sets: the compose command of the line reads the same file, so what it holds is judged there,
 * and the working folder stays where it is.
 */
export function isPlainSettingsSource(commands: readonly SimpleCommand[], command: SimpleCommand, startFolder: string | null): boolean {
  const rest = unwrap(command.words).rest
  if (startFolder === null || command.words.length !== 2 || !['source', '.'].includes(toolOf(rest[0] ?? '')) || !['.env', './.env'].includes(rest[1] as string)) return false
  if (rest[1] === '.env' && isInSearchPath()) return false
  const at = commands.indexOf(command)
  if (at < 0 || !commands.slice(0, at).every(writesNothing)) return false
  const path = resolve(startFolder, '.env')
  if (!isPlainSettings(path)) return false
  const names = namesSet(readFileSync(path, 'utf8'))
  if (names.some((name) => SETS_THE_WAY.test(name))) return false
  return !commands.some((one) => one !== command && [...one.words, ...one.redirects, ...(one.inputs ?? []), ...(one.heredocs ?? [])].some((word) => usesOne(word, names)))
}

/** Whether a folder of the search path of programs holds a file `.env`, which the shell looks at first for a name with no slash. */
const isInSearchPath = (): boolean => (process.env.PATH ?? '').split(delimiter).some((folder) => folder !== '' && existsSync(join(folder, '.env')))

/** The programs that take `NAME=value` words in front of the command that they run. */
const SETS_VARIABLES = new Set(['env', 'sudo', 'doas', 'pkexec', 'systemd-run', 'dotenv', 'env-cmd'])
const SETS_BY_BUILTIN = new Set(['export', 'declare', 'typeset', 'readonly', 'local'])
const NAMED_ASSIGNMENT = /^([A-Za-z_]\w*)=/
const MAY_BE_MADE_BY_SHELL = /[$*?[{]/

/** Whether a word is made by the shell (a substitution, a variable, a pattern), so that the line does not show which variable it sets, unless it sets a variable that is neither one of compose nor one of bake. */
function isVariableMadeByShell(word: string): boolean {
  if (!MAY_BE_MADE_BY_SHELL.test(word)) return false
  const name = NAMED_ASSIGNMENT.exec(word)?.[1]
  return name === undefined || /^(COMPOSE_|BUILDX_BAKE_)/i.test(name)
}

/** Whether a command is a compose command or a bake command that reads files, which are told by variables (a command that plays a pod is given its files on the line). */
function readsFilesByVariables(command: SimpleCommand): boolean {
  const found = composeWords(command)
  if (found === null) return false
  const options = optionsOf(found)
  return options.isReading && options.kind !== 'kube'
}

/**
 * Whether a word between such a program, which runs the command, and a compose command or a bake command that reads files is made by the shell, so that the line does not show which variables or
 * options the command is given.
 */
export function givesVariablesByText(command: SimpleCommand): boolean {
  const at = command.words.findIndex((word) => SETS_VARIABLES.has(toolOf(word)))
  if (at === -1 || unwrap(command.words.slice(0, at + 1)).rest.length > 1) return false
  const startsProgram = (place: number): boolean => {
    const words = command.words.slice(place)
    return unwrap(words).rest.length === words.length && readsFilesByVariables({ ...command, words })
  }
  const start = command.words.findIndex((_word, place) => startsProgram(place))
  if (start === -1) return false
  return command.words.slice(at + 1, start).some(isVariableMadeByShell)
}

/** Whether a command of the line sets variables that the line does not show (`export $(cat settings.env)`) before a later command of it that reads files by variables. */
export function setsVariablesByBuiltin(commands: readonly SimpleCommand[]): boolean {
  return commands.some((command, at) => {
    const [name, ...given] = unwrap(command.words).rest
    return name !== undefined && SETS_BY_BUILTIN.has(toolOf(name)) && given.some((word) => !word.startsWith('-') && isVariableMadeByShell(word)) && commands.slice(at + 1).some(readsFilesByVariables)
  })
}
