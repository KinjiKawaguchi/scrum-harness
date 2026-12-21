/** A pull request as the check for a lead train reads it. `repo` is the full name (`owner/name`). */
export type PullFacts = {
  readonly state: 'open' | 'closed' | 'merged'
  readonly isDraft: boolean
  /** Whether its head branch is in the repository it is opened against (not a fork) */
  readonly isSameRepo: boolean
  readonly headSha: string
  /** The branch it is to be merged into */
  readonly baseRef: string
  readonly labels: readonly string[]
  readonly body: string
}

/** One commit of a pull request, oldest first, with the shas of its parents (a merge has two). */
export type PullCommit = { readonly sha: string; readonly parents: readonly string[] }

/** What happened to a pull request that matters to a go: the handoff label put on, or its branch force-pushed. */
export type PullEvent = { readonly kind: 'label' | 'force'; readonly at: string; readonly actor: string }

/** A comment of a pull request. */
export type PullComment = { readonly author: string; readonly at: string; readonly body: string }

/**
 * What the code host says of a pull request, for the check of whether it may go on a lead train. Each call is one read and fails to null when the host cannot answer (the
 * check then says it does not know, and never that the pull request is ready).
 */
export type PassCheckSource = {
  readonly pull: (repo: string, number: number) => PullFacts | null
  readonly commits: (repo: string, number: number) => readonly PullCommit[] | null
  /** The events of the handoff label (`label`) and the force-pushes of the branch, for the label of that name */
  readonly events: (repo: string, number: number, label: string) => readonly PullEvent[] | null
  readonly comments: (repo: string, number: number) => readonly PullComment[] | null
  /** Whether the commit is the tip of the branch or one of its ancestors (a commit that main already has) */
  readonly isOnBranch: (repo: string, branch: string, sha: string) => boolean | null
  /** The body of an issue, or null when it cannot be read */
  readonly issueBody: (repo: string, issue: number) => string | null
}
