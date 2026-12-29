/**
 * One session's timeline on this machine: what the node has been told, and the changes it has not taken yet. A hook adds its changes before it returns, so
 * that their `seq` follows the order in which the agent acted; they are sent afterwards (send.ts).
 */
import { join } from 'node:path'
import type { TimelineChange } from '../agency-runtime/bindings/TimelineChange.js'
import { readJson, withLock, writeJson } from '../store.ts'
import { NOTHING_TOLD, planOf, type Change, type Told, type Turned } from './told.ts'

export type Queue = {
  /** The agent's name in the team: its runtime name */
  readonly name: string
  readonly seq: number
  readonly pending: readonly TimelineChange[]
  readonly told: Told
}

/** The most changes kept for a node that does not take them: past this the oldest go, and where the session stands is sent again. */
export const MOST_PENDING = 500

const LOCK_WAIT_MS = 1000

export const emptyQueue = (name: string): Queue => ({ name, seq: 0, pending: [], told: NOTHING_TOLD })

export const queuePath = (dir: string, sessionId: string): string => join(dir, `${sessionId}.json`)

export const readQueue = (path: string): Queue | null => readJson<Queue | null>(path, null)

/** `changes` after those of the queue, each with the next `seq`: the larger of one more than the last and the time in milliseconds. */
function withChanges(queue: Queue, changes: readonly Change[], now: Date): Queue {
  const at = now.toISOString()
  return changes.reduce<Queue>((one, change) => {
    const seq = Math.max(one.seq + 1, now.getTime())
    return { ...one, seq, pending: [...one.pending, { ...change, seq, at }] }
  }, queue)
}

/** The queue after what a hook event turned into. */
export function queued(queue: Queue, turned: Turned, now: Date): Queue {
  const next = withChanges({ ...queue, told: turned.told }, turned.changes, now)
  if (next.pending.length <= MOST_PENDING) return next
  const again = standing(next.told)
  return withChanges({ ...next, pending: next.pending.slice(next.pending.length - MOST_PENDING + again.length) }, again, now)
}

/** The steps and the runs as they stand, which puts right what the changes that are gone had said. */
function standing(told: Told): readonly Change[] {
  return [planOf(told), ...told.runs.map((id): Change => ({ op: 'run', id })), { op: 'running', runs: [...told.runs] }]
}

/**
 * Runs `change` on the session's queue under its lock and writes what it gives. Null when the lock could not be had, or `change` gave nothing to write.
 */
export function updateQueue(path: string, change: (queue: Queue | null) => Queue | null): Queue | null {
  const done = withLock(`${path}.lock`, LOCK_WAIT_MS, () => {
    const next = change(readQueue(path))
    if (next !== null) writeJson(path, next)
    return next
  })
  return done?.value ?? null
}
