/**
 * Which notes of a drop folder are read. Another account writes into the folder, so how many there are is not the harness's to say: one reading takes so many and
 * no more, half of them the newest and half the oldest, so that what keeps arriving does not keep the older ones waiting. A folder put there is no note and takes
 * no place among them.
 */
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { removeDropEntry } from '../store.ts'
import { latestPerName } from './drop-notes.ts'

/** The most notes one reading takes: a machine runs a few dozen sessions. */
export const MOST_NOTES = 500

/** Where a reader of a drop folder says what it did not read. */
export type Report = (text: string) => void

export type Taken = {
  readonly names: readonly string[]
  /** Whether the folder holds more than one reading takes: then a note that is taken and not used is to go, so that those behind it are read */
  readonly isOver: boolean
}

/** Which file stood at a path when it was looked at: a note written again is another. */
export type Seen = { readonly ino: number; readonly mtimeMs: number }

export function seenAt(path: string): Seen | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  return stat === undefined ? undefined : { ino: stat.ino, mtimeMs: stat.mtimeMs }
}

/** Removes the file at `path` only while it is the one that was seen, so that what was written after the reading stays for the next. */
export function removeAsRead(path: string, seen: Seen | undefined): void {
  const now = seenAt(path)
  if (seen !== undefined && now !== undefined && now.ino === seen.ino && now.mtimeMs === seen.mtimeMs) removeDropEntry(path)
}

/** The names in a folder of what is not a folder itself. None when it cannot be listed. */
export function filesIn(dir: string): readonly string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((entry) => !entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return []
  }
}

/** The names of the notes to read now: all of them, or when there are more than one reading takes, the newest and the oldest. */
export function notesToRead(dir: string, report: Report = () => undefined, most: number = MOST_NOTES): Taken {
  const names = filesIn(dir).filter((name) => name.endsWith('.json'))
  if (names.length <= most) return { names, isOver: false }
  report(`${dir} holds ${names.length} notes: the newest and the oldest, ${most} in all, are read, and the rest wait`)
  const newestFirst = names.map((name) => ({ name, at: seenAt(join(dir, name))?.mtimeMs ?? 0 })).toSorted((one, other) => other.at - one.at)
  const older = Math.floor(most / 2)
  return { names: [...newestFirst.slice(0, most - older), ...newestFirst.slice(newestFirst.length - older)].map(({ name }) => name), isOver: true }
}

/** One note as a reading took it: `note` is `null` when it is not used, and `seen` is absent when there is nothing left to remove. */
export type TakenNote<T> = { readonly file: string; readonly note: T | null; readonly seen: Seen | undefined }

/**
 * For a folder that holds more than one reading takes: what this reading took and does not need goes, so that what waits behind it is read at a later one. That is
 * every note that is not used, and of the used ones all but the latest of each name. Answers with the ones that stay.
 */
export function clearTaken<T extends { readonly name: string }>(dir: string, taken: readonly TakenNote<T>[], timeOf: (note: T) => string): readonly T[] {
  const kept = latestPerName(taken.flatMap(({ note }) => (note === null ? [] : [note])), timeOf)
  const staying = new Set(kept)
  for (const { file, note, seen } of taken) {
    if (note === null || !staying.has(note)) removeAsRead(join(dir, file), seen)
  }
  return kept
}
