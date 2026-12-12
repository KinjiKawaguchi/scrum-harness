import { SCRUM_CLI } from '../cli-path.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { ORPHAN_MINUTES, type Orphans } from './orphans.ts'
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

/**
 * M-TICKET-DEAD: a ticket session stopped before its ticket was done, and a refresh could not start it again (it stopped three times in the last hour, or the start
 * was refused). High: the ticket's work stands still and the board says it is In Progress. It goes away when the session runs again or the ticket ends.
 */
export function lintTicketDead(sessions: readonly TicketSession[]): readonly Finding[] {
  return sessions
    .filter((session) => session.deadSince !== undefined)
    .map((session) =>
      makeFinding({
        rule: 'M-TICKET-DEAD',
        subject: session.name,
        severity: 'high',
        message: `The session for ${labelOf(session.ticket)} has stopped and is not running (since ${session.deadSince}): ${session.deadReason ?? 'it could not be started again'}`,
        fix: `Look at why it stops (its worktree ${session.worktree}, branch ${session.branch}); ${SCRUM_CLI} ticket start ${labelOf(session.ticket)} starts it again once the cause is gone, or end it by closing the ticket`,
      }),
    )
}

/**
 * M-TICKET-PROMPT: the window of a ticket session shows a question and has not changed, and no answer is set for it (or the answer did not clear it). High: the
 * session waits for a person and does nothing meanwhile. It goes away when the window shows something else.
 */
export function lintTicketPrompt(sessions: readonly TicketSession[]): readonly Finding[] {
  return sessions
    .filter((session) => session.waiting?.isReported === true)
    .map((session) =>
      makeFinding({
        rule: 'M-TICKET-PROMPT',
        subject: session.name,
        severity: 'high',
        message: `The window of the session for ${labelOf(session.ticket)} has shown a question since ${session.waiting?.since} and waits for an answer`,
        fix: `Look at the window (tmux) and answer it; to have the harness answer such a question, add its words and the keys to launch.ticket.liveness.answers`,
      }),
    )
}

/**
 * M-TICKET-ORPHAN: a board item is In Progress for the member the team's ticket sessions are started for, and no session works on it (its record is gone and it has
 * no window) for an hour (ORPHAN_MINUTES). Medium: the work is claimed on the board and nobody does it. It goes away when a session exists again or the item moves.
 */
export function lintTicketOrphans(orphans: Orphans, now: Date): readonly Finding[] {
  return Object.entries(orphans)
    .filter(([, since]) => now.getTime() - Date.parse(since) >= ORPHAN_MINUTES * 60_000)
    .map(([ref, since]) =>
      makeFinding({
        rule: 'M-TICKET-ORPHAN',
        subject: ref,
        severity: 'medium',
        message: `${ref} is In Progress for the member the ticket sessions are started for, and no session works on it (seen since ${since})`,
        fix: `${SCRUM_CLI} ticket start ${ref} starts a session for it, or move the item back to Next on the board so the dispatch takes it`,
      }),
    )
}

/**
 * M-TICKET-IMPORT-FOLDER: a folder in `launch.ticket.trustedImports` is not there, so it trusts nothing and a session whose worktree imports from it is asked about the import.
 * Low: the session is asked, and nothing is approved wrongly.
 */
export function lintImportFolders(missing: readonly string[]): readonly Finding[] {
  return missing.map((folder) =>
    makeFinding({
      rule: 'M-TICKET-IMPORT-FOLDER',
      subject: folder,
      severity: 'low',
      message: `The folder ${folder} in launch.ticket.trustedImports is not on this machine, so it trusts nothing and a ticket session that imports files from there is asked about them`,
      fix: `Write the folder's path as it is on this machine (a link to it is followed), or remove it from launch.ticket.trustedImports`,
    }),
  )
}
