import type { Ack } from '../findings/acks.ts'
import type { Snapshot } from '../board/types.ts'
import type { Ports } from '../ports/index.ts'
import { appendLine, readJson, writeJson, type Paths } from '../store.ts'
import { parseCiWaitKey, type CiWait } from './ci-wait.ts'

/**
 * Drops the T-IDLE acknowledgements of members that wait on a pull request's checks once those have finished, so that a member that is idle after that is told again.
 * Called when the board is refreshed, and nowhere else, so that GitHub is read at that pace only: a pull request that the board copy shows closed is dropped without
 * a read, each pull request is read once however many members wait on it, and one that cannot be read keeps its acknowledgement (it ends by its deadline, at most 1 hour).
 * Returns the lines to print.
 */
export function dropFinishedCiAcks(p: Paths, ports: Ports, snapshot: Snapshot | null, now: Date): readonly string[] {
  const acks = readJson<readonly Ack[]>(p.acks, [])
  const waiting = acks.filter((ack) => ack.rule === 'T-IDLE' && ack.waitsOn !== undefined && Date.parse(ack.until) > now.getTime())
  if (waiting.length === 0) return []
  const finished = new Map<string, string>()
  for (const key of new Set(waiting.map((ack) => ack.waitsOn ?? ''))) {
    const wait = parseCiWaitKey(key)
    const reason = wait === null ? null : finishedReason(wait, ports, snapshot)
    if (reason !== null) finished.set(key, reason)
  }
  const dropped = waiting.filter((ack) => finished.has(ack.waitsOn ?? ''))
  if (dropped.length === 0) return []
  writeJson(p.acks, acks.filter((ack) => !dropped.includes(ack)))
  for (const ack of dropped) appendLine(p.events, JSON.stringify({ at: now.toISOString(), type: 'ack-dropped', rule: ack.rule, subject: ack.subject, waitsOn: ack.waitsOn }))
  return dropped.map((ack) => `${ack.subject}: the wait on ${ack.waitsOn} is over (${finished.get(ack.waitsOn ?? '')}), so its acknowledgement is dropped`)
}

/** Why the wait is over, or null when it is not (or cannot be told). The board copy is looked at first; GitHub is read only for a pull request it does not show closed. */
function finishedReason(wait: CiWait, ports: Ports, snapshot: Snapshot | null): string | null {
  const item = snapshot?.items.find((one) => one.kind === 'pr' && one.number === wait.number && one.repo.toLowerCase() === wait.repo.toLowerCase())
  if (item !== undefined && item.state !== null && item.state !== 'OPEN') return `the pull request is ${item.state.toLowerCase()}`
  return ports.code.checksFinished?.(wait.repo, wait.number) === 'finished' ? 'its checks have finished' : null
}
