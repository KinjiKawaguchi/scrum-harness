import { label } from '../board/rules.ts'
import { loadSnapshot } from '../board/snapshot.ts'
import { takeItem, takeProblem } from '../board/take.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import type { TicketRef } from './ref.ts'
import type { TicketDeps } from './launch.ts'

/** The board item of the ticket in the team's copy of the board, or null when the copy is not there or does not hold it (then nothing is known of who works on it). */
function boardItemOf(deps: TicketDeps, repo: string, ref: TicketRef): { readonly snapshot: Snapshot; readonly item: BoardItem } | null {
  const snapshot = deps.paths === undefined ? null : loadSnapshot(deps.paths)
  const item = snapshot?.items.find((one) => one.repo === repo && one.number === ref.number)
  return snapshot === null || item === undefined ? null : { snapshot, item }
}

/**
 * Why a ticket session may not start for the board item of the ticket, or null: the rule `scrum board take` follows, for the member who starts it (`--as`, or the
 * name of the session that runs the command). Without a name, an item that is assigned to someone is refused, and says whom to start it for.
 */
export function claimProblem(config: Config, deps: TicketDeps, repo: string, ref: TicketRef): string | null {
  const found = boardItemOf(deps, repo, ref)
  if (found === null) return null
  const { snapshot, item } = found
  if (deps.starter === undefined) {
    const assignee = item.assignee ?? ''
    return assignee === '' ? null : `${label(item)} is assigned to ${assignee}: start it for them with --as ${assignee}`
  }
  return takeProblem(snapshot, item, deps.starter, config)
}

/** After a session started: the item is In Progress, assigned to the member who started it. A line to add to what is told when that could not be written, else null. */
export function claimItem(config: Config, ports: Ports, deps: TicketDeps, repo: string, ref: TicketRef): string | null {
  const found = boardItemOf(deps, repo, ref)
  if (found === null || deps.starter === undefined || deps.paths === undefined) return null
  try {
    const problem = takeItem({ p: deps.paths, config, writer: ports.writer, board: ports.board, now: deps.now() }, found.snapshot, found.item, deps.starter)
    return problem === null ? null : `the board was not written: ${problem}`
  } catch (error) {
    return `the board was not written: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`
  }
}
