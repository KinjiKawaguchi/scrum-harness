import { SCRUM_CLI } from '../cli-path.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { labelOf } from './ref.ts'
import type { TicketSession } from './sessions.ts'

/**
 * M-TICKET-WORKTREE: the session made for a ticket has ended, and its worktree holds work that is not committed and pushed, so a refresh keeps it instead of
 * removing it. Medium, so the TechLead hears of it. It goes away when the work is committed and pushed (or thrown away) and a refresh removes the worktree.
 */
export function lintTicketWorktrees(sessions: readonly TicketSession[]): readonly Finding[] {
  return sessions
    .filter((session) => session.keptWorktreeSince !== undefined)
    .map((session) =>
      makeFinding({
        rule: 'M-TICKET-WORKTREE',
        subject: session.name,
        severity: 'medium',
        message: `The session for ${labelOf(session.ticket)} has ended, and its worktree ${session.worktree} (branch ${session.branch}) holds work that is not committed and pushed (found ${session.keptWorktreeSince})`,
        fix: `Look at it with git -C ${session.worktree} status; commit and push what is worth keeping, and discard the rest. ${SCRUM_CLI} refresh then removes the worktree`,
      }),
    )
}
