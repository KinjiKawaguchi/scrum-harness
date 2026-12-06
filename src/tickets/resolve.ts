import type { Config } from '../config.ts'
import { shortRepo } from '../config.ts'
import { labelOf, parseTicketRef, sessionNameOf, type TicketRef } from './ref.ts'
import type { TicketConfig } from './config.ts'

/** Where a ticket's work is: the repository's full name, its clone, the name of the session made for it, and the branch it works on. */
export type Resolved = { readonly ref: TicketRef; readonly name: string; readonly branch: string; readonly repo: string; readonly repoPath: string }

/** The full name (`owner/name`) of the repository a ticket is of, among the team's repositories; or why it cannot be told. */
export function fullRepoOf(repos: readonly string[], ref: TicketRef): string | { readonly problem: string } {
  const candidates = repos.filter((full) => (ref.owner === undefined ? shortRepo(full) === ref.repo : full === `${ref.owner}/${ref.repo}`))
  if (candidates.length === 0) return { problem: `${labelOf(ref)} is not of a repository of this team (${repos.join(', ')})` }
  if (candidates.length > 1) return { problem: `${ref.repo} is the name of more than one repository of this team (${candidates.join(', ')}): name the ticket with its owner` }
  return candidates[0] ?? ''
}

/**
 * The ticket a text names, made concrete: the repository must be one of the team's (named with its owner when two share a name), and must have a clone in
 * `launch.ticket.repos`. A problem says what to fix.
 */
export function resolveTicket(config: Config, ticket: TicketConfig, text: string): Resolved | { readonly problem: string } {
  const ref = parseTicketRef(text)
  if (ref === null) return { problem: `'${text.slice(0, 60)}' is not a ticket: write it as <repository>#<number>, or <owner>/<repository>#<number>` }
  const repo = fullRepoOf(config.repos, ref)
  if (typeof repo !== 'string') return repo
  const repoPath = ticket.repos[repo] ?? ticket.repos[ref.repo]
  if (repoPath === undefined) return { problem: `there is no clone of ${repo} in launch.ticket.repos, so no worktree can be made for ${labelOf(ref)}` }
  const name = sessionNameOf(ref)
  return { ref, name, branch: `${ticket.branchPrefix}${name}`, repo, repoPath }
}
