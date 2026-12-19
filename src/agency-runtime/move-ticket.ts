import { label } from '../board/rules.ts'
import { patchWholeCopy, readWholeCopy } from '../board/shared.ts'
import { loadSnapshot, saveSnapshot } from '../board/snapshot.ts'
import type { BoardItem } from '../board/types.ts'
import type { Config } from '../config.ts'
import type { RuntimeDeps } from './handle.ts'
import { ticketsOf } from './tickets.ts'
import type { MoveTicketRequest, RuntimeError, WorkStatus } from './types.ts'

const refusal = (status: number, message: string): RuntimeError => ({ status, message })

/** The board's name for a work status, as the team's configuration names it. */
const statusNameOf = (status: WorkStatus, config: Config): string => {
  const names: Readonly<Record<WorkStatus, string>> = { backlog: config.statuses.backlog, next: config.statuses.next, inProgress: config.statuses.doing, release: config.statuses.release, done: config.statuses.done }
  return names[status]
}

/** The items of the whole board as the tickets op reads them: the shared copy of every team's items, else the team's own copy. Null when neither is there. */
function boardItems(deps: RuntimeDeps): { readonly items: readonly BoardItem[]; readonly generatedAt: string } | null {
  const whole = readWholeCopy(deps.ports.board)
  if (whole !== null) return { items: whole.board.items, generatedAt: whole.fetchedAt }
  const own = deps.config.team === undefined ? loadSnapshot(deps.p) : null
  return own === null ? null : { items: own.items, generatedAt: own.fetchedAt }
}

/** The item with the new Status; the item is what it was when it is not the one written. */
const withStatus = (target: BoardItem, status: string) => (item: BoardItem): BoardItem => (item.itemId === target.itemId ? { ...item, status } : item)

/**
 * The moveTicket op: sets the board's Status of the ticket `target` names (a ticket's `moveWith` in the `tickets` answer) to `status`, with the harness's own
 * login. Only a ticket the team lists is a target, so a team cannot move another team's items by a reference it made up; anything else is a 404. The node has
 * checked `from` against `root.agentDelegations` of the signed definition and its reach, so the harness does not check that again (the op trusts its caller as the node, as `prioritize` does). The shared copy of the board and the
 * team's own copy take the new Status at once, so the next `tickets` answer and the dispatch see it.
 */
export function moveTicket(request: MoveTicketRequest, deps: RuntimeDeps): { readonly result: Record<string, never> } | { readonly error: RuntimeError } {
  const { p, config, ports } = deps
  if (ports.writer.canSetStatus !== true) return { error: refusal(503, 'this board cannot take a Status from here') }
  const board = boardItems(deps)
  if (board === null) return { error: refusal(503, 'the board has not been read yet') }
  const listed = ticketsOf(board.items, config, request.org, request.team, board.generatedAt, false, undefined, false, true)
  if ('status' in listed) return { error: listed }
  const found = [...listed.epics, ...listed.epics.flatMap((epic) => epic.children), ...listed.withoutEpic].find((ticket) => ticket.moveWith === request.target)
  const item = found === undefined ? undefined : board.items.find((one) => label(one) === found.ref)
  if (item === undefined) return { error: refusal(404, `no such ticket: ${request.target}`) }
  const name = statusNameOf(request.status, config)
  if (item.status !== name) {
    try {
      ports.writer.setStatus(item, name)
    } catch (error) {
      return { error: refusal(503, `could not set the Status: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`) }
    }
  }
  const change = withStatus(item, name)
  patchWholeCopy(ports.board, change)
  const own = loadSnapshot(p)
  if (own !== null) saveSnapshot(p, { ...own, items: own.items.map(change) })
  return { result: {} }
}
