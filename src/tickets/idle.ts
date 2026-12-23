import { lastTouchedAt } from '../board/untouched.ts'
import type { Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { Ports } from '../ports/index.ts'
import { livenessOf } from './liveness-config.ts'
import { labelOf } from './ref.ts'
import { isRunning, itemOf } from './rules.ts'
import { readTicketSessions, saveTicketSessions, withSession, type TicketSession } from './sessions.ts'

const MINUTE_MS = 60_000

const times = (values: readonly (string | undefined)[]): readonly number[] => values.flatMap((value) => (value === undefined ? [] : [Date.parse(value)])).filter((time) => !Number.isNaN(time))

/**
 * When something last changed for a running session: the newest of its start (or the last time a refresh started it again), the commit its branch ends at, and the last update
 * of its issue and of the pull requests that close it. Null when none of them says.
 */
export function lastChangeOf(session: TicketSession, board: Pick<Snapshot, 'items'> | null): Date | null {
  const items = board?.items ?? []
  const item = itemOf(session, items)
  const touched = item === undefined ? null : lastTouchedAt(item, items)
  const all = [...times([session.startedAt, ...(session.restarts ?? []), session.commitAt]), ...(touched === null ? [] : [touched.getTime()])]
  return all.length === 0 ? null : new Date(Math.max(...all))
}

/**
 * M-TICKET-IDLE: a running ticket session (it has not stopped, ended or been handed over, and its window does not show an unanswered question, which M-TICKET-PROMPT says) has
 * had no change for `launch.ticket.liveness.idleMinutes` (120): no update of its issue or of a pull request that closes it, and no new commit on its branch. Medium: its work
 * stands still and nobody has been told. It goes away at the next change, or when the session ends. Its words name the time of the last change and not how long ago it was, so that they
 * stay the same while the session stands still: the lead of the ticket's team is told again when the words change.
 */
export function lintTicketIdle(sessions: readonly TicketSession[], board: Pick<Snapshot, 'items'> | null, config: Config, now: Date): readonly Finding[] {
  const { idleMinutes } = livenessOf(config.launch?.ticket?.liveness)
  return sessions.filter(isRunning).flatMap((session) => {
    const item = itemOf(session, board?.items ?? [])
    if (item?.state === 'CLOSED' || session.waiting?.isReported === true) return []
    const last = lastChangeOf(session, board)
    if (last === null || now.getTime() - last.getTime() < idleMinutes * MINUTE_MS) return []
    return [
      makeFinding({
        rule: 'M-TICKET-IDLE',
        subject: session.name,
        severity: 'medium',
        message: `The session ${session.name} for ${labelOf(session.ticket)} has changed nothing since ${last.toISOString()} (no update of its issue or pull request, and no new commit on ${session.branch})`,
        fix: `Look at its window (tmux) and ask what it is doing; if it is stuck, close the window: the next refresh starts the session again. Closing the ticket ends it`,
      }),
    ]
  })
}

/** At a refresh: keeps the time of the commit the session's branch ends at in its record, so that the lint can tell that the session changed something. Does nothing when it is the same or cannot be read. */
export function noteCommit(ports: Ports, session: TicketSession, path: string): void {
  const time = ports.worktrees.headCommittedAt(session.worktree)
  if (time === null || time === session.commitAt) return
  const current = readTicketSessions(path).find((one) => one.name === session.name)
  if (current !== undefined) saveTicketSessions(path, withSession(readTicketSessions(path), { ...current, commitAt: time }))
}
