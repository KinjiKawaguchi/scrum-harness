import type { StatusEvent } from '../sprint/effort.ts'
import type { Priority } from './priority.ts'

export type ItemKind = 'issue' | 'pr' | 'draft'

export type ContentState = 'OPEN' | 'CLOSED' | 'MERGED'

/** One item of the board. Issues, PRs, and drafts are held in the same shape. */
export type BoardItem = {
  readonly itemId: string
  /**
   * The item's reference: its id and display label in findings, requests, and the team view (and the target of a decision). The GitHub adapter leaves it
   * out and the reference is `<repo>#<number>`; a board module for another tracker sets it. See docs/board-module.md for the rule it has to fit.
   */
  readonly ref?: string
  /** When the item was added to the board (ISO 8601), as the adapter knows it */
  readonly addedAt?: string
  /** Of a pull request: when it was opened and when it was merged, and the reference of the first issue it closes */
  readonly openedAt?: string
  readonly mergedAt?: string
  /** Of an issue: when it was closed (ISO 8601), as the adapter knows it */
  readonly closedAt?: string
  readonly closes?: string
  readonly kind: ItemKind
  readonly repo: string
  readonly number: number | null
  readonly title: string
  readonly state: ContentState | null
  readonly author: string | null
  readonly status: string | null
  readonly reason: string | null
  /** The date it started being blocked (YYYY-MM-DD) */
  readonly since: string | null
  readonly owner: string | null
  /** The team field's value (fetched only when the team is scoped). null when the item has none */
  readonly team?: string | null
  /** The work type field's value (fetched only when fields.workType is set). null when the item has none */
  readonly workType?: string | null
  readonly assignee: string | null
  /** Story points (fetched only when there is a sprint config) */
  readonly points?: number | null
  /** The number of exceeded checkpoints that the harness wrote to the board */
  readonly overrun?: number | null
  /** The record of Status changes. Fetched only for In Progress issues */
  readonly statusEvents?: readonly StatusEvent[]
  /** The priority field's value: one of the five words, null when the item has none or an option that is none of them. Absent when the tracker has no such field */
  readonly priority?: Priority | null
  /** The hand-over order field (fetched only when there is a dispatch config). Smaller comes first */
  readonly order?: number | null
  /** The names of the issue's labels (fetched only when there is a dispatch config) */
  readonly labels?: readonly string[]
  /** The parent issue (Epic)'s "<repository name>#number" (fetched only when there is a dispatch config) */
  readonly epic?: string | null
  /** When the issue or pull request was last updated (a comment, an edit, a new commit of a pull request): fetched with the parent. Absent when it was not read */
  readonly updatedAt?: string
  /** The issue the body says it is part of (`Part of #N` of the same repository, as "<repository name>#number"); null when it says none. Read with the parent, and not kept as text */
  readonly partOf?: string | null
  /** How many sub-issues an issue has (fetched from github.com, and elsewhere with a dispatch, alerts, or activity config). An issue with some is an epic: nobody works on it itself */
  readonly subIssues?: number
  /** How many of its sub-issues are closed (read with their number) */
  readonly subIssuesCompleted?: number
  /** The issues that block it (GitHub's "blocked by") that were open when the tracker was asked, as `<repo>#<number>`; absent while they have not been read (board/derived-block.ts) */
  readonly blockedBy?: readonly string[]
  /** When `blockedBy` was read (ISO 8601) */
  readonly blockedByAt?: string
  /** Only in memory, never saved: what blocks the item that the board's reason does not say, and what the board said (board/derived-block.ts) */
  readonly derived?: DerivedBlock
}

/**
 * What stops an item that the board's own reason (`boardReason`) does not say: the open issues that block it and the unanswered requests that name it in `blocks`
 * (`by`: an issue as `<repo>#<number>`, a request as its id), or the fact that the blockers of the issue were never read (`isUnread`). `isStale` says the issues' state is
 * from an earlier read than the last one. The reason of the item is the one this stands for; `boardReason` and `boardSince` are what the board holds.
 */
export type DerivedBlock = {
  readonly by: readonly string[]
  readonly isStale: boolean
  readonly isUnread: boolean
  readonly boardReason: string | null
  readonly boardSince: string | null
}

/** Open issues of the target repositories, including those outside the board. */
export type OpenIssue = {
  /** As on a board item: the reference, when the adapter sets one */
  readonly ref?: string
  readonly repo: string
  readonly number: number
  readonly author: string | null
  /** The labels and assignees (read only when the off-board scope filters on them) */
  readonly labels?: readonly string[]
  readonly assignees?: readonly string[]
}

export type Snapshot = {
  readonly fetchedAt: string
  readonly items: readonly BoardItem[]
  readonly openIssues: readonly OpenIssue[]
  /** The options of the board's team field when the copy was read, for a board that is narrowed to a team: what every team's `team.value` is checked against (B-TEAM-VALUE-UNKNOWN) */
  readonly teamOptions?: readonly string[]
  /** Whether the tracker was asked what blocks each issue at the last read (a tracker that cannot says nothing, and no issue is then held back for it) */
  readonly blockedByRead?: boolean
}
