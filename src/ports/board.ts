import type { Priority } from '../board/priority.ts'
import type { BoardCommand } from '../board/commands.ts'
import type { BoardItem, OpenIssue, Snapshot } from '../board/types.ts'
import type { StatusEvent } from '../sprint/effort.ts'
import type { Mark } from '../sprint/marks.ts'

/** What a read of the tracker cost, and how much of the hour's allowance is left: GitHub's GraphQL points, which every harness, member, and daemon using one login spends from the same hour. */
export type GraphqlCost = { readonly cost: number; readonly remaining: number; readonly limit: number; readonly resetAt: string }

/** How much of the hour's GraphQL points is left, as the tracker says without charging for the question. */
export type GraphqlAllowance = { readonly remaining: number; readonly limit: number; readonly resetAt: string }

/**
 * The whole board as a read of the tracker gives it, before it is narrowed to a team: every item, and the open issues the scope watches. It is what teams that
 * use the same board can share, since it does not depend on the team.
 */
export type WholeBoard = {
  readonly items: readonly BoardItem[]
  readonly openIssues: readonly OpenIssue[]
  readonly cost?: GraphqlCost
  /** When every item was last read from the tracker. A read that took the finished items from the copy before it keeps the time of the read that did read them (absent: they were all read). */
  readonly fullReadAt?: string
}

/** The whole board as an earlier read left it, and when that read was made. A read may take from it what a tracker would charge much to read again. */
export type EarlierRead = { readonly board: WholeBoard; readonly fetchedAt: string }

/** What a tracker says of an issue besides its Status: its labels, and the issues that still block it (its dependencies, in the same `<repo>#<number>` form). */
export type ItemRelations = { readonly labels: readonly string[]; readonly blockedBy: readonly string[] }

/**
 * Reads the board. Throws if it cannot be read. When the returned content is in an unreadable shape, throws FetchError (board/fetch-log.ts)
 * carrying the raw output of the fetch (refreshSnapshot leaves it in the log).
 */
export type BoardSource = {
  /** The board's items, and the open issues including those outside the board. If there is a sprint config, attaches the Status change record to In Progress issues */
  readonly fetchSnapshot: (now: Date) => Snapshot
  /** Reads each issue's Status changes, keyed by label. null if it cannot be read (so "no record" and "period is 0" are not confused) */
  readonly statusEvents: (items: readonly BoardItem[]) => ReadonlyMap<string, readonly StatusEvent[]> | null
  /**
   * Optional (a tracker may not be shared). Lets teams that read the same board read it once: `key` is the same for teams whose read is the same (the same
   * board, the same fields asked for, the same repositories), `readWhole` is that read, and `scope` narrows it to this team and attaches what is the team's own.
   * `fetchSnapshot` is `scope(readWhole())`.
   */
  readonly shared?: {
    readonly key: string
    /** Optional. What the key is made of, each input by a short hash of its value and the choices that shape what is asked, so that two teams that do not share can be compared without their values. */
    readonly keyParts?: Readonly<Record<string, string>>
    readonly readWhole: (now: Date, earlier?: EarlierRead) => WholeBoard
    /** Optional (a tracker may not say). What is left of the hour's points; null when it cannot be asked. It costs nothing, and is asked only before a read that would be made. */
    readonly allowance?: () => GraphqlAllowance | null
    readonly scope: (whole: WholeBoard, now: Date) => Snapshot
  }
  /**
   * Optional (a tracker may have no dependencies). Reads the labels and the open blockers of the issues among `items`, keyed by label. An issue it could not read is not
   * in the map. Used by `scrum forecast`; throws if it cannot be asked.
   */
  readonly relations?: (items: readonly BoardItem[]) => ReadonlyMap<string, ItemRelations>
}

/** An open issue that was just added to the board: its id there, its title and its author. */
/**
 * An issue added to the board for a member who takes it. `existing` is there when the issue was on the board already with no team value (it was no team's yet, so
 * this team's value was written): what the board held of it, which the row put into the copy is made from. Without it the issue is new: Backlog, no assignee, the reason None.
 */
/** An issue that is on the board already and was left as it is: its value in the team field, or null when it has none (it has a Status only). */
export type OnBoard = { readonly onBoard: { readonly team: string | null } }

export type AddedIssue = {
  readonly itemId: string
  readonly title: string
  readonly author: string | null
  readonly existing?: { readonly status: string | null; readonly reason: string | null; readonly assignee: string | null }
}

/** Writes to the board. Throws if it cannot write. */
export type BoardWriter = {
  /** Whether there is a means of writing the assignee and Status. If not, no work is handed to free members */
  readonly canAssign: boolean
  readonly assign: (item: BoardItem, member: string) => void
  readonly setStatus: (item: BoardItem, status: string) => void
  /** Optional (a writer without it cannot be moved by a tool that sets Status alone). Whether `setStatus` has a means of writing Status, without the assignee `canAssign` also needs. */
  readonly canSetStatus?: boolean
  /** Whether a way to set the blocked reason exists. Without it, a decision cannot unblock an item. */
  readonly canSetReason: boolean
  readonly setReason: (item: BoardItem, reason: string) => void
  /** Optional (a tracker may not have it). Adds an issue to the board: Status Backlog when it has none, and this team's value in the team field when the board is shared. Not an error when it is already there. */
  readonly addToBoard?: (repo: string, number: number) => void
  /**
   * Optional (a tracker may not have it). Adds an open issue that is not on the board yet, as `addToBoard` does, and says what it added; writes nothing and answers
   * `onBoard` (with the team value it has) for an issue that is on the board already, 'not-open' (and does not add it) for one that is not open, and 'not-issue' for a pull request.
   */
  readonly addNewToBoard?: (repo: string, number: number) => AddedIssue | OnBoard | 'not-open' | 'not-issue'
  /** Optional (a tracker may have no teams on its board). Sets the team field of an item, handing it to that team. */
  readonly setTeam?: (item: BoardItem, team: string) => void
  /** Optional (a tracker may have no priority field). Sets the item's own priority on the board, or clears it with null so that the item takes its epic's again. Throws when the board has no such option. */
  readonly setPriority?: (item: BoardItem, priority: Priority | null) => void
  /** Optional (a tracker may have no points field, or a board with no `sprint` section has none to write). Sets the item's story points, the number in the board's points field. Throws when it cannot. */
  readonly setPoints?: (item: BoardItem, points: number) => void
  /**
   * Optional (a tracker may have no field of assignees to choose from). Adds a name to the options of the board's Assigned to field, which a member's assignee is written as,
   * and keeps the options there are and the items that have them. 'exists' when the field has the name already. Throws when it could not be added, or when the board did not keep what it had.
   */
  readonly addAssigneeOption?: (name: string) => 'added' | 'exists'
  /** Writes the number of exceeded checkpoints. A single failure does not stop it; returns descriptions of the ones that failed */
  readonly writeOverrun: (marks: readonly Mark[]) => readonly string[]
}

/** One call of an agent's tool, as the hooks see it. `response` is there only after the call (PostToolUse). */
export type ToolCall = {
  /** The tool's name: `Bash`, or for a tool of an MCP server `mcp__<server>__<tool>` */
  readonly tool: string
  readonly input: Readonly<Record<string, unknown>>
  readonly response?: unknown
}

/** Reads writes to the board from an agent's tool calls. */
export type ActionReader = {
  /** Reads, from one tool call (a Bash command, or an MCP tool call), the commands that rewrite the board. An empty list when the call does not touch the board */
  readonly actionsOf: (call: ToolCall) => readonly BoardCommand[]
  /** Patterns (grep -E) over the raw hook input that decide whether bin/scrum starts node. post is checked after a tool call, pre before a write. If pre is empty, nothing is checked. A pattern may name a tool (`mcp__<server>__<tool>`) */
  readonly shellPatterns: () => { readonly post: string; readonly pre: string }
}
