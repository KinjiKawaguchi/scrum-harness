/** One open pull request of a repository that has a reader gate. */
export type OpenPull = {
  readonly number: number
  readonly title: string
  readonly url: string
  /** The newest commit of its branch */
  readonly headSha: string
  readonly isDraft: boolean
  /** The names of its labels */
  readonly labels: readonly string[]
  /** The login of the one who opened it; absent when the code host did not say */
  readonly author?: string
  /** The issues it says it closes (`Closes #12`) */
  readonly closes: readonly number[]
}

/** The result of one check at one commit: `none` when the commit has no such check. */
export type CheckAt = { readonly result: 'success' | 'failure' | 'pending' | 'none'; /** When it finished (ISO 8601); null when it has not, or is not known */ readonly finishedAt: string | null }

/**
 * What the code host says of the pull requests that a reader gate may hold back. `repo` is the full name (`owner/name`). Each call is one read, and each fails to null
 * when it cannot be answered.
 */
export type ReaderGate = {
  /** The open pull requests */
  readonly openPulls: (repo: string) => readonly OpenPull[] | null
  /** The check of that name at the commit */
  readonly checkAt: (repo: string, sha: string, check: string) => CheckAt | null
  /** Whether the body of the issue has a line that names one of the readers and says PASS: the issue requires a reader's PASS before a merge */
  readonly issueNeedsReader: (repo: string, issue: number, readers: readonly string[]) => boolean | null
  /** Whether a comment of the pull request has the PASS line of one of the readers for this head */
  readonly hasPass: (repo: string, pull: number, readers: readonly string[], headSha: string) => boolean | null
  /** Whether the first line of a comment of the pull request is exactly this line */
  readonly hasLine: (repo: string, pull: number, line: string) => boolean | null
}
