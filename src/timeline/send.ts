/**
 * Sends the changes a session's queue holds, one batch at a time and one sender a session. What the node does not take for now stays, and goes with the next
 * change.
 */
import { releaseLock, tryLock } from '../store.ts'
import type { TimelineSender, TimelineOutcome } from '../ports/timeline.ts'
import { readQueue, updateQueue } from './queue.ts'

/** The most changes of one batch (Agency's docs/protocol.md, "Ids and texts"). */
export const BATCH_CHANGES = 100

/** Sends until the queue is empty or the node takes no more for now. Gives what stopped it, or null when nothing did. */
function sendAll(path: string, session: string, send: TimelineSender): TimelineOutcome | null {
  for (;;) {
    const queue = readQueue(path)
    const changes = queue?.pending.slice(0, BATCH_CHANGES) ?? []
    const last = changes.at(-1)
    if (queue === null || last === undefined) return null
    const outcome = send(queue.name, { session, changes })
    // A batch the node cannot read will never be taken: it goes, and the ones after it are still sent.
    if (outcome !== 'taken' && outcome !== 'refused') return outcome
    const written = updateQueue(path, (now) => (now === null ? null : { ...now, pending: now.pending.filter((change) => change.seq > last.seq) }))
    if (written === null) return 'later'
  }
}

export function drain(path: string, session: string, send: TimelineSender): TimelineOutcome | null {
  const lock = `${path}.sending`
  for (;;) {
    // Another sender of this session reads the queue again before it ends, and takes what is here now.
    if (!tryLock(lock)) return null
    let stopped: TimelineOutcome | null
    try {
      stopped = sendAll(path, session, send)
    } finally {
      releaseLock(lock)
    }
    // A change added after the last read, whose own sender found the lock held.
    if (stopped !== null || (readQueue(path)?.pending.length ?? 0) === 0) return stopped
  }
}
