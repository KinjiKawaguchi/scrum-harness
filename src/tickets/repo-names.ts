import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { labelOf } from './ref.ts'
import { fullRepoOf } from './resolve.ts'
import { readTicketSessions, type TicketSession, updateTicketSessions } from './sessions.ts'

/**
 * A record made before records held the repository's full name names its ticket as it was typed (`app#1`), which says which repository only while one repository of
 * the team has that name. The first refresh that finds the name still telling one repository writes the full name into the record: one value added, none changed.
 * A record whose name tells more than one repository is left as it is, and the finding M-TICKET-REPO-UNKNOWN stands for it.
 */
export function writeSessionRepos(config: Config, path: string): void {
  const named = (session: TicketSession): TicketSession => {
    if (session.repo !== undefined) return session
    const repo = fullRepoOf(config.repos, session.ticket)
    return typeof repo === 'string' ? { ...session, repo } : session
  }
  if (readTicketSessions(path).some((session) => named(session) !== session)) updateTicketSessions(path, (sessions) => sessions.map(named))
}

/** M-TICKET-REPO-UNKNOWN: a session's record has no full repository name, and its ticket's name now tells more than one repository (or none) of the team. */
export function lintTicketRepoUnknown(sessions: readonly TicketSession[], config: Config): readonly Finding[] {
  return sessions.flatMap((session) => {
    if (session.repo !== undefined) return []
    const repo = fullRepoOf(config.repos, session.ticket)
    if (typeof repo === 'string') return []
    return [
      makeFinding({
        rule: 'M-TICKET-REPO-UNKNOWN',
        subject: session.name,
        severity: 'medium',
        message: `The record of the session ${session.name} (${labelOf(session.ticket)}) does not say which repository it is of, and the name no longer tells one: ${repo.problem}. It is left as it is, and no ticket of the same name is started beside it`,
        fix: `End the session (or write "repo": "<owner>/<name>" into its record in the ticket sessions file) so that the next refresh can see it again`,
      }),
    ]
  })
}
