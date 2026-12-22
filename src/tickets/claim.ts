import { label } from '../board/rules.ts'
import { loadSnapshot } from '../board/snapshot.ts'
import { takeItem, takeProblem, undoTake } from '../board/take.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import { isAssignedTo, type Config } from '../config.ts'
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

/** What taking the item came to: why it was not taken, and the item as it was before, when it was taken (what is put back when the session does not start). */
export type Claim = { readonly problem: string | null; readonly before: BoardItem | null }

/**
 * Before a session starts: the item is In Progress, assigned to the member who starts it, written the way `scrum board take` writes it. The reason it was not taken (null when it was, or
 * when nothing is known of it: no copy of the board, or no member to take it for), and the item as it was before it was taken. When it is not taken, no session starts: an item In
 * Progress that the board does not show assigned is one that another member, working from the board, takes up too. A board whose Assigned to field has no option for the member keeps no assignee, and says so here.
 */
export function claimItem(config: Config, ports: Ports, deps: TicketDeps, repo: string, ref: TicketRef): Claim {
  const found = boardItemOf(deps, repo, ref)
  if (found === null || deps.starter === undefined || deps.paths === undefined) return { problem: null, before: null }
  const take = { p: deps.paths, config, writer: ports.writer, board: ports.board, now: deps.now() }
  try {
    const problem = takeItem(take, found.snapshot, found.item, deps.starter)
    return { problem, before: problem === null ? found.item : null }
  } catch (error) {
    return { problem: `the board was not written: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`, before: null }
  }
}

/**
 * After the session could not be started: the item this start took, if it is still as the start left it (In Progress, the member's), is put back as it was (its Status and its assignee, not Next with no one), so that what the start did not take is
 * left alone. What is told of it when that could not be done, else an empty text.
 */
export function giveBackItem(config: Config, ports: Ports, deps: TicketDeps, repo: string, ref: TicketRef, before: BoardItem): string {
  const found = boardItemOf(deps, repo, ref)
  if (found === null || deps.starter === undefined || deps.paths === undefined) return ''
  // The board is looked at again: what someone moved while the session was being started (to another member, to review) is theirs and is not written over.
  if (found.item.status !== config.statuses.doing || !isAssignedTo(found.item.assignee, deps.starter)) return ''
  const take = { p: deps.paths, config, writer: ports.writer, board: ports.board, now: deps.now() }
  try {
    const problem = undoTake(take, found.snapshot, before, deps.starter)
    return problem === null ? '' : `; the item stays taken for ${deps.starter}: ${problem}`
  } catch (error) {
    return `; the item stays taken for ${deps.starter}: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`
  }
}
