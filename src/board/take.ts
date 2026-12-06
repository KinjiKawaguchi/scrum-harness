import type { Config } from '../config.ts'
import type { BoardSource, BoardWriter } from '../ports/index.ts'
import type { Paths } from '../store.ts'
import { checkGuard } from './commands.ts'
import { label } from './rules.ts'
import type { BoardItem, Snapshot } from './types.ts'
import { recordBoardWrite } from './write-through.ts'

/** What writing an item to the board needs: the copy it is reflected in, the writer, and the team's rules. `board` is the source whose shared copy is kept up to date with the write (see `recordBoardWrite`); without it only the team's copy is. */
export type TakeDeps = { readonly p: Paths; readonly config: Config; readonly writer: BoardWriter; readonly now: Date; readonly board?: BoardSource }

const isAssigned = (item: BoardItem): boolean => item.assignee !== null && item.assignee !== ''

/** An empty blocked reason says nothing is known, not that the item is blocked, so taking it writes the reason None. Only a Status that the board has for blocked (`blockedStatus`, when it has one) says otherwise. */
const isReasonToWrite = (item: BoardItem, config: Config): boolean =>
  (item.reason === null || item.reason === '') && item.status !== config.blockedStatus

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
  if (isAssigned(item) && item.assignee !== member) return `${name} is assigned to ${item.assignee}`
  if (item.reason !== config.reasonNone && !isReasonToWrite(item, config)) return `${name} is blocked (${item.reason ?? 'no reason'})`
  return checkGuard(snapshot, [{ kind: 'set-status', label: name, status: config.statuses.doing }], config)
}

/** Takes the item for the member: the assignee and Status are written, and the board copy follows without waiting for the next read. The reason it was not taken, or null when it was. A write that fails throws, as the writer does. */
export function takeItem(deps: TakeDeps, snapshot: Snapshot, item: BoardItem, member: string): string | null {
  const { p, config, writer, now, board } = deps
  const problem = takeProblem(snapshot, item, member, config)
  if (problem !== null) return problem
  if (!writer.canAssign) return 'this board cannot be written from here (scripts.setAssignee and scripts.setStatus are not both configured)'
  const isReasonMissing = item.reason !== config.reasonNone
  if (isReasonMissing && !writer.canSetReason) return 'this board cannot be written from here (the item has no blocked reason, and scripts.setReason is not configured)'
  if (isReasonMissing) writer.setReason(item, config.reasonNone)
  if (item.assignee !== member) writer.assign(item, member)
  if (item.status !== config.statuses.doing) writer.setStatus(item, config.statuses.doing)
  const commands = [
    ...(isReasonMissing ? [{ kind: 'set-reason', label: label(item), reason: config.reasonNone, since: null } as const] : []),
    { kind: 'set-assignee', label: label(item), assignee: member },
    { kind: 'set-status', label: label(item), status: config.statuses.doing },
  ] as const
  recordBoardWrite(p, board, snapshot, commands, config, now)
  return null
}

/** Gives the item back: Status to Next (when it is In Progress) and the assignee cleared. Only its assignee can. The reason it was not released, or null when it was. A write that fails throws, as the writer does. */
export function releaseItem(deps: TakeDeps, snapshot: Snapshot, item: BoardItem, member: string): string | null {
  const { p, config, writer, now, board } = deps
  const name = label(item)
  if (!isAssigned(item)) return `${name} is not assigned to anyone`
  if (item.assignee !== member) return `${name} is assigned to ${item.assignee}, and only they can give it back`
  const clear = config.scripts.clearValue
  if (!writer.canAssign || clear === undefined) return 'this board cannot be written from here (scripts.setAssignee, scripts.setStatus and scripts.clearValue are needed)'
  const isDoing = item.status === config.statuses.doing
  writer.assign(item, clear)
  if (isDoing) writer.setStatus(item, config.statuses.next)
  const commands = [
    { kind: 'set-assignee', label: name, assignee: null },
    ...(isDoing ? [{ kind: 'set-status', label: name, status: config.statuses.next } as const] : []),
  ] as const
  recordBoardWrite(p, board, snapshot, commands, config, now)
  return null
}
