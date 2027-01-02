/**
 * The ticket sessions whose window is being opened. The copy has to name a session before its window is there, and the record of the ticket sessions cannot hold it
 * yet: a refresh that saw a recorded session with no window would take it for one that is over. An entry holds what the judgement reads of a session, and when it was
 * started.
 */
import { logError, readRecords, writeJson, type Paths } from '../store.ts'
import type { TicketSession } from '../tickets/sessions.ts'
import { isGone, locateView } from './location.ts'
import { withViewLock } from './lock.ts'

export type Starting = Pick<TicketSession, 'name' | 'ticket' | 'repo' | 'worktree' | 'startedAt'>

/** Longer than any start takes: an entry this old that has neither a window nor a record was left by a start that died. */
const ABANDONED_MS = 3_600_000

export const readStarting = (p: Paths): readonly Starting[] => readRecords<Starting>(p.ticketStarting)

/** Why the list could not be changed, or null. Nothing is done for a team with no copy. */
function change(p: Paths, changed: (list: readonly Starting[]) => readonly Starting[]): string | null {
  if (locateView(p.viewMarker, p.dir) === null) return null
  // The lock would make the folder again.
  if (isGone(p.dir)) return 'the state folder of the team is gone'
  try {
    const held = withViewLock(p.dir, (isStillOurs) => {
      const list = changed(readStarting(p))
      if (!isStillOurs()) return 'another writing of the copy took its lock over'
      writeJson(p.ticketStarting, list)
      return null
    })
    return held === null ? 'another writing of the copy holds its lock' : held.value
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

/** For the end of a start, whose answer stays what it is: an entry that could not be taken off is logged, and a later refresh takes it off. */
export function removeStartingAndLog(p: Paths, name: string): void {
  if (isGone(p.dir)) return
  const problem = removeStarting(p, name)
  if (problem === null) return
  try {
    logError(p, 'view', new Error(`${name} stays on the list of the starting sessions: ${problem}`))
  } catch {
    // Nothing else to tell it to.
  }
}

export type Dropped = { readonly names: readonly string[]; readonly problem: string | null }

/**
 * Takes the entries that starts left behind off the list. An entry is kept while its session may still be coming; one that stays although its name is another's (a
 * member's, say) makes that session judged as a ticket session. `knownOf` is asked only when there is an old entry.
 */
export function dropAbandoned(p: Paths, knownOf: () => ((name: string) => boolean) | null, now: Date): Dropped {
  const none: Dropped = { names: [], problem: null }
  const isOld = (one: Starting): boolean => !(now.getTime() - Date.parse(one.startedAt) <= ABANDONED_MS)
  try {
    // A team with no copy keeps no list, and one that was left there stays as it is.
    if (locateView(p.viewMarker, p.dir) === null) return none
    const old = readStarting(p).filter(isOld)
    const isKnown = old.length === 0 ? null : knownOf()
    if (isKnown === null) return none
    const names = old.filter((one) => !isKnown(one.name)).map((one) => one.name)
    if (names.length === 0) return none
    const problem = change(p, (list) => list.filter((one) => !(names.includes(one.name) && isOld(one))))
    return { names: problem === null ? names : [], problem }
  } catch (error) {
    return { names: [], problem: error instanceof Error ? error.message : String(error) }
  }
}
