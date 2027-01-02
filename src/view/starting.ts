/**
 * The ticket sessions whose window is being opened. The copy has to name a session before its window is there, and the record of the ticket sessions cannot hold it
 * yet: a refresh that saw a recorded session with no window would take it for one that is over. An entry holds what the judgement reads of a session, and when it was
 * started.
 */
import { join } from 'node:path'
import { readRecords, withLock, writeJson, type Paths } from '../store.ts'
import type { TicketSession } from '../tickets/sessions.ts'
import { locateView } from './location.ts'

export type Starting = Pick<TicketSession, 'name' | 'ticket' | 'repo' | 'worktree' | 'startedAt'>

/** The lock of the copy and of this list, in the state folder. */
export const VIEW_LOCK = 'view.lock'

const LOCK_WAIT_MS = 2000

export const readStarting = (p: Paths): readonly Starting[] => readRecords<Starting>(p.ticketStarting)

/** Why the list could not be changed, or null. Nothing is done for a team with no copy. */
function change(p: Paths, changed: (list: readonly Starting[]) => readonly Starting[]): string | null {
  if (locateView(p.viewMarker, p.dir) === null) return null
  try {
    const held = withLock(join(p.dir, VIEW_LOCK), LOCK_WAIT_MS, () => writeJson(p.ticketStarting, changed(readStarting(p))))
    return held === null ? 'another writing of the copy holds its lock' : null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export function addStarting(p: Paths, { name, ticket, repo, worktree, startedAt }: TicketSession): string | null {
  const entry: Starting = { name, ticket, worktree, startedAt, ...(repo === undefined ? {} : { repo }) }
  return change(p, (list) => [...list.filter((one) => one.name !== name), entry])
}

export function removeStarting(p: Paths, name: string): string | null {
  return change(p, (list) => list.filter((one) => one.name !== name))
}
