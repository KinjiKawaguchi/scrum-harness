/** A pull request as it stands now: whether it is open, and the commit at the head of its branch (40 hexadecimal characters). */
export type PullNow = { readonly state: 'open' | 'closed' | 'merged'; readonly headSha: string }

/** What posting a reader's PASS needs of the code host. `repo` is the full name (`owner/name`). Each call throws when the host does not answer, except `pull`, which fails to null. */
export type PassPoster = {
  readonly pull: (repo: string, number: number) => PullNow | null
  /** Adds a comment to the pull request. The body is sent as data, never read as a file or a command. */
  readonly post: (repo: string, number: number, body: string) => void
}
