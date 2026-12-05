import type { IssueComment } from './issue-thread.ts'

/** A ticket as the tracker holds it, for a session made for it to read. */
export type TicketRead = {
  readonly title: string
  readonly body: string
  readonly isOpen: boolean
  /** In the order they were written */
  readonly comments: readonly IssueComment[]
  /** The branch the repository's work builds on when the ticket names no other */
  readonly defaultBranch: string
}

/** A pull request as the code host holds it. `checks` is the result of each check by name, at the head. */
export type PullRequestRead = {
  readonly number: number
  readonly state: 'open' | 'merged' | 'closed'
  readonly labels: readonly string[]
  readonly checks: Readonly<Record<string, 'success' | 'failure' | 'pending'>>
  /** Its comments, oldest first, with their authors: where the merge daemon says why it gave the pull request back */
  readonly comments?: readonly PullRequestComment[]
}

/** A comment on a pull request, and who wrote it (a login). On a public repository anyone can write one. */
export type PullRequestComment = { readonly author: string; readonly body: string }

/** Tickets and the pull requests made for them. `repo` is the full name (`owner/name`). */
export type TicketSource = {
  /** The ticket, or null when it cannot be read (it is not there, or the tracker did not answer) */
  readonly read: (repo: string, number: number) => TicketRead | null
  /** The newest pull request whose head is the branch: 'none' when there is none, null when it cannot be read */
  readonly pullRequestOf: (repo: string, branch: string) => PullRequestRead | 'none' | null
}

/** What is left in a worktree: nothing that would be lost when it is removed (`clean`), or work that is not committed and pushed (`unfinished`). */
export type WorktreeState = 'clean' | 'unfinished'

/** The worktrees of ticket sessions, in the clones of their repositories. */
export type Worktrees = {
  /** Makes `dir` a worktree of the clone at `repoPath` on `branch`: made from `base` when the branch is new, as it is when it exists. Throws when it cannot. */
  readonly add: (request: { readonly repoPath: string; readonly dir: string; readonly branch: string; readonly base: string }) => void
  /** Removes the worktree. Throws when it holds changes: removing never loses work. */
  readonly remove: (repoPath: string, dir: string) => void
  /** null when it cannot be read */
  readonly state: (dir: string) => WorktreeState | null
}
