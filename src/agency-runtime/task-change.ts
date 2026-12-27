import { label } from '../board/rules.ts'
import { assigneeOnBoard, takeItem } from '../board/take.ts'
import type { BoardItem, Snapshot } from '../board/types.ts'
import { recordBoardWrite } from '../board/write-through.ts'
import { isAssignedTo, type Config } from '../config.ts'
import { dropTaken, holdTaken, readTaken, releaseTaken, takenDirOf, type ReleasedState, type TaskState } from '../notices/task-taken.ts'
import { withLock } from '../store.ts'
import { readTicketSessions } from '../tickets/sessions.ts'
import { changeLockOf, ensureChanges, isBegun, isDone, markBegun, markDone, pruneDone } from './change-store.ts'
import type { RuntimeDeps } from './handle.ts'
import { OWNER_ID } from './people.ts'
import { assigneesOf, canChangeAssignee, canChangeStatus, holderOf, isSeenName, newReaderOf, readersOf, stateOf } from './task-state.ts'
import { itemNamed, ticketsOf } from './tickets.ts'
import type { RuntimeError, TaskChangeRequest } from './types.ts'

type Answer = { readonly result: Record<string, never> } | { readonly error: RuntimeError }
type Refusal = { readonly error: RuntimeError }

/** How long a second call for one decision waits for the first. */
export const CHANGE_WAIT_MS = 15_000

const refusal = (status: number, message: string): Refusal => ({ error: { status, message } })
const ok: Answer = { result: {} }
const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 200)

/** The board as it is at this moment: every team's items, and this team's copy of them, which the guards count in. */
type Board = { readonly items: readonly BoardItem[]; readonly snapshot: Snapshot }

function readNow(deps: RuntimeDeps): Board {
  const { ports, now } = deps
  const shared = ports.board.shared
  if (shared === undefined) {
    const snapshot = ports.board.fetchSnapshot(now)
    return { items: snapshot.items, snapshot }
  }
  const whole = shared.readWhole(now)
  return { items: whole.items, snapshot: shared.scope(whole, now) }
}

/** The task a target names: one the team lists and owns. Another team's task is changed by that team's owner, so it is no target here. */
function taskOf(request: TaskChangeRequest, board: Board, deps: RuntimeDeps): BoardItem | Refusal {
  const unknown = refusal(404, `no such task: ${request.target}`)
  const listed = ticketsOf(board.items, deps.config, request.org, request.team, deps.now.toISOString(), false, deps.now, false, false, { status: true, assign: true })
  if ('status' in listed) return { error: listed }
  const tickets = [...listed.epics, ...listed.epics.flatMap((epic) => epic.children), ...listed.withoutEpic]
  const item = tickets.some((ticket) => ticket.ref === request.target) ? itemNamed(board.items, request.target) : undefined
  if (item === undefined) return unknown
  if (item.state !== 'OPEN') return refusal(400, `${label(item)} is closed`)
  // A target is given only for a task of the team whose holder `seen` can carry, so what is refused here was never offered.
  const isOffered = tickets.some((ticket) => ticket.ref === request.target && (ticket.statusWith !== undefined || ticket.assignWith !== undefined))
  return isOffered ? item : unknown
}

const sameName = (a: string | null, b: string | null): boolean => (a === null || b === null ? a === b : isAssignedTo(a, b))
const wantedName = (request: Extract<TaskChangeRequest, { readonly op: 'assign' }>): string | null => request.assignee ?? null

const isAsked = (request: TaskChangeRequest, current: TaskState): boolean => (request.op === 'setStatus' ? current.status === request.status : sameName(current.assignee, wantedName(request)))

const isSeen = (request: TaskChangeRequest, current: TaskState): boolean => current.status === request.seen.status && sameName(current.assignee, request.seen.assignee ?? null)

/** Whether the board says what the first write of an `assign` of a task in progress leaves. */
const isHalfDone = (request: TaskChangeRequest, current: TaskState): boolean =>
  request.seen.status === 'inProgress' && current.status === 'next' && sameName(current.assignee, request.seen.assignee ?? null)

/** Tells the holder, the new holder and the lead, with what the board says now. Nothing when the change took the task from no one. */
function release(deps: RuntimeDeps, id: string, state: ReleasedState, newHolder: string | null): void {
  releaseTaken(takenDirOf(deps.p.dir), id, state, newReaderOf(newHolder, deps.config), deps.now)
}

/** Writes the notice, held back and read by no one, when the change takes the task from an agent of the team. */
function hold(deps: RuntimeDeps, request: TaskChangeRequest, item: BoardItem): boolean {
  const holder = holderOf(item, deps.config, readTicketSessions(deps.p.ticketSessions))
  if (holder === null) return false
  holdTaken(takenDirOf(deps.p.dir), { id: request.id, ref: label(item), itemId: item.itemId, before: stateOf(item, deps.config), by: OWNER_ID, heldAt: deps.now.toISOString(), to: readersOf(holder, deps.config) })
  return true
}

const statusNameOf = (status: TaskState['status'], config: Config): string =>
  ({ backlog: config.statuses.backlog, next: config.statuses.next, inProgress: config.statuses.doing, release: config.statuses.release, done: config.statuses.done })[status]

/** Writes the Status alone and keeps it in the copies of the board. */
function writeStatus(deps: RuntimeDeps, board: Board, item: BoardItem, status: TaskState['status']): void {
  const name = statusNameOf(status, deps.config)
  deps.ports.writer.setStatus(item, name)
  recordBoardWrite(deps.p, deps.ports.board, board.snapshot, [{ kind: 'set-status', label: label(item), status: name }], deps.config, deps.now)
}

function setStatus(request: Extract<TaskChangeRequest, { readonly op: 'setStatus' }>, deps: RuntimeDeps, board: Board, item: BoardItem): Answer {
  const current = stateOf(item, deps.config)
  if (request.status === 'inProgress') {
    if (current.assignee === null) return refusal(400, `${label(item)} is in no one's hands, so it cannot be In Progress`)
    // The guard `scrum board take` passes: the limit, and a task that is blocked.
    const take = { p: deps.p, config: deps.config, writer: deps.ports.writer, board: deps.ports.board, now: deps.now }
    const problem = takeItem(take, board.snapshot, item, item.assignee as string)
    return problem === null ? ok : refusal(400, problem.slice(0, 200))
  }
  const isTaking = current.status === 'inProgress' && hold(deps, request, item)
  writeStatus(deps, board, item, request.status)
  if (isTaking) release(deps, request.id, { ...current, status: request.status }, null)
  return ok
}

/** `isFinishing`: an earlier try stopped between the two writes. */
function assign(request: Extract<TaskChangeRequest, { readonly op: 'assign' }>, deps: RuntimeDeps, board: Board, item: BoardItem, isFinishing: boolean): Answer {
  const { config, ports, now } = deps
  const name = wantedName(request)
  if (name !== null && !assigneesOf(config).includes(name)) return refusal(400, 'the team does not give work to that name')
  const current = stateOf(item, config)
  // A try that finishes keeps the notice it held. Otherwise the board says what was seen, so the task is taken now, also where an earlier notice of this id was read.
  const isTaking = isFinishing ? readTaken(takenDirOf(deps.p.dir), request.id) !== null : hold(deps, request, item)
  markBegun(deps.p.dir, request.id)
  // In Progress says that the assignee is working on it, which the new one has not begun. The Status goes first, so that a stop between leaves the old holder with a task in Next.
  const isMoved = current.status === 'inProgress'
  if (isMoved) writeStatus(deps, board, item, 'next')
  const after: TaskState = { status: isMoved ? 'next' : current.status, assignee: name }
  ports.writer.assign(item, name ?? (config.scripts.clearValue as string))
  const kept = name === null ? undefined : assigneeOnBoard(ports.board, item, now)
  if (kept !== undefined && name !== null && !isAssignedTo(kept, name)) {
    if (isTaking && (isMoved || isFinishing)) release(deps, request.id, { status: after.status, assignee: kept }, null)
    else if (isTaking) dropTaken(takenDirOf(deps.p.dir), request.id)
    return refusal(400, `the board did not keep ${name} as the assignee of ${label(item)}: the Assigned to field probably has no option of that name`)
  }
  recordBoardWrite(deps.p, ports.board, board.snapshot, [{ kind: 'set-assignee', label: label(item), assignee: name }], config, now)
  if (isTaking) release(deps, request.id, after, name)
  return ok
}

/** Compares the board with what the signer saw, and makes the change. */
function apply(request: TaskChangeRequest, deps: RuntimeDeps): Answer {
  const board = readNow(deps)
  const item = taskOf(request, board, deps)
  if ('error' in item) return item
  const current = stateOf(item, deps.config)
  const held = readTaken(takenDirOf(deps.p.dir), request.id)
  if (isAsked(request, current)) {
    // The board says it already: a decision that had begun still owes its notice.
    if (held !== null) release(deps, request.id, current, request.op === 'assign' ? current.assignee : null)
    return ok
  }
  const isFinishing = !isSeen(request, current) && isBegun(deps.p.dir, request.id) && isHalfDone(request, current)
  if (!isSeen(request, current) && !isFinishing) {
    if (held !== null) release(deps, request.id, { ...current, how: 'unfinished' }, null)
    const holder = current.assignee === null || !isSeenName(current.assignee) ? 'no one a name can be given for' : current.assignee
    return refusal(400, `${label(item)} is not as it was seen: it is now ${current.status}, held by ${current.assignee === null ? 'no one' : holder}`)
  }
  return request.op === 'setStatus' ? setStatus(request, deps, board, item) : assign(request, deps, board, item, isFinishing)
}

/**
 * The ops `setStatus` and `assign` (agency#5607): the team's owner changes a task's Status, or who holds it. The board is read at that moment and the change is
 * made only while it says what the signer saw, or says already what is asked. A task taken from an agent is told to the holder, the new holder and the lead
 * (notices/task-taken.ts). A completed id is answered again without a write. A failure of the tracker is a 503, which the node sends again.
 */
export function changeTask(request: TaskChangeRequest, deps: RuntimeDeps): Answer {
  if (request.byParticipant !== undefined && request.byParticipant !== OWNER_ID) return refusal(404, `no such task: ${request.target}`)
  if (!(request.op === 'setStatus' ? canChangeStatus(deps) : canChangeAssignee(deps))) return refusal(503, 'this board cannot take that change from here')
  ensureChanges(deps.p.dir)
  pruneDone(deps.p.dir, deps.now)
  const locked = withLock(changeLockOf(deps.p.dir, request.id), deps.makeWaitMs ?? CHANGE_WAIT_MS, (): Answer => {
    if (isDone(deps.p.dir, request.id, deps.now)) return ok
    try {
      const answer = apply(request, deps)
      if ('result' in answer) markDone(deps.p.dir, request.id, deps.now)
      return answer
    } catch (error) {
      return refusal(503, `the change could not be made now: ${reason(error)}`)
    }
  })
  return locked === null ? refusal(503, 'the same change is being made; ask again') : locked.value
}
