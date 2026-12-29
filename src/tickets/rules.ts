import { label } from '../board/rules.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import { SCRUM_CLI } from '../cli-path.ts'
import { isAssignedTo, shortRepo, teamMemberNamed, type Config } from '../config.ts'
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

export const isRunning = (session: TicketSession): boolean => session.deadSince === undefined && session.keptWorktreeSince === undefined && session.isHandedOver !== true

/** The board item of the ticket a session was made for: the same repository (and owner, when the ticket was named with one) and number. */
export function itemOf(session: TicketSession, items: readonly BoardItem[]): BoardItem | undefined {
  const { owner, repo, number } = session.ticket
  return items.find((item) => item.kind === 'issue' && item.number === number && shortRepo(item.repo) === repo && (owner === undefined || item.repo.split('/')[0] === owner))
}

/**
 * The way out of M-TICKET-STATE, as commands that run: an item that is not In Progress is moved with `--status-only` (it writes the Status alone, so it works for a Worker the
 * Assigned to field has no option for); one that is In Progress without an assignee needs the option in the field, and then `take`.
 */
function fixOf(ref: string, kind: 'status' | 'no-assignee' | 'other-assignee', member: string | undefined): string {
  const who = member ?? '<the member who works on it>'
  const option = `add its option to the board's Assigned to field (and its id where the scripts keep one)`
  if (kind === 'status') return `${SCRUM_CLI} board take ${ref} --as ${who} --status-only: it sets In Progress and leaves the assignee. To have the member as assignee too, ${option}, then ${SCRUM_CLI} board take ${ref} --as ${who}`
  if (kind === 'no-assignee') return `add the option for ${who} to the board's Assigned to field (and its id where the scripts keep one), then ${SCRUM_CLI} board take ${ref} --as ${who}: it sets the assignee`
  return `${SCRUM_CLI} board take ${ref} --as ${who}: it sets In Progress and the assignee. If the board has no option for the member in its Assigned to field, ${option}`
}

/**
 * M-TICKET-STATE: a session made for a ticket is running (it has not stopped, ended, or been handed over), and its board item is not In Progress, or is
 * assigned to someone who is no member of the team (a login of GitHub, nobody), or to a member other than the one the session was started for. Work in progress has one owner who is working on it, and the session is that
 * work. It goes away when the item is In Progress and a member of the team holds it. A closed issue is left to end.
 */
export function lintTicketState(sessions: readonly TicketSession[], snapshot: Snapshot | null, config: Config): readonly Finding[] {
  const items = snapshot?.items ?? []
  return sessions.filter(isRunning).flatMap((session) => {
    const item = itemOf(session, items)
    if (item === undefined || item.state === 'CLOSED') return []
    const ref = labelOf(session.ticket)
    const found = stateProblem(item, session, config)
    if (found === null) return []
    const fix = found.kind === 'taken-over' ? `stop the session ${session.name} (it may hold work that is not pushed: look at its window first), or give the item back to ${session.member}` : fixOf(ref, found.kind, session.member)
    return [makeFinding({ rule: 'M-TICKET-STATE', subject: session.name, severity: 'medium', message: `The session ${session.name} is running for ${ref}, but ${found.problem}`, fix })]
  })
}

/** What is wrong with the board item of a running session, and what kind of way out it has; null when nothing is. */
function stateProblem(item: BoardItem, session: TicketSession, config: Config): { readonly problem: string; readonly kind: 'status' | 'no-assignee' | 'other-assignee' | 'taken-over' } | null {
  if (item.status !== config.statuses.doing) return { problem: `its item is ${item.status ?? 'without a Status'}, not ${config.statuses.doing}`, kind: 'status' }
  if (item.assignee === null) return { problem: `its item has no assignee on the board${session.member === undefined ? '' : `: the Assigned to field probably has no option named ${session.member}`}`, kind: 'no-assignee' }
  if (teamMemberNamed(config, item.assignee) === undefined) return { problem: `its item is assigned to ${item.assignee}, who is no member of the team`, kind: 'other-assignee' }
  if (session.member !== undefined && !isAssignedTo(item.assignee, session.member)) return { problem: `its item is now assigned to ${item.assignee}, not to ${session.member}, who started the session: ${item.assignee} and the session work on the same ticket`, kind: 'taken-over' }
  return null
}

/**
 * The labels of the items a running ticket session works on. An item In Progress with no assignee that one of them holds is said by M-TICKET-STATE (with what to do about
 * the board's field), so B-DOING-NO-ASSIGNEE does not say it a second time, at a higher severity.
 */
export function itemsHeldBySession(sessions: readonly TicketSession[], snapshot: Snapshot | null): ReadonlySet<string> {
  const items = snapshot?.items ?? []
  return new Set(sessions.filter(isRunning).flatMap((session) => itemOf(session, items) ?? []).map(label))
}
