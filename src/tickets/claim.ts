import { label } from '../board/rules.ts'
import { loadSnapshot } from '../board/snapshot.ts'
import { releaseItem, takeItem, takeProblem } from '../board/take.ts'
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

/**
 * Before a session starts: the item is In Progress, assigned to the member who starts it, written the way `scrum board take` writes it. The reason it was not taken, or null when it
 * was (or nothing is known of it: no copy of the board, or no member to take it for). When it is not taken, no session starts: an item In Progress that the board does not show
 * assigned is one that another member, working from the board, takes up too. A board whose Assigned to field has no option for the member keeps no assignee, and says so here.
 */
export function claimItem(config: Config, ports: Ports, deps: TicketDeps, repo: string, ref: TicketRef): string | null {
  const found = boardItemOf(deps, repo, ref)
  if (found === null || deps.starter === undefined || deps.paths === undefined) return null
  const take = { p: deps.paths, config, writer: ports.writer, board: ports.board, now: deps.now() }
  try {
    return takeItem(take, found.snapshot, found.item, deps.starter)
  } catch (error) {
    return `the board was not written: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`
  }
}

/**
 * After the session could not be started: the item taken for it is given back (Status to Next, assignee cleared), so that it is ready work again and no one holds it. What is told of
 * it when that could not be done, else an empty text.
 */
export function giveBackItem(config: Config, ports: Ports, deps: TicketDeps, repo: string, ref: TicketRef): string {
  const found = boardItemOf(deps, repo, ref)
  if (found === null || deps.starter === undefined || deps.paths === undefined) return ''
  const take = { p: deps.paths, config, writer: ports.writer, board: ports.board, now: deps.now() }
  try {
    const problem = releaseItem(take, found.snapshot, found.item, deps.starter)
    return problem === null ? '' : `; the item stays taken for ${deps.starter}: ${problem}`
  } catch (error) {
    return `; the item stays taken for ${deps.starter}: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`
  }
}
