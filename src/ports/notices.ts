import type { CommentView, OpenPullView } from '../notices/gave-up.ts'

/** What a conditional read answers: the value with the tag of this answer, or `unchanged` when the tag given is still the current one. */
export type Conditional<T> = { readonly value: T; readonly etag: string | null } | 'unchanged'

/**
 * Reads, from the code host, what a notice is made of. Both reads take the tag the last answer carried, so a repository that did not change costs no more than its answer says. Both
 * throw when the host cannot be read or answers a shape that is not the one asked for: a notice is then not made, never made from a part.
 */
export type NoticeSource = {
  /** The open pull requests of a repository (full name), at most 100: more is an error, as a part of the list would make a notice wrongly end. */
  readonly openPulls: (repo: string, etag: string | null) => Conditional<readonly OpenPullView[]>
  /** The comments on the repository's issues and pull requests changed since the time given (ISO 8601), oldest first, as many as the host gives in a few pages. */
  readonly commentsSince: (repo: string, since: string, etag: string | null) => Conditional<readonly CommentView[]>
}
