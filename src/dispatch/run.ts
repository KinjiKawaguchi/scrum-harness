import { isHandOverHeld } from '../budget/hold.ts'
import { activeFreeze, readFreeze } from '../freeze/freeze.ts'
import { alertStep } from '../alerts/run.ts'
import { label } from '../board/rules.ts'
import type { BoardItem } from '../board/types.ts'
import { isRefreshDue, refreshSnapshot } from '../board/snapshot.ts'
import { takeItem, takeProblem } from '../board/take.ts'
import { hasCodeChanged, SOURCE_DIR } from '../code-change.ts'
import { isOnHold, waitedByMember } from '../members/standby.ts'
import { dispatchOf, type Config } from '../config.ts'
import { followConfig } from '../config-follow.ts'
import { loadContext } from '../findings/lint.ts'
import type { LinkOutcome, Ports } from '../ports/index.ts'
import { waitLooking, type Inbox } from '../talk/wait.ts'
import { appendLine, logError, readJson, releaseLock, tryLock, writeJson, type Paths } from '../store.ts'
import { heldBack, readRefused, saveRefused, withRefusal } from '../tickets/dispatch-refused.ts'
import { decideAction } from './decide.ts'
import { idleGate } from './due.ts'
import { dispatchMessage, nudgeMessage } from './message.ts'
import { observe, readSeen, tokenWith, writeSeen } from './progress.ts'
import { appendDispatch } from './records.ts'
import type { DispatchRecord } from './types.ts'

/** The time to wait before trying again after a hand-over failed. Even if failures continue, it does not try every 30 seconds. */
const FAILURE_BACKOFF_MS = 5 * 60_000

export type DispatchOutcome = { readonly message: string; readonly record: DispatchRecord }

/** The ports used when handing over. They write to the board (and, with the board source, to the copy the teams share), prepare the branch, read work markers, and read members' activity. */
export type DispatchPorts = Pick<Ports, 'writer' | 'code' | 'sessions'> & Partial<Pick<Ports, 'board'>>

/** Prepares the linked branch. Even on failure, the hand-over is not stopped (the text says it could not be prepared). */
function linkBranch(p: Paths, code: Ports['code'], item: BoardItem): LinkOutcome {
  try {
    return code.prepareBranch(item)
  } catch (error) {
    logError(p, 'dispatch-link', error)
    return 'failed'
  }
}

const refusalKey = (memberName: string, item: BoardItem): string => `${memberName} ${label(item)}`

/** The issues the board refused to be handed over to the member, which are still held back at `now`. */
const refusedLabels = (refused: ReturnType<typeof readRefused>, memberName: string, now: Date): readonly string[] =>
  [...heldBack(refused, now)].filter((key) => key.startsWith(`${memberName} `)).map((key) => key.slice(memberName.length + 1))

function isBackingOff(p: Paths, now: Date): boolean {
  const failedAt = readJson<string | null>(p.dispatchFailure, null)
  return failedAt !== null && now.getTime() - Date.parse(failedAt) < FAILURE_BACKOFF_MS
}

/**
 * Sends the next work to a free member (without going through the LLM). If they have their own In Progress issue that is not blocked, no new issue is
 * handed over, and they are nudged to advance it (the board is not rewritten). If there is none, or it is blocked, the next issue is handed over in the fixed order.
 * On a handover, the board's assignee and Status are rewritten. Both leave a record, and the text to send to the member is returned.
 * null when nothing is sent (not free, an acknowledgement exists, nothing to hand over, a failure).
 * Inside the lock the board copy is re-read, so the same issue is not handed to two people.
 */
export function dispatchStep(
  p: Paths,
  config: Config,
  memberName: string,
  now: Date,
  ports: DispatchPorts,
): DispatchOutcome | null {
  if (!dispatchOf(config).enabled || !ports.writer.canAssign || isBackingOff(p, now)) return null
  const quick = loadContext(p, config, now, ports.sessions)
  const quickMember = quick.members.find((member) => member.name === memberName)
  // A member the lead parked to save the week's usage is neither handed work nor nudged, whatever it has In Progress.
  if (isOnHold(quick.standby ?? [], quick.snapshot, config, memberName, now)) return null
  if (quickMember === undefined || !idleGate(quickMember, quick.acks, config, now).isDue) return null
  if (!tryLock(p.dispatchLock)) return null
  try {
    const ctx = loadContext(p, config, now, ports.sessions)
    const member = ctx.members.find((one) => one.name === memberName)
    if (member === undefined || ctx.snapshot === null || !idleGate(member, ctx.acks, config, now).isDue) return null
    const seen = readSeen(p)
    const waited = waitedByMember(ctx.standby ?? [], ctx.snapshot, config, memberName, now, ctx.requests ?? [])
    // An item the board refused to be handed over to this member is left out for a while (see `refusedLabels`), so that the member is handed the next one.
    const refused = readRefused(p.dispatchRefused)
    const action = decideAction(ctx.snapshot, member, ctx.dispatches ?? [], config, now, tokenWith(ports.code.activity), seen, new Set([...waited, ...refusedLabels(refused, memberName, now)]))
    if (action.kind === 'none') {
      if (action.reason === 'progressing') writeSeen(p, observe(seen, memberName, label(action.item), action.token, now))
      return null
    }
    // While the weekly budget is used no new work is handed out; a nudge to move the member's own work forward still goes.
    // The lead's freeze of new work holds the same way.
    if (action.kind === 'dispatch' && (isHandOverHeld(p.budget, now) || activeFreeze(readFreeze(p.freeze), now) !== null)) return null
    const { item } = action
    if (action.kind === 'nudge') {
      writeSeen(p, observe(seen, memberName, label(item), action.token, now))
      const record: DispatchRecord = { kind: 'nudge', at: now.toISOString(), member: memberName, label: label(item), title: item.title, progress: action.token }
      appendDispatch(p, record)
      appendLine(p.events, JSON.stringify({ type: 'nudged', count: action.count, ...record }))
      return { message: nudgeMessage(item, memberName, config), record }
    }
    // The item is taken by the rule `scrum board take` follows (the In Progress limit, in-progress by excluded authors counted too; an item of someone else is not taken). If it does not pass, nothing is handed over
    if (takeProblem(ctx.snapshot, item, memberName, config) !== null) return null
    const refusal = takeItem({ p, config, writer: ports.writer, board: ports.board, now }, ctx.snapshot, item, memberName)
    if (refusal !== null) {
      // The rules allow it and the board does not: it is said once, in the log, with what to do, and the item is not tried for this member again for a while.
      saveRefused(p.dispatchRefused, withRefusal(refused, refusalKey(memberName, item), refusal, now))
      logError(p, 'dispatch', new Error(`${label(item)} was not handed to ${memberName}: ${refusal}`))
      return null
    }
    const branch = linkBranch(p, ports.code, item)
    const record: DispatchRecord = { at: now.toISOString(), member: memberName, label: label(item), title: item.title, ...(typeof branch === 'object' && branch !== null ? { branch: branch.name } : {}) }
    appendDispatch(p, record)
    appendLine(p.events, JSON.stringify({ type: 'dispatched', tier: action.tier, ...record }))
    return { message: dispatchMessage(item, memberName, config, branch), record }
  } catch (error) {
    logError(p, 'dispatch', error)
    writeJson(p.dispatchFailure, now.toISOString())
    return null
  } finally {
    releaseLock(p.dispatchLock)
  }
}

export type MemberWatchOptions = { readonly maxMs: number; readonly intervalMs: number; /** Takes a message of the owner for this session; looked at every 2 seconds while the loop waits */ readonly inbox?: Inbox }

/**
 * Started with asyncRewake from a member's Stop and SessionStart. Re-fetches the board periodically, and when the time comes to hand over to this person,
 * hands over and returns that text (exit 2 wakes this session). Only one runs per member.
 */
export async function runMemberWatch(
  p: Paths,
  started: Config,
  memberName: string,
  options: MemberWatchOptions,
  ports: Ports,
): Promise<string | null> {
  const lock = p.memberWatchLock(memberName)
  if (!tryLock(lock)) return null
  const current = followConfig(p.dir, started)
  const startedAt = Date.now()
  const deadline = startedAt + options.maxMs
  try {
    while (Date.now() < deadline && !hasCodeChanged(SOURCE_DIR, startedAt)) {
      const taken = options.inbox?.() ?? null
      if (taken !== null) return taken
      const now = new Date()
      const config = current()
      if (isRefreshDue(p, config, now)) refreshSnapshot(p, config, now, ports.board)
      const outcome = dispatchStep(p, config, memberName, now, ports)
      alertStep(p, config, now, { notify: ports.notify, sessions: ports.sessions, isLiaison: false })
      if (outcome !== null) return outcome.message
      const arrived = await waitLooking(options.intervalMs, options.inbox)
      if (arrived !== null) return arrived
    }
    return null
  } catch (error) {
    logError(p, 'dispatch-watch', error)
    return null
  } finally {
    releaseLock(lock)
  }
}
