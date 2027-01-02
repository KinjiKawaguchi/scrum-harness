/**
 * The copy that the account whose agents are judged reads: what the judgement before a tool call needs, written by the account that owns the harness's state into a
 * folder of its own. The writer and the reader hold a file to the same length, so that a copy that has grown past it is not put in place of the one that is read.
 */
import { chmodSync, closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, type Stats } from 'node:fs'
import { basename, join } from 'node:path'
import { readBounded } from '../store.ts'
import { FIELD_LISTS } from './fields.ts'

const MEBIBYTE = 1024 * 1024

/**
 * The files of the copy, and the most bytes each holds. Both are there whenever the copy is, also when they say there is nothing. What answers a call together is in
 * one file, so that parts of different writings are never put together; the board is apart, since it is large and changes on its own. The name of each says which
 * lists of fields it was written for, so that a new program writes beside the files an older one still reads, and nothing is refused while the two change places.
 */
const OF_LISTS = FIELD_LISTS.slice(0, 12)

export const VIEW_FILES = {
  settings: { file: `settings-${OF_LISTS}.json`, limit: 2 * MEBIBYTE },
  board: { file: `board-${OF_LISTS}.json`, limit: 8 * MEBIBYTE },
} as const

export type ViewName = keyof typeof VIEW_FILES

/** The owner writes, and the group of the folder, which is the two accounts alone, reads. */
const FILE_MODE = 0o640
const GROUP_OR_OTHERS_WRITE = 0o022
/** How often a file that is replaced while it is opened is opened again. */
const OPENINGS = 5

const textOf = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

export type Written = 'written' | 'unchanged' | 'too long' | 'overtaken'

/**
 * What bin/scrum reads of a team judged from a copy: the lines of the state folder's own file (hooks/dispatch-lines.ts), and those the copy adds to them. Each
 * program writes under the name of its own folder and its bin/scrum reads that name alone: what one of them leaves out of node another may have node asked about.
 */
const SHELL_NAME = 'shell-patterns'
export const SHELL_FILE = `${SHELL_NAME}-${basename(join(import.meta.dirname, '..', '..'))}`

/** The file takes the place of the one there whole, and only while the writer's lock is its own. */
function putText(path: string, text: string, isStillOurs: () => boolean): Written {
  if (textOf(path) === text) return 'unchanged'
  const temporary = `${path}.${process.pid}.tmp`
  rmSync(temporary, { force: true })
  writeFileSync(temporary, text, { flag: 'wx', mode: FILE_MODE })
  // A mode given to the write is cut by the umask; setting it after is not.
  chmodSync(temporary, FILE_MODE)
  if (!isStillOurs()) {
    rmSync(temporary, { force: true })
    return 'overtaken'
  }
  renameSync(temporary, path)
  return 'written'
}

/**
 * Taken away before the copy changes, those of every program, so that no looser file of before is beside settings that became stricter: without one the shell asks
 * node.
 */
export function removeShellCopies(dir: string): void {
  for (const one of readdirSync(dir).filter((name) => name.startsWith(SHELL_NAME))) rmSync(join(dir, one), { force: true })
}

export function writeShellCopy(dir: string, text: string, isStillOurs: () => boolean): Written {
  return putText(join(dir, SHELL_FILE), text, isStillOurs)
}

/**
 * Puts a value in the copy, whole. One that is longer than the file may be is not written, and what was there stays. `isStillOurs` is asked right before the file
 * takes the place of the one there: a writer whose lock was taken over puts nothing down, for what it read may be older than what is there.
 */
export function writeViewFile(dir: string, name: ViewName, value: unknown, isStillOurs: () => boolean = () => true): Written {
  const { file, limit } = VIEW_FILES[name]
  const text = `${JSON.stringify(value)}\n`
  if (Buffer.byteLength(text) > limit) return 'too long'
  return putText(join(dir, file), text, isStillOurs)
}

const modifiedAt = (path: string): number => lstatSync(path).mtimeMs

/**
 * Removes the copies that programs older than the one before wrote. The files of this program stay, and of the others the one of each name written last, which is
 * that of the program before: a session that still runs it, or a machine that is taken back to it, finds its files.
 */
export function pruneViewFiles(dir: string): void {
  for (const [name, { file }] of Object.entries(VIEW_FILES)) {
    const isOfThisName = (one: string): boolean => one.startsWith(`${name}-`) && /^[a-z]+-[0-9a-f]{12}\.json$/.test(one)
    const others = readdirSync(dir).filter((one) => isOfThisName(one) && one !== file)
    for (const old of others.toSorted((one, other) => modifiedAt(join(dir, other)) - modifiedAt(join(dir, one))).slice(1)) rmSync(join(dir, old), { force: true })
  }
}

export type ViewRead = { readonly value: unknown } | { readonly problem: string }

/** Why an account other than root or `owners` could change what a folder leads to, by every name on the way to it, or null. */
export type FolderCheck = (folder: string, owners: readonly number[]) => string | null

const isOfTheWriter = (stat: Stats, owner: number): boolean => stat.isFile() && stat.nlink === 1 && stat.uid === owner && (stat.mode & GROUP_OR_OTHERS_WRITE) === 0

const openToRead = (path: string): number => openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)

/** What one opening gives: `null` when the file was replaced between the opening and the look at it, so that it has no name left. */
function readOpened(path: string, owner: number, limit: number, open: (path: string) => number): ViewRead | null {
  let descriptor: number | null = null
  try {
    descriptor = open(path)
    const stat = fstatSync(descriptor)
    if (stat.nlink === 0) return null
    if (!isOfTheWriter(stat, owner)) return { problem: `${path} is not a file that the account of the harness alone can have written` }
    const text = stat.size > limit ? null : readBounded(descriptor, stat.size)
    return text === null ? { problem: `${path} is longer than it may be` } : { value: JSON.parse(text) as unknown }
  } catch {
    return { problem: `${path} cannot be read` }
  } finally {
    if (descriptor !== null) closeSync(descriptor)
  }
}

/**
 * A file of the copy, taken only as `owner` alone can have made it: in a folder that root or that account alone can change, opened without following a link, and
 * checked on the descriptor. What is wrong is said with the file's name and nothing of what it holds. `open` is how it is opened (a test replaces the file then).
 */
export function readViewFile(dir: string, name: ViewName, owner: number, folderProblem: FolderCheck, open: (path: string) => number = openToRead): ViewRead {
  const folder = folderProblem(dir, [0, owner])
  if (folder !== null) return { problem: folder }
  const { file, limit } = VIEW_FILES[name]
  const path = join(dir, file)
  for (let opening = 0; opening < OPENINGS; opening += 1) {
    const read = readOpened(path, owner, limit, open)
    if (read !== null) return read
  }
  return { problem: `${path} is replaced faster than it can be read` }
}
