import { createHash } from 'node:crypto'
import type { Config } from '../config.ts'
import { shortRepo } from '../config.ts'
import { labelOf, parseTicketRef, sessionNameOf, type TicketRef } from './ref.ts'
import type { TicketConfig } from './config.ts'
import type { TicketSession } from './sessions.ts'

/** Where a ticket's work is: the repository's full name, its clone, the name of the session made for it, and the branch it works on. */
export type Resolved = { readonly ref: TicketRef; readonly name: string; readonly branch: string; readonly repo: string; readonly repoPath: string }

/** The full name (`owner/name`) of the repository a ticket is of, among the team's repositories; or why it cannot be told. */
export function fullRepoOf(repos: readonly string[], ref: TicketRef): string | { readonly problem: string } {
  const candidates = repos.filter((full) => (ref.owner === undefined ? shortRepo(full) === ref.repo : full === `${ref.owner}/${ref.repo}`))
  if (candidates.length === 0) return { problem: `${labelOf(ref)} is not of a repository of this team (${repos.join(', ')})` }
  if (candidates.length > 1) return { problem: `${ref.repo} is the name of more than one repository of this team (${candidates.join(', ')}): name the ticket with its owner` }
  return candidates[0] ?? ''
}

/** The name `sessionNameOf` makes for the repositories `repo` and `other`, when they are two (`my.app` and `my_app`, or `acme/app` and `other/app`): the same one. */
const isSameWord = (repo: string, other: string): boolean => repo !== other && sessionNameOf({ repo: shortRepo(repo), number: 1 }) === sessionNameOf({ repo: shortRepo(other), number: 1 })

/** The repository a record is of: the full name it holds, else the one its ticket names when that is one repository of the team; why not when it is not one. */
export const repoOfSession = (repos: readonly string[], session: TicketSession): string | { readonly problem: string } => session.repo ?? fullRepoOf(repos, session.ticket)

/**
 * The name of the session of a ticket of the repository `repo`. It is `sessionNameOf` when no other repository of the team has the same word in its name; when
 * one has, the name ends with a short hash of the repository's full name, so that the two tickets never share a window, a branch, a worktree or a record. A session
 * that was made before keeps the name it has: a record under the plain name that is of this repository is its own, and one of another repository leaves the
 * plain name to it. A record under the plain name whose repository cannot be told is no one's to take over and no one's to leave alone, so nothing is started
 * beside it.
 */
export function sessionNameFor(repos: readonly string[], repo: string, ref: TicketRef, sessions: readonly TicketSession[] = []): string | { readonly problem: string } {
  const plain = sessionNameOf(ref)
  const held = sessions.find((one) => one.name === plain)
  if (held !== undefined) {
    const owner = repoOfSession(repos, held)
    if (typeof owner !== 'string') return { problem: `the session ${plain} is of a repository that cannot be told (${owner.problem}), so a ticket of the same name is not started beside it: end that session first` }
    if (owner === repo) return plain
  } else if (!repos.some((other) => isSameWord(repo, other))) return plain
  return `${plain}-${createHash('sha256').update(repo).digest('hex').slice(0, 6)}`
}

/**
 * The ticket a text names, made concrete: the repository must be one of the team's (named with its owner when two share a name), and must have a clone in
 * `launch.ticket.repos`. A problem says what to fix.
 */
export function resolveTicket(config: Config, ticket: TicketConfig, text: string, sessions: readonly TicketSession[] = []): Resolved | { readonly problem: string } {
  const ref = parseTicketRef(text)
  if (ref === null) return { problem: `'${text.slice(0, 60)}' is not a ticket: write it as <repository>#<number>, or <owner>/<repository>#<number>` }
  const known = sessions.find((one) => one.repo !== undefined && labelOf(one.ticket) === labelOf(ref))?.repo
  const repo = known ?? fullRepoOf(config.repos, ref)
  if (typeof repo !== 'string') return repo
  const repoPath = ticket.repos[repo] ?? ticket.repos[ref.repo]
  if (repoPath === undefined) return { problem: `there is no clone of ${repo} in launch.ticket.repos, so no worktree can be made for ${labelOf(ref)}` }
  const name = sessionNameFor(config.repos, repo, ref, sessions)
  if (typeof name !== 'string') return name
  return { ref, name, branch: `${ticket.branchPrefix}${name}`, repo, repoPath }
}
