/** The lock of the copy and of the list of the starting sessions, in the state folder. */
import { join } from 'node:path'
import { holdsLock, withLock } from '../store.ts'

const VIEW_LOCK = 'view.lock'

const LOCK_WAIT_MS = 2000

/**
 * A lock held this long is taken over, also when a process runs under the number in it: that of a writer that hangs, or another process that was given the number of
 * one that is gone. One writing of a board of 3000 items took 0.3 s at the longest, measured on a loaded machine, so this is some 200 times that.
 */
export const STALE_LOCK_MS = 60_000

/**
 * Runs `work` under the lock. A writer that slept past `STALE_LOCK_MS` may find another one's writing in place of what it read, so `work` asks `isStillOurs` right
 * before it puts anything down. Null when the lock could not be had, and `work` did not run.
 */
export function withViewLock<T>(stateDir: string, work: (isStillOurs: () => boolean) => T): { readonly value: T } | null {
  const path = join(stateDir, VIEW_LOCK)
  return withLock(path, LOCK_WAIT_MS, () => work(() => holdsLock(path)), { staleAfterMs: STALE_LOCK_MS })
}
