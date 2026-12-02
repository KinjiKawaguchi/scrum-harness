import type { Priority } from '../board/priority.ts'

/** An issue of a repository of the board. */
export type IssueRef = { readonly repo: string; readonly number: number }

/** Where a new ticket goes on the board, besides the board itself: its own priority, and the epic it is a child of. */
export type Placement = { readonly priority?: Priority; readonly parent?: IssueRef }

/**
 * What the runtime's `createTicket` needs of the tracker (agency#1525). Each call may throw with the reason, which is then a 503: the node retries it.
 */
export type TicketMaker = {
  /** The issue of `repo` created since `since` by this runtime's own account whose body has `mark` as a line of its own, or null when there is none. Throws when the repository cannot be read all the way back to `since`: absence is never guessed. */
  readonly findMarked: (repo: string, mark: string, since: Date) => IssueRef | null
  /** Makes the issue. */
  readonly createIssue: (repo: string, title: string, body: string) => IssueRef
  /** Puts the issue on the board (Status Backlog and this team's value in the team field), sets its own priority when given, and makes it a child of the parent epic when given. Each step may already be done: none is an error. */
  readonly place: (issue: IssueRef, placement: Placement) => void
}
