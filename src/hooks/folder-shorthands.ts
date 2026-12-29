import { userInfo } from 'node:os'
import { isSameOnDisk, nameOf } from './disk-names.ts'
import type { SimpleCommand } from './shell-words.ts'

/**
 * The shell's own ways to write a folder that depends on where the shell is or has been: the current folder (`~+`, `~0`, `$PWD`), the previous one (`~-`, `$OLDPWD`) and one of the
 * directory stack (`~2`, `~-1`, `$DIRSTACK`, `cd -2` of zsh). The guard judges a relative path in every folder the line has been in, and the shorthands stand for one of those: so each
 * is written as a relative path, and a command with one that may stand for a folder from before the line is judged where the folder is not known as well. A home folder written by its
 * user's name (`~name`) is written out where the user is the one the hook runs as, and is a folder that is not known for any other name.
 */

/** A command of a line, and whether a word of it may name a folder the shell was in before the line. */
export type PlacedCommand = SimpleCommand & { readonly mayBeElsewhere?: boolean }

/** What may stand in front of a variable that holds a whole path, and leaves it the path that is opened: slashes and dots. */
const IN_FRONT = String.raw`(?:(?<=^|[=:{,])[./]*)?`
/** `~+`, `~-`, a place of the stack, both by braces, and in zsh the variables' names. */
const BY_TILDE = /(?<=^|[=:{,])~(\+|-|[+-]?\d+|\{[-+\d,.]*\}|PWD|OLDPWD)(?=[/,}:{]|$)/g
/** The variables, plain or with an operation in the braces, an element of the stack, and the modifiers of zsh behind a plain one. */
const BY_VARIABLE = new RegExp(String.raw`${IN_FRONT}\$(?:\{(?:\([^)]*\))?[~=^]*(PWD|OLDPWD|DIRSTACK|dirstack)(?!\w)((?:\[[^\]]*\])?[^}]*)\}|[~=^]*(PWD|OLDPWD|DIRSTACK|dirstack)(?!\w)((?:\[[^\]]*\])?(?::[haAP])*))`, 'g')
/** A parameter of zsh around one that is written out (`${${PWD}}`). */
const NESTED = /\$\{(?:\([^)]*\))?([./]+)\}/g

/** The tilde in front of braces with a name in them, which each of the words in them gets. */
const BEFORE_BRACES = /(?<=^|^[\w-]+=|[{,])~\{([^{}]*[A-Za-z$][^{}]*)\}/g
/** A user's name behind a tilde, or in zsh a variable that holds one, where a shell reads it: at the start of a word or of what a word sets, and in braces. */
const BY_NAME = /(?<=^|^[\w-]+=|[{,])~([A-Za-z_][\w.@-]*|\$\{?\w+\}?)/g

/** The user the hook runs as, with the home folder the system has for it, which a shell takes for `~name` whatever `HOME` is; null when the system has none. */
const self = ((): { readonly username: string; readonly homedir: string } | null => {
  try {
    return userInfo()
  } catch {
    return null
  }
})()

/** What an operation makes of the path in a variable: a folder above it for each part it takes off the end (`%/*`, `:h`); null where the text does not say. */
function folderLeft(given: string): string | null {
  // The path without its links (`:A`, `:P`) and the absolute one (`:a`) are the same folder.
  const operation = given.replace(/:[aAP]/g, '')
  if (/^(?:\[[^\]]*\])?(?:%\/)?$/.test(operation)) return '.'
  const parts = /^(?:\[[^\]]*\])?(?:%((?:\/\*)+)|((?::h)+))$/.exec(operation)
  return parts === null ? null : Array.from({ length: (parts[1] ?? parts[2] ?? '').length / 2 }, () => '..').join('/')
}

/** A path with the home folder in front of it written out, by the shell's short form or by the user's name. */
export const homeWritten = (path: string): string =>
  self === null ? path : path.replace(/^~([\w.@-]*)(?=\/|$)/, (written, name: string) => (name === '' || isSameOnDisk(name, self.username) ? self.homedir : written))

type Written = { readonly word: string; readonly mayBeElsewhere: boolean }

function writtenOut(word: string): Written {
  let mayBeElsewhere = false
  const shown = word
    .replace(BEFORE_BRACES, (_, inBraces: string) => `{${inBraces.split(',').map((one) => `~${one}`).join(',')}}`)
    .replace(BY_NAME, (written, name: string) => {
      if (self !== null && isSameOnDisk(name, self.username)) return self.homedir
      if (['PWD', 'OLDPWD'].includes(name)) return written
      mayBeElsewhere = true
      return '.'
    })
    .replace(BY_TILDE, (_, folder: string) => {
      mayBeElsewhere ||= !['+', '0', '+0', 'PWD'].includes(folder)
      return '.'
    })
    .replace(BY_VARIABLE, (_, braced: string | undefined, inBraces: string | undefined, plain: string | undefined, behind: string | undefined) => {
      const left = folderLeft(inBraces ?? behind ?? '')
      mayBeElsewhere ||= (braced ?? plain) !== 'PWD' || left === null
      return left ?? '.'
    })
    .replace(NESTED, '$1')
  return { word: shown, mayBeElsewhere }
}

/** The words with a place of the stack that a `cd` of zsh is given by its number (`cd -2`, `cd +1`) written as a folder. */
const withPlaces = (words: readonly string[]): readonly string[] => {
  return words.some((word) => nameOf(word) === 'cd') ? words.map((word) => (/^[+-]\d+$/.test(word) ? `~${word}` : word)) : words
}

/** Whether the words of a command are a list of folders for the stack (`dirstack=(…)`): the reader gives the list as the command after its name, and all of it once more where it was cut. */
const fillsStack = ({ fills }: SimpleCommand, before: SimpleCommand | undefined): boolean => fills === 'dirstack' || /^dirstack\+?=$/.test(before?.words.at(-1) ?? '')

/** The folders that a command puts in the place of the ones the shell remembers: a value of the variables (`OLDPWD=dir`), and the folders of a stack (`dirs dir`, `dirstack=(dir)`). */
function foldersSet(command: SimpleCommand, before: SimpleCommand | undefined): readonly string[] {
  if (command.words[0] === 'dirs' || fillsStack(command, before)) return command.words.filter((word) => word !== 'dirs' && !/^[+-]/.test(word))
  return command.words.flatMap((word) => /^(?:PWD|OLDPWD|DIRSTACK|dirstack)(?:\[[^\]]*\])?\+?=(.+)$/s.exec(word)?.[1] ?? [])
}

/** The commands with each shorthand written as the relative path it stands for, and with a `cd` to each folder the line sets for one; null when the line has none. */
function withFoldersWritten(commands: readonly SimpleCommand[]): readonly PlacedCommand[] | null {
  let hasOne = false
  const written = commands.map((command): PlacedCommand => {
    const words = withPlaces(command.words).map(writtenOut)
    const redirects = command.redirects.map(writtenOut)
    const inputs = command.inputs?.map(writtenOut)
    const spelled = (all: readonly Written[]): readonly string[] => all.map(({ word }) => word)
    const isChanged = [[command.words, words], [command.redirects, redirects], [command.inputs ?? [], inputs ?? []]].some(([before, after]) => (after as readonly Written[]).some(({ word }, at) => word !== before?.[at]))
    if (!isChanged) return command
    hasOne = true
    return { ...command, words: spelled(words), redirects: spelled(redirects), ...(inputs === undefined ? {} : { inputs: spelled(inputs) }), mayBeElsewhere: [...words, ...redirects, ...(inputs ?? [])].some((one) => one.mayBeElsewhere) }
  })
  if (!hasOne) return null
  // The reader gives the folders of `dirstack=(…)` a scope of their own, and they are set for the shell around it.
  return written.flatMap((command, at) => [command, ...foldersSet(command, written[at - 1]).map((folder): PlacedCommand => ({ words: ['cd', folder], redirects: [], scope: fillsStack(command, written[at - 1]) ? (command.scope ?? []).slice(0, -1) : (command.scope ?? []) }))])
}

/** The first reason that a reading of the line gives: the line as it is written, and with the shorthands for a folder written out. Either of them can refuse it. */
export function inEachReading(commands: readonly SimpleCommand[], reasonOf: (commands: readonly PlacedCommand[]) => string | null): string | null {
  const reason = reasonOf(commands)
  const written = reason === null ? withFoldersWritten(commands) : null
  return written === null ? reason : reasonOf(written)
}
