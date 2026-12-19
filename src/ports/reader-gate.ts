/** One open pull request of a repository that has a reader gate, as the code host says it stands. */
export type GatedPull = {
  readonly number: number
  readonly title: string
  readonly url: string
  /** The newest commit of its branch */
  readonly headSha: string
  readonly isDraft: boolean
  /** The result of the required check at the head: `none` when the head has no such check */
  readonly check: 'success' | 'failure' | 'pending' | 'none'
  /** When the required check finished (ISO 8601); null when it has not, or is not known */
  readonly greenAt: string | null
  /** Whether it closes an issue whose body requires the reader's PASS */
  readonly needsReader: boolean
  /** Whether a comment holds the reader's PASS line for this head */
  readonly hasPass: boolean
}

/** The pull requests of a repository that a reader gate may hold back. `repo` is the full name (`owner/name`); `reader` names the reader in the issue body and in the PASS line. */
export type ReaderGate = {
  /** The open pull requests, or null when they cannot be read */
  readonly read: (repo: string, reader: string, check: string) => readonly GatedPull[] | null
}
