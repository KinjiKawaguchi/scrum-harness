import { createHash } from 'node:crypto'
import { isLeadSeen } from '../board/finding-teams.ts'
import { readScopes, type ScopeRecord } from '../board/scopes.ts'
import { sharedDir } from '../board/shared.ts'
import type { Config } from '../config.ts'
import { lintAll, loadContext } from '../findings/lint.ts'
import { atLeast, makeFinding, type Finding } from '../findings/types.ts'
import { orgUnitOf } from '../members/org-check.ts'
import type { Ports } from '../ports/index.ts'
import { onceUnderLock, readJson, writeJson, type Paths } from '../store.ts'
import { localKeyPlanOf } from '../tickets/lead-notice.ts'
import { sendProblemOf } from '../talk/send-problem.ts'
import { basename } from 'node:path'
import { findingLine, oneLine } from './tell.ts'

/**
 * What was told of each finding of a team's tickets, by the key of the finding: the fingerprint of what it said, so that one that is changed is told again and one that is not is told once.
 * `problems`: for each team value whose lead could not be told at the last try, why (said once for each reason, and M-TICKET-LEAD-NOT-TOLD stands while it is there).
 */
export type TicketToldRecord = { readonly told: Readonly<Record<string, string>>; readonly problems: Readonly<Record<string, string>> }

const textsOf = (value: unknown): Readonly<Record<string, string>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {}

/** The record at `path`. A file with the fingerprints alone, at its top level, is read as what was told, so that nothing is told twice; what is not of the form counts as nothing told. */
export function readTicketTold(path: string): TicketToldRecord {
  const value = readJson<unknown>(path, null)
  const isWhole = typeof value === 'object' && value !== null && ('told' in value || 'problems' in value)
  if (!isWhole) return { told: textsOf(value), problems: {} }
  const { told, problems } = value as { readonly told?: unknown; readonly problems?: unknown }
  return { told: textsOf(told), problems: textsOf(problems) }
}

const NAMED = 5
const MOST_CHARS = 1500
const fingerprint = (finding: Finding): string => createHash('sha256').update(`${finding.team ?? ''}\n${finding.message}`).digest('hex').slice(0, 16)

/** The record of the team whose scope is `team` that has a lead running on this machine and a unit to write to, on the board this team reads, or null. */
function recordOfRunningLead(read: ReturnType<typeof readScopes>, dir: string, team: string, now: Date): { readonly dir: string; readonly record: ScopeRecord } | null {
  if (read.status !== 'ok') return null
  const own = read.records.get(dir)
  if (own === undefined || own.key === null) return null
  const running = [...read.records].filter(([other, one]) => {
    const isFresh = now.getTime() - Date.parse(one.at) <= 24 * 3_600_000
    return other !== dir && one.key === own.key && isFresh && one.lead !== undefined && one.unit !== undefined && isLeadSeen(other, one.lead, now)
  })
  // A team that carries an Epic by its name has no value on the board: it is found by its unit, but only where no team of this board has the value, running or not (a team that has it and
  // whose lead is not running is not replaced by another team whose unit is named alike).
  const isKnown = [...read.records.values()].some((one) => one.key === own.key && one.value === team)
  const found = isKnown ? running.find(([, one]) => one.value === team) : running.find(([, one]) => one.unit?.toLowerCase() === team.toLowerCase())
  return found === undefined ? null : { dir: found[0], record: found[1] }
}

/** Whether the lead the record names is the lead above this team, which is told of all the findings of this team already (`tellLeadOfFindings`). */
const isLeadAbove = (config: Config, record: ScopeRecord): boolean => config.upperLead !== undefined && config.upperLead.team === record.unit && config.upperLead.name.toLowerCase() === record.lead?.toLowerCase()

function textFor(team: string, from: string, machine: string, findings: readonly Finding[]): string {
  const more = findings.length > NAMED ? [`- and ${findings.length - NAMED} more`] : []
  const lines = [`Team ${oneLine(from, 60)} (on ${oneLine(machine, 40)}) has ${findings.length} new finding${findings.length === 1 ? '' : 's'} of high or medium severity about tickets that are for team ${oneLine(team, 60)}:`, ...findings.slice(0, NAMED).map((finding) => findingLine(from, finding)), ...more]
  return lines.join('\n').slice(0, MOST_CHARS)
}

/**
 * At a refresh: tells the lead of a team of the new findings of this team's tickets that are for that team (`finding.team`: the team value its Epic, or the ticket itself, has on the
 * board), by one agent message written as this team's Worker with its key on this machine. The finding stays here, with the team that started the session. The lead is told when the
 * finding appears and when what it says changes, and not at every refresh: what was told is kept by the fingerprint of the finding. A finding that is gone is forgotten, so one that arises
 * again is told again. The lead must be running on this machine (a team of the machine has that team value as its scope, and a session of its lead was seen lately); otherwise nothing is sent,
 * and the finding is the one this team's own lint shows. Nothing is done unless `otherTeams.tell` is on. The line to tell when a message could not be sent, else null.
 */
export function tellTicketLeads(p: Paths, config: Config, ports: Ports, now: Date, machine: string, directory: string | null = sharedDir()): string | null {
  if (config.otherTeams?.tell !== true || directory === null) return null
  return onceUnderLock(p.ticketTold, () => tellUnderLock(p, config, ports, now, machine, directory))
}

/** The reason a lead could not be told, for a team value: the key's own problem, or what the node said of the message. */
type Attempt = { readonly told: readonly Finding[]; readonly problem: string | null }

function attempt(ports: Ports, key: ReturnType<typeof localKeyPlanOf>, from: string, machine: string, team: string, fresh: readonly Finding[], target: ScopeRecord): Attempt {
  if ('problem' in key) return { told: [], problem: key.problem }
  const outcome = ports.agentMessages.send({ key, toTeam: target.unit as string, to: target.lead as string, text: textFor(team, from, machine, fresh) })
  return outcome.kind === 'taken' ? { told: fresh, problem: null } : { told: [], problem: sendProblemOf(outcome) }
}

function tellUnderLock(p: Paths, config: Config, ports: Ports, now: Date, machine: string, directory: string): string | null {
  const before = readTicketTold(p.ticketTold)
  // What this team reads of other teams is left out: the team that started the session tells of its tickets itself.
  const current = lintAll({ ...loadContext(p, config, now, ports.sessions), otherTeams: [] }).active.filter(atLeast('medium')).filter((finding) => finding.team !== undefined)
  const scopes = readScopes(directory)
  const stillThere = new Set(current.map((finding) => finding.key))
  const told: Record<string, string> = Object.fromEntries(Object.entries(before.told).filter(([key]) => stillThere.has(key)))
  const problems: Record<string, string> = {}
  const key = localKeyPlanOf(config, machine)
  const from = orgUnitOf(config) ?? basename(p.dir)
  const lines: string[] = []
  for (const team of [...new Set(current.map((finding) => finding.team as string))].toSorted()) {
    const fresh = current.filter((finding) => finding.team === team && before.told[finding.key] !== fingerprint(finding))
    const target = fresh.length === 0 ? null : recordOfRunningLead(scopes, p.dir, team, now)
    if (target === null || isLeadAbove(config, target.record)) continue
    const tried = attempt(ports, key, from, machine, team, fresh, target.record)
    for (const finding of tried.told) told[finding.key] = fingerprint(finding)
    if (tried.problem === null) continue
    problems[team] = tried.problem
    if (before.problems[team] !== tried.problem) lines.push(`The lead of ${team} could not be told of ${fresh.length} finding${fresh.length === 1 ? '' : 's'} of tickets that are for it (tried again at the next refresh): ${tried.problem}`)
  }
  writeJson(p.ticketTold, { told, problems })
  return lines.length === 0 ? null : lines.join('\n')
}

/** M-TICKET-LEAD-NOT-TOLD (medium): the lead of a team could not be told of the findings of the tickets that are for it (the last agent message was not taken, or this team has no key to send it); the reason is shown. */
export function lintTicketLeadsTold(record: TicketToldRecord | null, config: Config): readonly Finding[] {
  if (config.otherTeams?.tell !== true || record === null) return []
  return Object.entries(record.problems).toSorted(([one], [other]) => one.localeCompare(other)).map(([team, reason]) =>
    makeFinding({
      rule: 'M-TICKET-LEAD-NOT-TOLD',
      subject: team,
      severity: 'medium',
      message: `The findings of the tickets that are for team ${team} cannot be told to its lead: ${reason}`,
      fix: 'Check that the node serves this team and holds its Worker key; the findings are told at the next refresh once it works',
    }),
  )
}
