/**
 * What the names of a list are, as far as the line and the disk show it. A list in the line or in a file gives its names. A program that prints the names of the files of some folders
 * (`ls`, `find`, `git ls-files` and the like) gives those folders, read from where the names are read, with the `find` of the files. Anything else cannot be told.
 */

import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { effective, nonOptions, unwrap } from './command-reach.ts'
import { readFromDisk, type Reader } from './compose-files.ts'
import { partsOfFind } from './find-tests.ts'
import { namesIn, onlyPicks, prefixOf, written } from './list-words.ts'
import type { ListForm } from './list-takers.ts'
import { isPipedTo, pipeBefore } from './pipes.ts'
import { textsPrinted } from './shell-escapes.ts'
import type { SimpleCommand } from './shell-words.ts'
import { printedBy } from './shown-values.ts'
import { toolOf } from './tool-names.ts'

/** The files of some folders: the folders, as words of a line, and the `find` of the files, as a line without an action. */
export type Find = { readonly roots: readonly string[]; readonly line: string }

/** The names, as they stand in a list, and the files of folders that are in the list. Null where they cannot be told. */
export type Names = { readonly literal: readonly string[]; readonly finds: readonly Find[] } | null

export type Asked = { readonly commands: readonly SimpleCommand[]; readonly folder: string | null; readonly form: ListForm; readonly isNul: boolean; readonly read?: Reader }

export const NO_NAMES: NonNullable<Names> = { literal: [], finds: [] }
const listed = (names: readonly string[] | null): Names => (names === null ? null : { literal: names, finds: [] })
const orHere = (folders: readonly string[]): readonly string[] => (folders.length === 0 ? ['.'] : folders)
const isPattern = (word: string): boolean => /[*?[]/.test(word)

/** A word of the command that prints the names, written as it stands there: the shell still fills in what it filled in. */
const asInLine = (command: SimpleCommand) => (word: string): string => written(word, command.words.some((one, at) => one === word && command.filled?.includes(at) === true))

/** The `find` of the files of some folders, with the tests that pick among them. */
function finding(command: SimpleCommand, roots: readonly string[], tests: readonly string[] = ['-type', 'f']): Names {
  const folders = roots.map(asInLine(command))
  return { literal: [], finds: [{ roots: folders, line: ['find', ...folders, ...tests.map((test) => written(test, false))].join(' ') }] }
}

/** The `find` of the files that paths or patterns of paths name: a pattern of names alone picks at any depth, one with a folder picks in that folder. */
function findingPaths(command: SimpleCommand, paths: readonly string[], depth: readonly string[] = []): Names {
  const names = paths.filter((path) => isPattern(path) && !path.includes('/'))
  const roots = paths.filter((path) => !names.includes(path)).map((path) => (isPattern(path) ? dirname(path) : path))
  const tests = names.length === 0 || roots.length > 0 ? [] : names.flatMap((name, at) => [...(at === 0 ? [] : ['-o']), '-name', name])
  const grouped = names.length > 1 && roots.length === 0 ? ['(', ...tests, ')'] : tests
  return finding(command, orHere(roots), [...depth, ...grouped, '-type', 'f'])
}

/** The names of several lists together: those that are seen, where one of the lists is not. */
export function joined(all: readonly Names[]): Names {
  const found = all.filter((one): one is NonNullable<Names> => one !== null)
  return { literal: [...new Set(found.flatMap(({ literal }) => literal))], finds: [...new Map(found.flatMap(({ finds }) => finds).map((find) => [find.line, find])).values()] }
}

/** The names in a file, or null where it cannot be read or the line writes it. */
export function namesOfFile(asked: Asked, path: string, command: SimpleCommand): Names {
  if (path.includes('$') || path.includes('()') || asked.folder === null) return null
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (asked.commands.some((one) => one !== command && one.redirects.some((word) => word.endsWith(name)))) return null
  const source = (asked.read ?? readFromDisk)(resolve(asked.folder, path.replace(/^~(?=\/|$)/, () => homedir())))
  return typeof source === 'string' ? null : listed(namesIn(source.text, asked.form, asked.isNul))
}

/** A word on the input of a command: a text with blanks, or one word that may be a here-string or a file that is redirected there. */
function namesOfInput(asked: Asked, input: string, command: SimpleCommand): Names {
  if (input === '()' || /[$`]/.test(input)) return null
  const names = listed(namesIn(input, asked.form, asked.isNul))
  if (/\s/.test(input)) return names
  const file = namesOfFile(asked, input, command)
  // Where the word is a file that can be read, its names count also where the word itself is no list of the program (a file of checksums redirected to `sha256sum -c`).
  return file === null ? names : joined([names, file])
}

function namesOfOwn(asked: Asked, command: SimpleCommand): readonly Names[] {
  const here = (command.heredocs ?? []).map((text) => (/[$`]/.test(text) ? null : listed(namesIn(text, asked.form, asked.isNul))))
  return [...here, ...(command.inputs ?? []).map((input) => namesOfInput(asked, input, command))]
}

/** The lines of the files that a command names, or of its own input where it names none. */
function namesInFiles(asked: Asked, command: SimpleCommand, files: readonly string[]): Names {
  if (files.length > 0) return joined(files.map((file) => namesOfFile(asked, file, command)))
  const own = namesOfOwn(asked, command)
  return own.length === 0 ? null : joined(own)
}

function printed(asked: Asked, command: SimpleCommand, words: readonly string[]): Names {
  if ((command.filled ?? []).length > 0 || (command.expanding ?? []).length > 0) return null
  const texts = [...printedBy(command), ...(toolOf(words[0] ?? '') === 'echo' ? textsPrinted(words.slice(1).join(' ')) : [])]
  return texts.length === 0 ? null : joined(texts.map((text) => listed(namesIn(text, asked.form, asked.isNul))))
}

/** Whether a path is a folder that is there, or cannot be looked at. */
function isFolder(folder: string | null, path: string): boolean {
  if (isPattern(path)) return false
  if (folder === null) return true
  try {
    return statSync(resolve(folder, path.replace(/^~(?=\/|$)/, () => homedir()))).isDirectory()
  } catch {
    return false
  }
}

/** `ls` prints the entries of a folder without its name, so they are read from the working folder; with `-R` also what is further below, which is not told here. */
function byLs(asked: Asked, command: SimpleCommand, words: readonly string[]): Names {
  if (words.some((word) => /^-[A-Za-z1]*R|^--recursive$/.test(word))) return null
  return findingPaths(command, nonOptions(words.slice(1)).map((path) => (isFolder(asked.folder, path) ? '.' : path)), ['-maxdepth', '1'])
}

/** A `find` as it stands, without what prints its names; one with a choice between tests is judged as finding every file of its folders. What one with an action prints is not told. */
function byFind(command: SimpleCommand, words: readonly string[]): Names {
  const { roots, tests } = partsOfFind(words.slice(1))
  if (tests.some((word) => /^(?:-exec|-execdir|-ok|-okdir|-printf|-fprintf?0?|-fls)$/.test(word))) return null
  const front = words.slice(1, words.length - tests.length).filter((word) => /^-[HL]$/.test(word))
  const kept = tests.filter((word) => !/^-(?:print0?|delete)$/.test(word))
  const isPlain = !kept.some((word) => /^(?:-o|-or|,)$/.test(word))
  return finding(command, [...front, ...roots], isPlain ? [...kept, ...(kept.includes('-type') ? [] : ['-type', 'f'])] : ['-type', 'f'])
}

/** Whether a folder is the top of its working tree, which the names of `git diff --name-only` are told from. */
const isTop = (folder: string | null): boolean => folder !== null && existsSync(join(folder, '.git'))

/**
 * The names that git prints are read from the working folder, whatever folder git was told (`-C`) or printed them from (`--full-name`, a `diff` from below the top): they then name
 * files somewhere under it. Otherwise they are under the paths that the command is given.
 */
function byGit(asked: Asked, command: SimpleCommand, words: readonly string[]): Names {
  const at = words.findIndex((word, index) => index > 0 && !word.startsWith('-') && words[index - 1] !== '-C' && words[index - 1] !== '-c')
  const sub = words[at] ?? ''
  const rest = words.slice(at + 1)
  const isElsewhere = words.slice(1, at).includes('-C') || rest.includes('--full-name')
  if (sub === 'ls-files') return rest.some((word) => /^(?:-s|--stage|--format)/.test(word)) ? null : findingPaths(command, isElsewhere ? [] : nonOptions(rest))
  if (sub === 'grep') return namesByGrep(asked, command, ['git-grep', ...rest], isElsewhere)
  if (sub !== 'diff' || !rest.includes('--name-only')) return null
  const dashes = rest.indexOf('--')
  const isFromHere = !isElsewhere && (rest.includes('--relative') || isTop(asked.folder))
  return findingPaths(command, isFromHere && dashes !== -1 ? rest.slice(dashes + 1) : [])
}

/** A word of options of `grep` that holds one of some letters. Behind a letter that takes a value, the rest of the word is that value. */
const grepOption = (letters: string): RegExp => new RegExp(`^-[^-efmABCdD]*[${letters}]`)
const LISTS_FILES = grepOption('lL')
const COUNTS = grepOption('c')
/** With one of these a count stands behind the name of its file. */
const NAMES_EACH = grepOption('HrR')
const PRINTS_OTHER = grepOption('orR')

/** `grep -l` prints the names of the files it looks through; without `-l` it picks lines, of the files that it names. A count of one file has no name in it. */
function namesByGrep(asked: Asked, command: SimpleCommand, words: readonly string[], isElsewhere = false): Names {
  const rest = words.slice(1)
  const isGiven = rest.some((word) => /^-[A-Za-z]*[ef]/.test(word))
  const operands = nonOptions(rest).slice(isGiven ? 0 : 1)
  if (rest.some((word) => LISTS_FILES.test(word) || /^--files-with(?:out)?-match/.test(word))) return findingPaths(command, isElsewhere ? [] : operands)
  if (rest.some((word) => COUNTS.test(word) || word.startsWith('--count'))) {
    const namesEach = rest.some((word) => NAMES_EACH.test(word) || /^--(?:with-filename|(?:dereference-)?recursive)$/.test(word))
    const isNumberAlone = /^[ef]?grep$/.test(toolOf(words[0] ?? '')) && operands.length <= 1 && !namesEach
    return isNumberAlone ? null : findingPaths(command, isElsewhere ? [] : operands)
  }
  return rest.some((word) => PRINTS_OTHER.test(word)) ? null : namesInFiles(asked, command, operands)
}

/** What a program that starts a pipe prints. */
function byProducer(asked: Asked, command: SimpleCommand): Names {
  const words = effective(command.words)
  const name = toolOf(words[0] ?? '')
  const rest = words.slice(1)
  if (name === 'echo' || name === 'printf') return printed(asked, command, words)
  if (name === 'ls') return byLs(asked, command, words)
  if (name === 'find') return byFind(command, words)
  if (name === 'fd' || name === 'fdfind') return rest.some((word) => /^(?:-[A-Za-z]*[xXC]|--exec|--exec-batch|--format|--base-directory)/.test(word)) ? null : finding(command, orHere(nonOptions(rest).slice(1)))
  if (name === 'git') return byGit(asked, command, words)
  if (name === 'grep' || name === 'egrep' || name === 'fgrep' || name === 'rg') return namesByGrep(asked, command, words)
  if (name === 'cat' || name === 'sort' || name === 'uniq') return namesInFiles(asked, command, nonOptions(rest))
  if (name === 'head' || name === 'tail') return namesInFiles(asked, command, nonOptions(rest).filter((word) => !/^\d+$/.test(word)))
  return null
}

/** The names that `sed` gives which puts a folder in front of each name of a listing: the files of that folder, or of the one that holds what the text begins. */
function underPrefix(names: Names, prefix: string, producer: SimpleCommand): Names {
  const words = effective(producer.words)
  const isListing = /^(?:ls|find)$/.test(toolOf(words[0] ?? '')) || (toolOf(words[0] ?? '') === 'git' && words.includes('ls-files'))
  if (!isListing || names === null || names.literal.length > 0) return null
  const folder = prefix === '' ? '.' : prefix.endsWith('/') ? prefix.slice(0, -1) : dirname(prefix)
  return finding(producer, [folder])
}

/** `xargs echo` prints the names it is given, so they go on down the pipe. */
function printsItsNames(words: readonly string[]): boolean {
  const { rest, wrappers } = unwrap(words)
  return wrappers.has('xargs') && rest.length === 1 && toolOf(rest[0] as string) === 'echo'
}

/** What comes down the pipe in front of a command: what the program at its start prints, where each program behind it only picks, orders or prints again the lines it is given. */
export function namesOfPipe(asked: Asked, pipe: readonly SimpleCommand[]): Names {
  const [producer, ...filters] = [...pipe].reverse()
  if (producer === undefined) return null
  let names = byProducer(asked, producer)
  for (const filter of filters) {
    const words = effective(filter.words)
    // A command that the guard writes for the words that `xargs` gives stands beside the `xargs` of the pipe: it is no program of its own there.
    if (filter.isGiven === true || onlyPicks(words) || printsItsNames(filter.words)) continue
    const prefix = prefixOf(words)
    if (prefix === null) return null
    names = underPrefix(names, prefix, producer)
  }
  return names
}

/** The names on the input of the command at a place: of its pipe and of its own here-documents and redirections. None where the line gives it no input. */
export function namesOnInput(asked: Asked, at: number): Names {
  const command = asked.commands[at] as SimpleCommand
  const own = namesOfOwn(asked, command)
  if (!isPipedTo(asked.commands, at)) return own.length === 0 ? NO_NAMES : joined(own)
  const { pipe } = pipeBefore(asked.commands, at)
  return joined([...own, namesOfPipe(asked, pipe)])
}
