import { sendProblemOf } from '../talk/send-problem.ts'
import { readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Config } from '../config.ts'
import { lintAll, loadContext } from '../findings/lint.ts'
import { atLeast, makeFinding, type Finding } from '../findings/types.ts'
import { orgUnitOf } from '../members/org-check.ts'
import type { Ports } from '../ports/index.ts'
import { onceUnderLock, paths, readJson, writeJson, type Paths } from '../store.ts'
import { boardToldPath, underBoardTold } from './board-told.ts'
import { localKeyPlanOf } from '../tickets/lead-notice.ts'
import { siblingStateDirs } from '../tickets/epic-sharing.ts'

/** What is kept of telling the lead: the findings told (so that none is told twice), and why the last try failed. */
export type LeadToldRecord = { readonly keys: readonly string[]; readonly problem?: string }

const NAMED = 5
/** The most the message holds: what the lead reads stays the size of a person's note. */
const MOST_CHARS = 1500
const SUMMARY_CHARS = 100

/** The text on one line: line breaks and control characters (the C0 and C1 ones, and DEL) become a space, spaces are folded, and at most `most` characters stay. */
export const oneLine = (text: string, most: number): string => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most)

/** The line for one finding, in a fixed form: the team, the rule, the subject and a short summary. */
export const findingLine = (team: string, finding: Finding): string => `- [${oneLine(team, 60)}] ${finding.rule} ${oneLine(finding.subject, 60)}: ${oneLine(finding.message, SUMMARY_CHARS)}`

/** Names of the teams beside this one that could not tell the lead at their last try: what they kept says so. */
function teamsThatCouldNotTell(p: Paths): readonly string[] {
  return siblingStateDirs(p.dir)
    .filter((dir) => readJson<LeadToldRecord | null>(paths(dir).otherTold, null)?.problem !== undefined)
    .map((dir) => basename(dir))
}

/** The text the lead reads: the new findings of one team in a fixed form, at most five, and the teams that could not tell it theirs. */
export function leadText(team: string, machine: string, fresh: readonly Finding[], silent: readonly string[]): string {
  const more = fresh.length > NAMED ? [`- and ${fresh.length - NAMED} more`] : []
  const lines = [`Team ${oneLine(team, 60)} (on ${oneLine(machine, 40)}) has ${fresh.length} new finding${fresh.length === 1 ? '' : 's'} of high or medium severity:`, ...fresh.slice(0, NAMED).map((finding) => findingLine(team, finding)), ...more]
  const others = silent.length === 0 ? [] : [`Teams that could not tell you their findings: ${silent.map((name) => oneLine(name, 60)).join(', ')}.`]
  return [...lines, ...others].join('\n').slice(0, MOST_CHARS)
}


/**
 * At a refresh: tells the lead above (`upperLead`) of the team's own new high and medium findings, by one agent message written as the team's Worker with its key on this
 * machine, once for each finding: the record of what was told is kept here, so that a refresh that runs twice, or a restart, tells nothing twice. A finding that is gone is
 * forgotten, so one that arises again is told again. A message that was not taken is tried again at the next refresh, and the team's own lint says why it could not (M-LEAD-NOT-TOLD).
 * Nothing is done unless `otherTeams.tell` is on. The line to tell when it could not be sent (and differs from the last), else null.
 */
export function tellLeadOfFindings(p: Paths, config: Config, ports: Ports, now: Date, machine: string): string | null {
  if (config.otherTeams?.tell !== true || config.upperLead === undefined) return null
  return onceUnderLock(p.otherTold, () => tellUnderLock(p, config, ports, now, machine))
}

function tellUnderLock(p: Paths, config: Config, ports: Ports, now: Date, machine: string): string | null {
  const before = readJson<LeadToldRecord | null>(p.otherTold, null)
  const current = lintAll(loadContext(p, config, now, ports.sessions)).active.filter(atLeast('medium')).filter((finding) => finding.rule !== 'M-LEAD-NOT-TOLD')
  // Teams that read the same board copy raise the same findings of it: the lead is told each once, by the first team to see it.
  const text = underBoardTold(boardToldPath(ports.board), current, now, (isToldByOthers, record) => tellFresh({ p, config, ports, now, machine }, before, current, isToldByOthers, record))
  return text
}

type Telling = { readonly p: Paths; readonly config: Config; readonly ports: Ports; readonly now: Date; readonly machine: string }

/** Tells the lead the findings that are new to this team, but for the ones another team told already (those are kept as told). The line to tell when it could not be sent, else null. */
function tellFresh(telling: Telling, before: LeadToldRecord | null, current: readonly Finding[], isToldByOthers: (finding: Finding) => boolean, record: (sent: readonly Finding[]) => void): string | null {
  const { p, config, ports, machine } = telling
  const upper = config.upperLead as NonNullable<Config['upperLead']>
  const told = new Set(before?.keys ?? [])
  const unseen = current.filter((finding) => !told.has(finding.key))
  const fresh = unseen.filter((finding) => !isToldByOthers(finding))
  const covered = unseen.filter(isToldByOthers)
  const stillThere = new Set(current.map((finding) => finding.key))
  const kept = [...told, ...covered.map((finding) => finding.key)].filter((key) => stillThere.has(key))
  const keys = [...new Set(kept)].toSorted()
  if (fresh.length === 0) {
    if (covered.length > 0 || (before !== null && keys.length !== before.keys.length)) writeJson(p.otherTold, { keys, ...(before?.problem === undefined ? {} : { problem: before.problem }) })
    return null
  }
  const team = orgUnitOf(config) ?? basename(p.dir)
  const key = localKeyPlanOf(config, machine)
  const outcome = 'problem' in key ? ({ kind: 'unreachable', reason: key.problem } as const) : ports.agentMessages.send({ key, toTeam: upper.team, to: upper.name, text: leadText(team, machine, fresh, teamsThatCouldNotTell(p)) })
  if (outcome.kind === 'taken') {
    record(fresh)
    writeJson(p.otherTold, { keys: [...new Set([...keys, ...fresh.map((finding) => finding.key)])].toSorted() })
    return `${upper.name} of ${upper.team} is told of ${fresh.length} new finding${fresh.length === 1 ? '' : 's'} of team ${team}`
  }
  const problem = sendProblemOf(outcome)
  writeJson(p.otherTold, { keys, problem })
  return before?.problem === problem ? null : `${upper.name} of ${upper.team} could not be told of ${fresh.length} new finding${fresh.length === 1 ? '' : 's'} of team ${team} (tried again at the next refresh): ${problem}`
}

/** M-LEAD-NOT-TOLD (high): the team is set to tell the lead above of its findings (`otherTeams.tell`) and cannot, so the findings stay in this folder where no lead reads them. */
export function lintLeadTold(record: LeadToldRecord | null, config: Config): readonly Finding[] {
  if (config.otherTeams?.tell !== true) return []
  const reason = config.upperLead === undefined ? 'the configuration names no lead above (`upperLead`)' : record?.problem
  if (reason === undefined) return []
  return [makeFinding({ rule: 'M-LEAD-NOT-TOLD', subject: orgUnitOf(config) ?? 'team', severity: 'high', message: `The findings of this team cannot be told to the lead above: ${reason}`, fix: 'Set `upperLead`, and check that the node serves this team (the org definition is read) and holds its Worker key; the findings are told at the next refresh once it works' })]
}
