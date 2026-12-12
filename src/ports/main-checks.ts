/** One check of a repository's main branch at its newest commit. */
export type MainCheck = {
  readonly name: string
  readonly result: 'success' | 'failure' | 'pending'
  /** When it finished (ISO 8601); null while it runs */
  readonly completedAt: string | null
  /** The workflow run that holds it, which can be run again; null for a check that is not a workflow's job */
  readonly runId: number | null
  /** The step that failed, by name, for a failed job; null when it is not known */
  readonly failedStep: string | null
  readonly url: string | null
}

/** What the code host says of a repository's main branch. */
export type MainRead = {
  readonly branch: string
  /** The newest commit of the branch */
  readonly sha: string
  readonly checks: readonly MainCheck[]
}

/** The checks of a repository's main branch, and running a failed run again. `repo` is the full name (`owner/name`). */
export type MainChecks = {
  /** The branch and its checks at the newest commit, or null when it cannot be read */
  readonly read: (repo: string) => MainRead | null
  /** Runs the failed jobs of a workflow run again; false when the code host refused or could not be asked */
  readonly rerunFailed: (repo: string, runId: number) => boolean
}
