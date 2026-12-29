import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, writeJson } from '../store.ts'
import { isMessageId } from '../talk/store.ts'

/**
 * The `setStatus` and `assign` decisions this runtime completed, by envelope id (agency#5607): `<state>/task-changes/<id>.json`. The same id again is answered and
 * writes nothing, so that a decision that was applied and whose answer was lost is not refused after the board has moved on.
 */
export const KEEP_DONE_MS = (7 * 24 * 60 + 5) * 60_000

const dirOf = (stateDir: string): string => join(stateDir, 'task-changes')
export const changeLockOf = (stateDir: string, id: string): string => join(dirOf(stateDir), `${id}.lock`)
const fileOf = (stateDir: string, id: string): string => join(dirOf(stateDir), `${id}.json`)

const begunOf = (stateDir: string, id: string): string => join(dirOf(stateDir), `${id}.begun`)

export const ensureChanges = (stateDir: string): void => {
  mkdirSync(dirOf(stateDir), { recursive: true, mode: 0o700 })
}

export function isDone(stateDir: string, id: string, now: Date): boolean {
  if (!isMessageId(id)) return false
  const record = readJson<{ readonly id?: unknown; readonly at?: unknown } | null>(fileOf(stateDir, id), null)
  return record !== null && record.id === id && typeof record.at === 'string' && now.getTime() - Date.parse(record.at) <= KEEP_DONE_MS
}

export function markDone(stateDir: string, id: string, now: Date): void {
  ensureChanges(stateDir)
  writeJson(fileOf(stateDir, id), { id, at: now.toISOString() })
}

/** An `assign` makes two writes. That one had begun is kept apart from its notice, which a task that no agent of the team holds does not have. */
export function markBegun(stateDir: string, id: string): void {
  ensureChanges(stateDir)
  writeJson(begunOf(stateDir, id), { id })
}

export const isBegun = (stateDir: string, id: string): boolean => readJson<{ readonly id?: unknown } | null>(begunOf(stateDir, id), null)?.id === id

/** Drops what is older than it is kept, with the locks beside it. Never fails the call. */
export function pruneDone(stateDir: string, now: Date): void {
  try {
    const dir = dirOf(stateDir)
    for (const name of readdirSync(dir)) {
      // A file is written after the decision it is for was made, so one that is older by the clock of the file system is past its time.
      if (statSync(join(dir, name)).mtimeMs < now.getTime() - KEEP_DONE_MS) rmSync(join(dir, name), { recursive: true, force: true })
    }
  } catch {
    // The next call tries again.
  }
}
