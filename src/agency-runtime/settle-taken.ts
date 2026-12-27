import { loadSnapshot } from '../board/snapshot.ts'
import type { Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import { allTaken, dropTaken, pruneTaken, readTaken, releaseTaken, takenDirOf } from '../notices/task-taken.ts'
import { logError, withLock, type Paths } from '../store.ts'
import { changeLockOf, ensureChanges } from './change-store.ts'
import { stateOf } from './task-state.ts'

/** How long after a notice was held a read of the board is taken to show what became of its change: longer than a call can still be writing, also one whose answer was lost. */
export const HELD_MS = 10 * 60_000

/** Settles one notice. A try of the same decision holds the lock of its change between its notice and its writes, and the notice is then left for the next refresh. */
function settle(p: Paths, config: Config, snapshot: Snapshot, id: string, now: Date): void {
  withLock(changeLockOf(p.dir, id), 0, () => {
    const dir = takenDirOf(p.dir)
    const notice = readTaken(dir, id)
    if (notice === null || notice.released !== undefined || Date.parse(snapshot.fetchedAt) < Date.parse(notice.heldAt) + HELD_MS) return
    const item = snapshot.items.find((one) => one.itemId === notice.itemId)
    if (item === undefined) return releaseTaken(dir, id, { ...notice.before, how: 'gone' }, [], now)
    const state = stateOf(item, config)
    if (state.status === notice.before.status && state.assignee === notice.before.assignee) dropTaken(dir, id)
    else releaseTaken(dir, id, { ...state, how: 'unfinished' }, [], now)
  })
}

/**
 * A change that stopped halfway and was not tried again still tells: a notice still held is dropped when a read of the board made `HELD_MS` or more after it says
 * what it said before (nothing was changed), and otherwise released to its readers as not completed, with what the board says. Never fails the refresh.
 */
export function settleTaken(p: Paths, config: Config, now: Date): void {
  try {
    const dir = takenDirOf(p.dir)
    const snapshot = loadSnapshot(p)
    // The locks of the changes stand there, also for a team that has made none.
    ensureChanges(p.dir)
    if (snapshot !== null) for (const notice of allTaken(dir)) settle(p, config, snapshot, notice.id, now)
    pruneTaken(dir, now)
  } catch (error) {
    logError(p, 'task notices', error)
  }
}
