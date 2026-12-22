import { isAssignedTo, type Config } from '../config.ts'
import type { BoardSource, BoardWriter } from '../ports/index.ts'
import type { Paths } from '../store.ts'
import { isBlocked } from './blocked.ts'
import { checkGuard } from './commands.ts'
import { label } from './rules.ts'
import type { BoardItem, Snapshot } from './types.ts'
import { recordBoardWrite } from './write-through.ts'

/** What writing an item to the board needs: the copy it is reflected in, the writer, and the team's rules. `board` is the source whose shared copy is kept up to date with the write (see `recordBoardWrite`); without it only the team's copy is. */
export type TakeDeps = {
  readonly p: Paths
  readonly config: Config
  readonly writer: BoardWriter
  readonly now: Date
  readonly board?: BoardSource
  /** Optional (read from `board` when not given). What the board holds as the item's assignee now, read after the assignee was written: a name, null for none, undefined when it could not be read. A write that the board did not keep (the name is no option of the field) is then not taken for a take. */
  readonly assigneeNow?: (item: BoardItem) => string | null | undefined
}

/** What the board holds as the assignee of `item` right now, read from the board itself: a name, null for none, undefined when it cannot be read or the item is not in what was read. */
export function assigneeOnBoard(board: BoardSource, item: BoardItem, now: Date): string | null | undefined {
  try {
    const held = board.fetchSnapshot(now).items.find((one) => one.repo === item.repo && one.number === item.number)
    return held === undefined ? undefined : held.assignee === '' ? null : held.assignee
  } catch {
    return undefined
  }
}

const isAssigned = (item: BoardItem): boolean => item.assignee !== null && item.assignee !== ''

/**
 * Why `member` may not take `item` (set it In Progress with themselves as its assignee), or null when they may. The one rule that `scrum board take`, the hand-over
 * of `scrum dispatch` and `scrum ticket start` follow: an item that is assigned to someone else, blocked, a pull request or not open is not taken, and the In
 * Progress limit is kept as the write guard keeps it. An item that is already the member's and In Progress passes. An item with no blocked reason passes unless its Status is the
 * blocked one, for a board that has one (`blockedStatus`): taking it writes the reason None.
 */
export function takeProblem(snapshot: Snapshot, item: BoardItem, member: string, config: Config): string | null {
  const name = label(item)
  if (item.kind === 'pr') return `${name} is a pull request, which has no Status`
  if (item.kind !== 'issue' || item.state !== 'OPEN') return `${name} is not an open issue`
  if (isAssigned(item) && !isAssignedTo(item.assignee, member)) return `${name} is assigned to ${item.assignee}`
  if (isBlocked(item, config)) return `${name} is blocked (${item.reason ?? 'no reason'})`
  return checkGuard(snapshot, [{ kind: 'set-status', label: name, status: config.statuses.doing }], config)
}

/** Takes the item for the member: the assignee and Status are written, and the board copy follows without waiting for the next read. The reason it was not taken, or null when it was. A write that fails throws, as the writer does. */
export function takeItem(deps: TakeDeps, snapshot: Snapshot, item: BoardItem, member: string): string | null {
  const { p, config, writer, now, board, assigneeNow } = deps
  const problem = takeProblem(snapshot, item, member, config)
  if (problem !== null) return problem
  if (!writer.canAssign) return 'this board cannot be written from here (scripts.setAssignee and scripts.setStatus are not both configured)'
  const isReasonMissing = item.reason !== config.reasonNone
  if (isReasonMissing && !writer.canSetReason) return 'this board cannot be written from here (the item has no blocked reason, and scripts.setReason is not configured)'
  if (isReasonMissing) writer.setReason(item, config.reasonNone)
  if (!isAssignedTo(item.assignee, member)) {
    writer.assign(item, member)
    // A write that the board did not keep is found out by reading the item back, whoever takes it: the member of a ticket session, a hand-over, `scrum board take`.
    const held = assigneeNow !== undefined ? assigneeNow(item) : board === undefined ? undefined : assigneeOnBoard(board, item, now)
    if (held !== undefined && !isAssignedTo(held, member)) return `${label(item)} still has ${held ?? 'no assignee'} on the board after the write: the Assigned to field probably has no option named ${member}; add it to the field, then take the item again (its Status was not changed)`
  }
  if (item.status !== config.statuses.doing) writer.setStatus(item, config.statuses.doing)
  const commands = [
    ...(isReasonMissing ? [{ kind: 'set-reason', label: label(item), reason: config.reasonNone, since: null } as const] : []),
    { kind: 'set-assignee', label: label(item), assignee: member },
    { kind: 'set-status', label: label(item), status: config.statuses.doing },
  ] as const
  recordBoardWrite(p, board, snapshot, commands, config, now)
  return null
}

/**
 * Moves the item's Status to In Progress and leaves its assignee as it is: for a member the board's Assigned to field has no option for (the Worker of a team made for an
 * Epic). The same checks as `takeItem` (an open issue, not someone else's, not blocked, within the In Progress limit). The reason it was not moved, or null when it was or
 * already is. A write that fails throws, as the writer does.
 */
export function moveToDoingAlone(deps: TakeDeps, snapshot: Snapshot, item: BoardItem, member: string): string | null {
  const { p, config, writer, now, board } = deps
  const problem = takeProblem(snapshot, item, member, config)
  if (problem !== null) return problem
  if (item.status === config.statuses.doing) return null
  if (writer.canSetStatus !== true) return 'the Status cannot be written from here (scripts.setStatus is not configured)'
  writer.setStatus(item, config.statuses.doing)
  recordBoardWrite(p, board, snapshot, [{ kind: 'set-status', label: label(item), status: config.statuses.doing }], config, now)
  return null
}

/** Whether taking the item for the member changes its assignee or its Status: it does not for an item that is the member's and In Progress already. */
const takeMoves = (item: BoardItem, member: string, config: Config): boolean => item.status !== config.statuses.doing || !isAssignedTo(item.assignee, member)

/**
 * Puts the item back as `item` (as it was before it was taken) shows it: the assignee the member was written as is cleared (an item that was another's is not taken, so there was none), and the Status is the one it had.
 * What is left as it was is not written. The reason it could not be put back, or null when it was. A write that fails throws, as the writer does.
 */
export function undoTake(deps: TakeDeps, snapshot: Snapshot, item: BoardItem, member: string): string | null {
  const { p, config, writer, now, board } = deps
  if (!takeMoves(item, member, config)) return null
  const isAssigneeChanged = !isAssignedTo(item.assignee, member)
  const isStatusChanged = item.status !== config.statuses.doing
  const status = item.status ?? config.statuses.backlog
  const clear = config.scripts.clearValue
  if (isAssigneeChanged && clear === undefined) return 'the assignee cannot be cleared from here (scripts.clearValue is not configured)'
  if (isAssigneeChanged) writer.assign(item, clear ?? '')
  if (isStatusChanged) writer.setStatus(item, status)
  const commands = [
    ...(isAssigneeChanged ? [{ kind: 'set-assignee', label: label(item), assignee: null } as const] : []),
    ...(isStatusChanged ? [{ kind: 'set-status', label: label(item), status } as const] : []),
  ] as const
  recordBoardWrite(p, board, snapshot, commands, config, now)
  return null
}

/** Gives the item back: Status to Next (when it is In Progress) and the assignee cleared. Only its assignee can. The reason it was not released, or null when it was. A write that fails throws, as the writer does. */
export function releaseItem(deps: TakeDeps, snapshot: Snapshot, item: BoardItem, member: string): string | null {
  const { p, config, writer, now, board } = deps
  const name = label(item)
  if (!isAssigned(item)) return `${name} is not assigned to anyone`
  if (!isAssignedTo(item.assignee, member)) return `${name} is assigned to ${item.assignee}, and only they can give it back`
  const clear = config.scripts.clearValue
  if (!writer.canAssign || clear === undefined) return 'this board cannot be written from here (scripts.setAssignee, scripts.setStatus and scripts.clearValue are needed)'
  const isDoing = item.status === config.statuses.doing
  try {
    writer.assign(item, clear)
  } catch (error) {
    throw new Error(`the assignee was not cleared: scripts.clearValue is "${clear}", and the Assigned to field needs an option of that name for the script to write (${error instanceof Error ? error.message.slice(0, 300) : String(error)})`, { cause: error })
  }
  if (isDoing) writer.setStatus(item, config.statuses.next)
  const commands = [
    { kind: 'set-assignee', label: name, assignee: null },
    ...(isDoing ? [{ kind: 'set-status', label: name, status: config.statuses.next } as const] : []),
  ] as const
  recordBoardWrite(p, board, snapshot, commands, config, now)
  return null
}
