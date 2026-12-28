/**
 * A value that the line does not show may be the path of anything. Above a folder that the guard keeps, a program that reads, writes, copies or removes the place that such a value
 * names is refused, as writing to it is. The folder that counts is the one that the written part in front of the value names, or the folder that the command runs in where none is
 * written. A value that the line or the session gives is seen, and so is a word that only says how a program is to work.
 */

import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { effective } from './command-reach.ts'
import { isInsideOnDisk, nameOf } from './disk-names.ts'
import { movesFolderUntraceably, MOVERS } from './folder-moves.ts'
import { readingsOf } from './folder-paths.ts'
import type { PlacedCommand } from './folder-shorthands.ts'
import { temporaryFolder } from './home-values.ts'
import { filledFrom, foldersListedAt, foldersListedIn } from './listed-values.ts'
import { hasPattern } from './pattern-reach.ts'
import { canonical } from './real-paths.ts'
import { givenNames } from './renamed-programs.ts'
import type { SimpleCommand } from './shell-words.ts'
import { shownByLine } from './shown-values.ts'
import { bracesExpanded, MOST_WORDS } from './spelled-names.ts'
import { placesOf, type Place } from './value-places.ts'

export type Seeing = {
  /** The word with the values that the session and the harness give. */
  readonly expand: (word: string) => string
  readonly commands: readonly PlacedCommand[]
  readonly source: string
  /** The process of a tool that the command being judged runs in; none in the line itself. */
  readonly process?: string
}

export type Kept = {
  /** The folders that the command may run in; null where the folder is lost. */
  readonly folders: readonly (string | null)[]
  /** The key folders and the folders of the store. */
  readonly kept: readonly string[]
}

/** The names of variables in a word. A number that the shell gives (`$$`, `$?`, `$#`, `$!`) is no part that could name another folder. */
const NAMED = /\$(?:\{[!]?([A-Za-z_]\w*|[0-9@*])[^}]*\}|([A-Za-z_]\w*|[0-9@*]))/g

const shown = new WeakMap<readonly SimpleCommand[], Map<string | undefined, ReturnType<typeof shownByLine>>>()

/** The texts the line shows of a variable; `$1` and so on from the calls of the functions that the line defines. */
const textsOf = ({ commands, source, process }: Seeing, name: string): readonly string[] => {
  const ofLine = shown.get(commands) ?? new Map<string | undefined, ReturnType<typeof shownByLine>>()
  shown.set(commands, ofLine)
  const line = ofLine.get(process) ?? shownByLine(commands, new Set(givenNames(source, commands)), process)
  ofLine.set(process, line)
  return line.textsOf(name)
}

/** The two substitutions whose output is known for what it is: a new file of `mktemp`, and the top of the work tree. No other one is. */
const NEW_FILE = String.raw`mktemp(?: -d| -q)*(?: -t [\w.-]+)?(?: "?[\w./{}$-]*XXX[\w.-]*"?)?`
const TOP_OF_TREE = String.raw`git rev-parse --show-toplevel(?: 2>/dev/null)?`

type Known = 'new file' | 'top of tree'

/** A variable that is set, and what stands behind the name of one that is set to one of the two. A name of the line is compared with these and is no part of a pattern: it can be of any length. */
const SETTING = /(?<![\w$])([A-Za-z_]\w*)\+?=/g
const KNOWN_VALUE = new RegExp(`^=("?)\\$\\((?:(${NEW_FILE})|(${TOP_OF_TREE}))\\)\\1(?![\\w$"'/.-])`)

/** The settings of a line, read once for all of its commands. */
const settingsRead = new WeakMap<readonly SimpleCommand[], readonly RegExpExecArray[]>()

/** What every setting of a variable in the line gives it, where each is one of the two; null where one is not, or the line does not set it. */
function knownOutputs(name: string, { commands, source }: Seeing): readonly Known[] | null {
  const all = settingsRead.get(commands) ?? [...source.matchAll(SETTING)]
  settingsRead.set(commands, all)
  const found: Known[] = []
  for (const setting of all.filter((one) => one[1] === name)) {
    const value = KNOWN_VALUE.exec(source.slice(setting.index + name.length))
    if (value === null) return null
    found.push(value[2] !== undefined ? 'new file' : 'top of tree')
  }
  return found.length === 0 ? null : found
}

/** Whether a text of the line still holds a value that neither the line nor the session gives. */
const isOpen = (text: string, expand: Seeing['expand']): boolean => /\$|\(\)|`/.test(expand(text))

/** A part of a word that the line does not show; `listed` where it is a file of folders that the line does show. */
type Unseen = { readonly what: string; readonly at: number; readonly listed?: readonly string[] | null }

/** The first part of a word that the line does not show, and where it starts. Null where the word is seen. */
function unseenIn(word: string, command: SimpleCommand, folder: string | null, seeing: Seeing): Unseen | null {
  const { expand, commands, source } = seeing
  const ofOutput = word.search(/\$\(\)|`/)
  for (const match of word.matchAll(NAMED)) {
    const name = (match[1] ?? match[2]) as string
    if (ofOutput !== -1 && match.index > ofOutput) break
    const fills = filledFrom(commands, source, name, folder)
    if (fills.length === 0 && knownOutputs(name, seeing) !== null) continue
    const texts = textsOf(seeing, name)
    // What a `read` takes from a list of files is no text of the line, whatever other texts the line shows.
    const isFromList = fills.some((roots) => roots === null || roots.length > 0)
    if (isFromList || texts.length === 0 || texts.some((text) => isOpen(text, expand))) {
      return { what: `\`$${name}\``, at: match.index, listed: foldersListedIn(commands, name, folder, fills) }
    }
  }
  return ofOutput === -1 ? null : { what: 'the output of a command', at: ofOutput, listed: foldersListedAt(commands, commands.indexOf(command), folder) }
}

const topOf = (folder: string): string => (existsSync(join(folder, '.git')) || dirname(folder) === folder ? folder : topOf(dirname(folder)))

/** The written part with what the line shows of its variables, for a command that runs in a folder; null where it cannot be told. */
function written(part: string, folder: string | null, seeing: Seeing): readonly (string | null)[] {
  const expanded = seeing.expand(part)
  const next = [...expanded.matchAll(NAMED)][0]
  if (next === undefined) return [expanded]
  const name = (next[1] ?? next[2]) as string
  const outputs = knownOutputs(name, seeing)?.map((known) => (known === 'new file' ? join(temporaryFolder(), 'made-by-mktemp') : folder === null ? null : topOf(folder)))
  const values = outputs ?? textsOf(seeing, name).map(seeing.expand)
  return values.flatMap((value) => (value === null || value.includes('$') ? [null] : written(expanded.replace(next[0], () => value), folder, seeing)))
}

const holdsBelow = (folder: string, kept: readonly string[]): boolean => folder === '/' || kept.some((one) => isInsideOnDisk(one, folder))

const unquoted = (word: string): string => word.replace(/^(['"])([\s\S]*)\1$/, '$2')

/** What the shell may make of a word with braces, and the word as it is written, whose braces are letters where they stand in quotes. Null where they make more words than are read. */
function bracesOpened(word: string): readonly string[] | null {
  const made = bracesExpanded(word)
  return made.length >= MOST_WORDS ? null : [...new Set([word, ...made])]
}

/** The words of a command with each word that the shell opens braces in put in as the words that it makes, and those of them that the shell fills a value in. A word that makes more than are read stays among them. */
function withBracesOpened(command: SimpleCommand, words: readonly string[]): { readonly words: readonly string[]; readonly filled: readonly string[] } {
  const offset = command.words.length - words.length
  const isAt = (places: readonly number[] | undefined, at: number): boolean => places?.includes(offset + at) === true
  const made = words.map((word, at) => (isAt(command.expanding, at) ? [...bracesExpanded(word), ...(bracesOpened(word) === null ? [word] : [])] : [word]))
  return { words: made.flat(), filled: made.flatMap((some, at) => (isAt(command.filled, at) ? some : [])) }
}

/**
 * Whether something kept lies below a folder that the value may name a place in: the one of the written part in front of it, or, with none written, the folders whose files the value is one of
 * (`listed`). Each is read from each folder that the command may run in.
 */
function mayName(place: string, at: number, where: Kept, seeing: Seeing, listed: readonly string[] | null = null): boolean {
  // A pattern in the written part stands for more folders than one: the folder in front of it counts.
  const front = place.slice(0, at).replace(/[*?[].*$/s, '')
  const part = front.slice(0, front.lastIndexOf('/') + 1)
  const isListed = part === '' && listed !== null
  const parts = isListed ? listed.map((root) => `${unquoted(root)}/`) : [part]
  const kept = where.kept.flatMap((one) => [one, canonical(one)])
  return where.folders.some((folder) => {
    // A value that the line shows may hold braces, which a loop over it opens.
    const paths = parts.flatMap((one) => (one === '' ? [folder] : written(one, folder, seeing))).flatMap((path): readonly (string | null)[] => (path === null ? [null] : bracesOpened(path) ?? [null]))
    return paths.some((path) => {
      if (path === null) return true
      // Where the folder is lost, the files of a folder named from it are not seen, as for the names of a list: the other folders that the command may run in judge them.
      if (folder === null && !path.startsWith('/')) return !isListed
      return readingsOf(folder ?? '/', path).some((reading) => holdsBelow(reading, kept) || holdsBelow(canonical(reading), kept))
    })
  })
}

/** The words that run a file in this shell, or define a function: with them the line names no folder that the shell goes to. */
const RUNS_HERE = new Set(['source', '.', 'function'])

/** Whether a command can move the shell to a folder that neither it nor the line shows. */
function movesUnshown(command: PlacedCommand, folder: string | null, seeing: Seeing): boolean {
  const words = effective(command.words)
  const name = nameOf(words[0] ?? '')
  if (!MOVERS.has(name)) return movesFolderUntraceably(command) && !RUNS_HERE.has(name)
  // A function gets words that the line shows only at its calls: where the line defines one, a folder that a value gives is not among the known ones.
  const isCalled = seeing.commands.some((one) => one.definesFunction === true)
  return name === 'popd' || command.mayBeElsewhere === true || words.slice(1).some((word) => word === '-' || hasPattern(word) || (isCalled && seeing.expand(word).includes('$')) || unseenIn(word, command, folder, seeing) !== null)
}

/** Whether the folder of the line is lost only by a file that is run in this shell or by a function, so that the folders that are known stand for it. */
const isLostByRunningHere = (folder: string | null, seeing: Seeing): boolean =>
  seeing.commands.some((one) => one.definesFunction === true || RUNS_HERE.has(nameOf(effective(one.words)[0] ?? ''))) && !seeing.commands.some((one) => movesUnshown(one, folder, seeing))

const reasonFor = ({ what, listed }: Unseen): string =>
  listed === null || listed === undefined
    ? `it names a place by ${what}, which the line does not show, where a key or the harness's store may be below it: write the value in the line, write a folder with nothing kept below in front of the value, or run the command in such a folder`
    : `it names a place by ${what}, a file of a folder where a key or the harness's store may be below it: list the files of a folder with nothing kept below, or run the command in such a folder`

export function unseenPlaceReason(command: SimpleCommand, words: readonly string[], where: Kept, line: Seeing): string | null {
  const seeing: Seeing = command.isApart === undefined ? line : { ...line, process: command.isApart }
  const opened = withBracesOpened(command, words)
  const filled = new Set([...(command.filled ?? []).map((at) => command.words[at]), ...opened.filled])
  // Braces may make an option of one word and a file of the next, so the places are looked for in the words that they make too.
  const places: readonly Place[] = [...placesOf(command, words, seeing.source), ...placesOf({ ...command, inputs: [] }, opened.words, seeing.source)]
    .filter((place) => place.isInput === true || filled.has(place.word))
    .flatMap((place) => (place.isInput === true ? (bracesOpened(place.path) ?? [place.path]).map((path) => ({ ...place, path })) : [place]))
  const known = where.folders.filter((one) => one !== null)
  for (const { path, isCode } of places) {
    const unseen = unseenIn(path, command, known[0] ?? null, seeing)
    if (unseen === null) continue
    if (isCode !== true && bracesOpened(path) === null) return reasonFor(unseen)
    const folders = known.length > 0 && isLostByRunningHere(known[0] as string, seeing) ? known : where.folders
    if (mayName(path, isCode === true ? 0 : unseen.at, { ...where, folders }, seeing, unseen.listed)) return reasonFor(unseen)
  }
  return null
}
