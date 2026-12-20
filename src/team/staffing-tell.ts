import type { Snapshot } from '../board/types.ts'
import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import { localKeyPlanOf } from '../tickets/lead-notice.ts'
import { readJson, writeJson } from '../store.ts'
import { staffingText, staffingWaits, waitHoursOf, type ReadySince } from './staffing.ts'
import type { MemberState } from './types.ts'

/**
 * T-NEEDS-MEMBERS reaches the lead of the team in the team's own findings, which a lead that runs on another machine does not read: a team that runs here with an
 * empty roster has its lead somewhere else. So the harness also tells the lead named by `upperLead`, by one agent message written as the team's Worker with its key on
 * this machine, when ready work has waited, and again after another `staffing.waitHours` while it still does. A wait that ends is forgotten, so the next one is told at once.
 * A message the node did not take is tried again at the next refresh, and the reason is told when it differs from the last one.
 */

/** What is kept of the telling: when the lead was last told of the wait that stands (`toldAt`), or the reason the last try failed. */
export type StaffingTold = { readonly toldAt?: string; readonly problem?: string }

const HOUR_MS = 3_600_000

export function tellLeadOfStaffing(config: Config, ports: Ports, path: string, members: readonly MemberState[], snapshot: Snapshot | null, readySince: ReadySince, now: Date, machine: string): string | null {
  const before = readJson<StaffingTold | null>(path, null)
  const waits = snapshot === null ? [] : staffingWaits(snapshot, members, config, readySince, now)
  if (snapshot === null || waits.length === 0) {
    if (before !== null) writeJson(path, null)
    return null
  }
  const upper = config.upperLead
  const isDue = before?.toldAt === undefined || now.getTime() - Date.parse(before.toldAt) >= waitHoursOf(config) * HOUR_MS
  if (upper === undefined || !isDue) return null
  const key = localKeyPlanOf(config, machine)
  const outcome = 'problem' in key ? ({ kind: 'unreachable', reason: key.problem } as const) : ports.agentMessages.send({ key, toTeam: upper.team, to: upper.name, text: staffingText(config, waits, snapshot) })
  if (outcome.kind === 'taken') {
    writeJson(path, { toldAt: now.toISOString() })
    return `${waits.length} ready issue${waits.length === 1 ? ' waits' : 's wait'} with no member idle: ${upper.name} of ${upper.team} is told to add members, by agent message`
  }
  const problem = outcome.kind === 'refused' ? `the node refused it: ${outcome.reason}` : `the node could not be reached: ${outcome.reason}`
  writeJson(path, { ...(before?.toldAt === undefined ? {} : { toldAt: before.toldAt }), problem })
  return before?.problem === problem ? null : `${waits.length} ready issue${waits.length === 1 ? ' waits' : 's wait'} with no member idle: ${upper.name} of ${upper.team} could not be told to add members (tried again at the next refresh): ${problem}`
}
