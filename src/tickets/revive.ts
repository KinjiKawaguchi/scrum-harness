import { existsSync } from 'node:fs'
import type { Config } from '../config.ts'
import type { Ports, TicketRead } from '../ports/index.ts'
import { overLimit } from './dispatch.ts'
import { launchSession, type TicketDeps } from './launch.ts'
import { labelOf } from './ref.ts'
import type { Resolved } from './resolve.ts'
import { readTicketSessions, saveTicketSessions, withSession, type TicketSession } from './sessions.ts'

/** How many times a session is started again within an hour: a session that stops again and again has a cause a new start does not remove. */
export const MOST_RESTARTS_PER_HOUR = 3
const HOUR_MS = 60 * 60_000

/** One run starts again no more than this many sessions: after a restart of the machine every session has stopped, and each takes memory as it starts. */
export type ReviveBudget = { revived: number }
export const MOST_REVIVED_PER_RUN = 1

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 200)

const markDead = (path: string, session: TicketSession, now: Date, reason: string, recent: readonly string[]): void =>
  saveTicketSessions(path, withSession(readTicketSessions(path), { ...session, restarts: recent, deadSince: session.deadSince ?? now.toISOString(), deadReason: reason }))

/**
 * A session whose window is gone (or holds only a shell) while its ticket is open and nothing is handed over: started again on its branch and worktree as they
 * are, told to go on from there. Held back, with the reason, while a session was started again in this run already, while the machine is over its limits, and
 * after `MOST_RESTARTS_PER_HOUR` starts in an hour. A session that cannot be started again is marked, and the finding M-TICKET-DEAD stands while it is.
 * The line to tell, or null when there is nothing new to tell.
 */
export function revive(config: Config, ports: Ports, deps: TicketDeps, session: TicketSession, found: Resolved, read: TicketRead, budget: ReviveBudget): string | null {
  const ticket = config.launch?.ticket
  const path = deps.paths?.ticketSessions
  if (ticket === undefined || path === undefined) return null
  const now = deps.now()
  const recent = (session.restarts ?? []).filter((at) => now.getTime() - Date.parse(at) < HOUR_MS)
  const label = `${session.name}: ${labelOf(session.ticket)}`
  if (recent.length >= MOST_RESTARTS_PER_HOUR) {
    const isNew = session.deadSince === undefined
    markDead(path, session, now, `it stopped ${recent.length} times in the last hour, and is not started again until an hour has passed since the first`, recent)
    return isNew ? `${label} has stopped ${recent.length} times in the last hour; it is not started again until an hour has passed since the first` : null
  }
  if (budget.revived >= MOST_REVIVED_PER_RUN) return `${label} has stopped; it is started again at a later refresh (one session is started again in a run)`
  const limit = ticket.dispatch === undefined ? null : overLimit(ticket.dispatch, ports, ticket.worktrees, existsSync)
  if (limit !== null) return `${label} has stopped; it is not started again while ${limit}`
  budget.revived += 1
  const text = launchSession(config, ports, deps, { found, branch: session.branch, read, base: session.base, from: session.branch, restarted: true, ...(session.baseSha === undefined ? {} : { baseSha: session.baseSha }), ...(session.member === undefined ? {} : { member: session.member }), isDryRun: false })
  const started = readTicketSessions(path).find((one) => one.name === session.name)
  if (started === undefined || started.startedAt === session.startedAt) {
    markDead(path, session, now, text.slice(0, 200), recent)
    return `${label} has stopped and could not be started again: ${text.slice(0, 300)}`
  }
  try {
    saveTicketSessions(path, withSession(readTicketSessions(path), { ...started, restarts: [...recent, now.toISOString()] }))
  } catch (error) {
    return `${label} is started again, but its record could not be written: ${message(error)}`
  }
  return `${label} had stopped and is started again\n${text}`
}
