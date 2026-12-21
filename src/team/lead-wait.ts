import type { Config } from '../config.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { Ports } from '../ports/index.ts'
import { localKeyPlanOf } from '../tickets/lead-notice.ts'
import { orgUnitOf } from '../members/org-check.ts'
import { onceUnderLock, readJson, writeJson } from '../store.ts'
import type { MemberState } from './types.ts'

/**
 * What a team's own lead is stuck at, and the lead above it. The team's lead reads the team's findings, so a lead that waits at a permission prompt is
 * the one no finding of the team reaches: the harness tells the lead of the unit above, `upperLead` of the configuration, once for each time the lead waits.
 * The agent that is told is named by the configuration, since the org definition does not say who leads a unit. Only the lead's own wait is read here; this team's
 * harness reads no record of the team above.
 */

export type LeadWait = { readonly name: string; readonly since: string; readonly minutes: number; readonly prompt?: string }

/** What is kept of the lead's wait: when it began, and the outcome of telling the lead above (`isTold`, or the reason the last try failed). */
export type LeadWaitRecord = { readonly since: string; readonly isTold?: true; readonly problem?: string }

const minutesSince = (from: string, now: Date): number => Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60_000))

/** The team's lead when it has stood at a permission prompt for `waitingMinutes` or more; null otherwise. */
export function leadWaitOf(members: readonly MemberState[], config: Config, now: Date): LeadWait | null {
  const lead = members.find((member) => member.name === config.techlead)
  if (lead === undefined || lead.state !== 'waiting' || lead.since === null || Number.isNaN(Date.parse(lead.since))) return null
  const minutes = minutesSince(lead.since, now)
  if (minutes < config.waitingMinutes) return null
  return { name: lead.name, since: lead.since, minutes, ...(lead.prompt === undefined ? {} : { prompt: lead.prompt }) }
}

/** The text the lead above reads: who waits, for how long, and what the prompt asks when it is known. */
export function upperLeadText(config: Config, wait: LeadWait): string {
  const team = orgUnitOf(config) ?? 'a team'
  const asks = wait.prompt === undefined ? '' : ` It asks: ${wait.prompt}`
  return `${wait.name}, the lead of team ${team}, has been stopped at a permission prompt for ${wait.minutes} minutes, and no one of the team can answer it.${asks} Could you look at its window, or tell the owner?`
}

/**
 * At a refresh: tells the lead above, by one agent message written as the team's Worker with its key on this machine, once for each wait of the lead. A wait that
 * ends is forgotten, so the next one is told again. A message the node did not take is tried again at the next refresh, and the reason is told when it differs from
 * the last one. Nothing is sent when no `upperLead` is set (the finding T-WAITING-NO-LEAD-ABOVE says so). The line to tell, or null.
 */
export function tellUpperLead(config: Config, ports: Ports, path: string, members: readonly MemberState[], now: Date, machine: string): string | null {
  return onceUnderLock(path, () => tellUnderLock(config, ports, path, members, now, machine))
}

function tellUnderLock(config: Config, ports: Ports, path: string, members: readonly MemberState[], now: Date, machine: string): string | null {
  const wait = leadWaitOf(members, config, now)
  const before = readJson<LeadWaitRecord | null>(path, null)
  if (wait === null) {
    if (before !== null) writeJson(path, null)
    return null
  }
  const upper = config.upperLead
  const record = before?.since === wait.since ? before : { since: wait.since }
  if (upper === undefined || record.isTold === true) {
    if (before === null || before.since !== wait.since) writeJson(path, record)
    return null
  }
  const key = localKeyPlanOf(config, machine)
  const outcome = 'problem' in key ? ({ kind: 'unreachable', reason: key.problem } as const) : ports.agentMessages.send({ key, toTeam: upper.team, to: upper.name, text: upperLeadText(config, wait) })
  if (outcome.kind === 'taken') {
    writeJson(path, { since: wait.since, isTold: true })
    return `${wait.name} has been stopped at a permission prompt for ${wait.minutes} minutes: ${upper.name} of ${upper.team} is told by agent message`
  }
  const problem = outcome.kind === 'refused' ? `the node refused it: ${outcome.reason}` : `the node could not be reached: ${outcome.reason}`
  writeJson(path, { since: wait.since, problem })
  return record.problem === problem ? null : `${wait.name} has been stopped at a permission prompt for ${wait.minutes} minutes: ${upper.name} of ${upper.team} could not be told by agent message (tried again at the next refresh): ${problem}`
}

/** T-WAITING-NO-LEAD-ABOVE: the lead waits and no `upperLead` says whom to tell, so nothing is sent and no one but the owner can learn of it. */
export function lintLeadAbove(members: readonly MemberState[], config: Config, now: Date): readonly Finding[] {
  const wait = leadWaitOf(members, config, now)
  if (wait === null || config.upperLead !== undefined) return []
  return [
    makeFinding({
      rule: 'T-WAITING-NO-LEAD-ABOVE',
      subject: wait.name,
      keySuffix: wait.since,
      severity: 'low',
      minutes: wait.minutes,
      message: `${wait.name} has been stopped at a permission prompt for ${wait.minutes} minutes${wait.prompt === undefined ? '' : `: ${wait.prompt}`}, and the configuration names no lead above to tell`,
      fix: 'Set `upperLead` (`team`, the id of the unit above, and `name`, its lead) in the configuration; until the org definition says who leads a unit, the configuration is where it is named',
    }),
  ]
}
