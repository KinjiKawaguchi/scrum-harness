import type { Ports } from '../ports/index.ts'

/** How many names a start tries after the ticket's own (`-2` to this number). */
export const MOST_BRANCH_SUFFIX = 20

/**
 * The branch a new session of a ticket works on. The ticket's own branch when no pull request of it is merged or closed (none, or an open one: its work is
 * what the session takes up). Otherwise the first of the same name with `-2`, `-3`, and so on, that no pull request has: a session on a branch whose pull
 * request ended would be read, at the next refresh, as over for the pull request that was not its own, and would start from the commits that pull request
 * already put in. A branch whose pull request cannot be read is taken as it is, and a name whose pull request cannot be read is a reason not to start.
 */
export function freshBranchOf(ports: Ports, repo: string, branch: string): string | { readonly problem: string } {
  const own = ports.tickets.pullRequestOf(repo, branch)
  if (own === null || own === 'none' || own.state === 'open') return branch
  for (let suffix = 2; suffix <= MOST_BRANCH_SUFFIX; suffix += 1) {
    const candidate = `${branch}-${suffix}`
    const found = ports.tickets.pullRequestOf(repo, candidate)
    if (found === null) return { problem: `the pull request of the branch ${candidate} could not be read, and ${branch} has a pull request that is ${own.state}` }
    if (found === 'none') return candidate
  }
  return { problem: `${branch} has a pull request that is ${own.state}, and so has each of the names up to ${branch}-${MOST_BRANCH_SUFFIX}` }
}
