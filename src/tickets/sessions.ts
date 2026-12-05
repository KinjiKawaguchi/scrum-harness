import { readJson, writeJson } from '../store.ts'
import type { TicketRef } from './ref.ts'

/** A session made for one ticket, as `scrum ticket start` kept it. */
export type TicketSession = {
  /** `app-42`: the window, `SCRUM_NAME`, and the key of this record */
  readonly name: string
  readonly ticket: TicketRef
  /** The branch the session works on, and the one it was made from */
  readonly branch: string
  readonly base: string
  /** The worktree the harness made for it, which it removes when the session ends */
  readonly worktree: string
  /** The funding source it runs on, when the node named one */
  readonly source?: string
  readonly startedAt: string
  /** Its pull request was handed over to the merge daemon and the session was asked to exit: the record stays to take the pull request back if the daemon gives it back */
  readonly isHandedOver?: boolean
  /** When a refresh first found the worktree of this ended session holding work that is not committed and pushed: the finding M-TICKET-WORKTREE stands while it is set */
  readonly keptWorktreeSince?: string
}

export const readTicketSessions = (path: string): readonly TicketSession[] => readJson<readonly TicketSession[]>(path, [])

/** The record with the session added; one of the same name is replaced (a session that is started again for its ticket). */
export const withSession = (sessions: readonly TicketSession[], session: TicketSession): readonly TicketSession[] => [...sessions.filter((one) => one.name !== session.name), session]

export const withoutSession = (sessions: readonly TicketSession[], name: string): readonly TicketSession[] => sessions.filter((one) => one.name !== name)

export function saveTicketSessions(path: string, sessions: readonly TicketSession[]): void {
  writeJson(path, sessions)
}
