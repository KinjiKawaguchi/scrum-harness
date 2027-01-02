import { readJson, writeJson, readRecords } from '../store.ts'
import type { TicketRef } from './ref.ts'

/** A session made for one ticket, as `scrum ticket start` kept it. */
export type TicketSession = {
  /** `app-42`: the window, `SCRUM_NAME`, and the key of this record (made by `sessionNameFor`) */
  readonly name: string
  readonly ticket: TicketRef
  /** The full name of the repository the ticket is of (`owner/name`), as it was resolved when the session was made. A record made before this was kept has none until a refresh writes it (see repo-names.ts) */
  readonly repo?: string
  /** The branch the session works on, and the one it was made from */
  readonly branch: string
  readonly base: string
  /** The worktree the harness made for it, which it removes when the session ends */
  readonly worktree: string
  /** The member it works for (who started it: `--as`, the dispatch's `as`), when one was named; the org chart shows the session under it */
  readonly member?: string
  /** The operating-system user it runs as, when it is not the harness's own: what that user wrote in the drop folders counts for this session and no other */
  readonly user?: string
  /** The funding source it runs on, when the node named one */
  readonly source?: string
  readonly startedAt: string
  /** Its pull request was handed over to the merge daemon and the session was asked to exit: the record stays to take the pull request back if the daemon gives it back */
  readonly isHandedOver?: boolean
  /** When a refresh first found the worktree of this ended session holding work that is not committed and pushed: the finding M-TICKET-WORKTREE stands while it is set */
  readonly keptWorktreeSince?: string
  /** When a refresh started this session again after it had stopped (the last hour's only): no more than a few starts an hour are made */
  readonly restarts?: readonly string[]
  /** When the commit its worktree's branch ends at was made, as the last refresh read it: a sign that the session changed something */
  readonly commitAt?: string
  /** When a refresh first found the session stopped and could not start it again (or would not start it a fourth time in an hour), and why: the finding M-TICKET-DEAD stands while it is set */
  readonly deadSince?: string
  readonly deadReason?: string
  /** The question the session's window has shown without change since `since` (as `fingerprint` tells), for the watch of prompts */
  readonly waiting?: SessionWait
}

/**
 * A window that shows a question and does not change. `isAnswered`: the harness pressed the keys the team set for it. `isReported`: it is still there after that, or no answer is set for it: the finding M-TICKET-PROMPT stands.
 * `isLeadTold`: the node took the agent message to `launch.ticket.liveness.lead` about it, which is not sent again for this question; `leadProblem`: why the last try did not reach it (told once for each reason).
 */
export type SessionWait = { readonly since: string; readonly fingerprint: string; readonly isAnswered?: boolean; readonly isReported?: boolean; readonly isLeadTold?: boolean; readonly leadProblem?: string }

export const readTicketSessions = (path: string): readonly TicketSession[] => readJson<readonly TicketSession[]>(path, [])

/** The record with the session added; one of the same name is replaced (a session that is started again for its ticket). */
export const withSession = (sessions: readonly TicketSession[], session: TicketSession): readonly TicketSession[] => [...sessions.filter((one) => one.name !== session.name), session]

export const withoutSession = (sessions: readonly TicketSession[], name: string): readonly TicketSession[] => sessions.filter((one) => one.name !== name)

/** Changes the record from one read of it, which throws when the record cannot be read: a shorter one never takes its place. */
export function updateTicketSessions(path: string, change: (sessions: readonly TicketSession[]) => readonly TicketSession[]): void {
  writeJson(path, change(readRecords<TicketSession>(path)))
}

export const saveTicketSessions = (path: string, sessions: readonly TicketSession[]): void => updateTicketSessions(path, () => sessions)
