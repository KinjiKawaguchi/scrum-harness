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
