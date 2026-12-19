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

/**
 * The name of the session of a ticket of the repository `repo`. It is `sessionNameOf` when no other repository of the team has the same word in its name; when
 * one has, the name ends with a short hash of the repository's full name, so that the two tickets never share a window, a branch, a worktree or a record. A session
 * that was made before, under the name without the hash, keeps it: it is found by the repository its record names.
 */
export function sessionNameFor(repos: readonly string[], repo: string, ref: TicketRef, sessions: readonly TicketSession[] = []): string {
  const plain = sessionNameOf(ref)
  if (!repos.some((other) => isSameWord(repo, other))) return plain
  const isMadeBefore = sessions.some((one) => one.name === plain && fullRepoOf(repos, one.ticket) === repo)
  return isMadeBefore ? plain : `${plain}-${createHash('sha256').update(repo).digest('hex').slice(0, 6)}`
}

/**
 * The ticket a text names, made concrete: the repository must be one of the team's (named with its owner when two share a name), and must have a clone in
 * `launch.ticket.repos`. A problem says what to fix.
 */
export function resolveTicket(config: Config, ticket: TicketConfig, text: string, sessions: readonly TicketSession[] = []): Resolved | { readonly problem: string } {
  const ref = parseTicketRef(text)
  if (ref === null) return { problem: `'${text.slice(0, 60)}' is not a ticket: write it as <repository>#<number>, or <owner>/<repository>#<number>` }
  const repo = fullRepoOf(config.repos, ref)
  if (typeof repo !== 'string') return repo
  const repoPath = ticket.repos[repo] ?? ticket.repos[ref.repo]
  if (repoPath === undefined) return { problem: `there is no clone of ${repo} in launch.ticket.repos, so no worktree can be made for ${labelOf(ref)}` }
  const name = sessionNameFor(config.repos, repo, ref, sessions)
  return { ref, name, branch: `${ticket.branchPrefix}${name}`, repo, repoPath }
}
