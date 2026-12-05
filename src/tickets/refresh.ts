import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import { endReason, type HandoffRule, type PullRequestState } from './end.ts'
import { labelOf } from './ref.ts'
import { resolveTicket } from './resolve.ts'
import { readTicketSessions, saveTicketSessions, withoutSession, type TicketSession } from './sessions.ts'

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 200)

/** The pull request as the end rule reads it; a handoff label that is not configured never hands anything over. */
const stateOf = (found: Exclude<ReturnType<Ports['tickets']['pullRequestOf']>, 'none' | null>): PullRequestState => ({ state: found.state, labels: found.labels, checks: found.checks })

/**
 * One session's end at a refresh: null when it goes on (or its ticket or pull request could not be read, which is not an end), else the line to print.
 * A finished session is asked to exit; once its window is gone its worktree is removed, unless it holds work that is not committed and pushed, which is
 * kept and named. The record is kept until the worktree is gone, so that the work is not forgotten.
 */
function endOne(config: Config, ports: Ports, session: TicketSession, path: string, rule: HandoffRule | null): string | null {
  const launch = config.launch
  const ticket = launch?.ticket
  if (launch === undefined || ticket === undefined) return null
  const found = resolveTicket(config, ticket, labelOf(session.ticket))
  if ('problem' in found) return null
  const hasWindow = ports.members.windows(launch.tmuxSession)?.includes(session.name) === true
  if (hasWindow) {
    const read = ports.tickets.read(found.repo, session.ticket.number)
    const pr = ports.tickets.pullRequestOf(found.repo, session.branch)
    if (read === null || pr === null) return null
    const reason = endReason({ isTicketOpen: read.isOpen, pr: pr === 'none' ? null : stateOf(pr) }, rule ?? { handoffLabel: '', requiredChecks: [] })
    if (reason === null) return null
    try {
      ports.members.stop(launch.tmuxSession, session.name, 'graceful')
    } catch (error) {
      return `${session.name}: ${labelOf(session.ticket)} is over (${reason}) but the session could not be asked to exit: ${message(error)}`
    }
    return `${session.name}: ${labelOf(session.ticket)} is over (${reason}); the session is asked to exit`
  }
  return removeWorktree(ports, found.repoPath, session, path)
}

/** The worktree of a session whose window is gone: removed with the record when it holds nothing that would be lost, else kept and named. */
function removeWorktree(ports: Ports, repoPath: string, session: TicketSession, path: string): string {
  const state = ports.worktrees.state(session.worktree)
  if (state === 'unfinished') return `${session.name}: the session has ended, and ${session.worktree} holds work that is not committed and pushed: it is kept`
  try {
    if (state === 'clean') ports.worktrees.remove(repoPath, session.worktree)
  } catch (error) {
    return `${session.name}: the worktree ${session.worktree} could not be removed: ${message(error)}`
  }
  saveTicketSessions(path, withoutSession(readTicketSessions(path), session.name))
  return `${session.name}: the session has ended; ${state === 'clean' ? 'its worktree is removed' : 'its worktree is already gone'}`
}

/** The ticket sessions that are over, ended at a refresh. The lines to tell; none when every session goes on. */
export function endTicketSessions(config: Config, ports: Ports, path: string): readonly string[] {
  const ticket = config.launch?.ticket
  if (ticket === undefined) return []
  const rule = ticket.handoffLabel === undefined ? null : { handoffLabel: ticket.handoffLabel, requiredChecks: ticket.requiredChecks }
  return readTicketSessions(path).flatMap((session) => {
    const line = endOne(config, ports, session, path, rule)
    return line === null ? [] : [line]
  })
}
