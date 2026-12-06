import type { Config } from '../config.ts'
import type { BoardSource, IssueThread } from '../ports/index.ts'
import { logError, type Paths } from '../store.ts'
import { applyCommands, newIssue, statusTargets, type BoardCommand } from './commands.ts'
import { patchWholeCopy } from './shared.ts'
import { label } from './rules.ts'
import { saveSnapshot } from './snapshot.ts'
import type { BoardItem, Snapshot } from './types.ts'

/** The item as the commands leave it, or as it was when they do not name it (an item that is not there is never added). */
function writtenItem(item: BoardItem, commands: readonly BoardCommand[], config: Config, today: string): BoardItem {
  const only: Snapshot = { fetchedAt: '', items: [item], openIssues: [] }
  return applyCommands(only, commands, config, today).items.find((one) => label(one) === label(item)) ?? item
}

/**
 * Keeps what a board write that succeeded did, without a read of the board: in the team's board copy, and in the copy the teams of the machine share. The
 * next refresh takes the shared copy while it is fresh, so a write that only reached the team's copy is undone by it. The time either copy was read stays
 * as it was, so its age is still honest.
 */
export function recordBoardWrite(p: Paths, board: BoardSource | undefined, snapshot: Snapshot, commands: readonly BoardCommand[], config: Config, now: Date): void {
  const today = now.toISOString().slice(0, 10)
  saveSnapshot(p, applyCommands(snapshot, commands, config, today))
  if (board !== undefined) patchWholeCopy(board, (item) => writtenItem(item, commands, config, today))
}

/** The most items whose state is asked of the tracker after one command (a bulk write names many); the next refresh corrects the rest. */
const MAX_STATE_READS = 5

/**
 * The state of the written items whose finding depends on it, asked of the tracker one item at a time: an open item that was set Done may have been closed by
 * a merge since the copy was read (open but Done is then no finding), and a closed item set to something else may have been reopened. An item the copy does not
 * have yet (added to the board since it was read) is added to the copy as open, so its state is asked about whatever the Status. An item whose state and Status
 * agree is not asked about, and a read that fails leaves the copy's state as it is (it is logged, and never stops the hook).
 */
export function observedStates(p: Paths, snapshot: Snapshot, commands: readonly BoardCommand[], config: Config, issues: Pick<IssueThread, 'read'>): readonly BoardCommand[] {
  const read = issues.read
  if (read === undefined) return []
  const byLabel = new Map(snapshot.items.map((item) => [label(item), item]))
  const targets = [...new Map(statusTargets(commands).map((target) => [target.label, target])).values()]
  const asked = targets.flatMap(({ label: name, status }) => {
    const known = byLabel.get(name)
    const item = known ?? newIssue(name, config)
    const isDone = status === config.statuses.done
    const isMismatchable = item.kind === 'issue' && Number.isInteger(item.number) && (item.number ?? 0) > 0 && (known === undefined || (isDone && item.state === 'OPEN') || (!isDone && item.state === 'CLOSED'))
    return isMismatchable ? [item] : []
  })
  return asked.slice(0, MAX_STATE_READS).flatMap((item): BoardCommand[] => {
    try {
      const { isOpen } = read(item.repo, item.number as number)
      return [{ kind: 'observed-state', label: label(item), state: isOpen ? 'OPEN' : 'CLOSED' }]
    } catch (error) {
      logError(p, `state of ${label(item)}`, error)
      return []
    }
  })
}
