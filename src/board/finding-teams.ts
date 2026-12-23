import { SCRUM_CLI } from '../cli-path.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { paths } from '../store.ts'
import { readStateMarks } from '../team/state-log.ts'
import { baseName } from '../usage/attribution.ts'
import { label } from './rules.ts'
import type { ScopesRead } from './scopes.ts'
import type { Snapshot } from './types.ts'

export const FINDING_ADDRESSEE_RULE = 'M-FINDING-ADDRESSEE'

/** Another team's record older than this is left out: that team's refresh has stopped, so its lead is not told to get findings. */
const OTHER_STALE_MS = 24 * 3_600_000

/** How many hours back a session of a lead has been seen for the lead to be running (the view of T-NO-SESSION). */
export const LEAD_SEEN_HOURS = 24

/** Whether a session of the lead's name was seen by the hooks of the team in `stateDir` within `LEAD_SEEN_HOURS`. */
export function isLeadSeen(stateDir: string, lead: string, now: Date): boolean {
  const limit = now.getTime() - LEAD_SEEN_HOURS * 3_600_000
  return readStateMarks(paths(stateDir).memberStates).some((mark) => baseName(mark.name) === lead && Date.parse(mark.at) > limit)
}

/**
 * The team each item of the board is for (the value of its team field), by the label that findings name the item with. A label names the repository by its short name, so two items can
 * have the same one: where they are not for the same team, the label tells no team.
 */
function teamsByLabel(snapshot: Snapshot | null): ReadonlyMap<string, string> {
  const items = (snapshot?.items ?? []).map((item) => ({ named: label(item), team: item.team ?? '' }))
  const first = new Map(items.toReversed().map(({ named, team }) => [named, team]))
  const unclear = new Set(items.filter(({ named, team }) => first.get(named) !== team).map(({ named }) => named))
  return new Map([...first].filter(([named, team]) => team !== '' && !unclear.has(named)))
}

/**
 * Findings about an item are for the lead of the team the item is for (the value of its team field). A team with a `team` section lists only its own items, so its findings are its own already.
 * A team with no section lists every item, and so is told the findings of the items of the teams whose lead is running on this machine: those it leaves to that lead. A team has a running lead when
 * a team of this machine has its value as its scope on the same board, has renewed its record in the last day, and `isLeadSeen` says a session of the lead it names was seen. The findings of an item
 * for any other team stay with the team that reads the whole board, and M-FINDING-ADDRESSEE says so, so that they are not left to nobody. Where the records of the teams' scopes cannot be read, or
 * the team's own is missing, nothing is left out.
 */
export function routeToTeams(findings: readonly Finding[], snapshot: Snapshot | null, read: ScopesRead | null, dir: string, now: Date, isLeadSeen: (stateDir: string, lead: string) => boolean): readonly Finding[] {
  if (read === null || read.status !== 'ok') return findings
  const own = read.records.get(dir)
  if (own === undefined || own.key === null || own.field !== null) return findings
  const led = new Set([...read.records].flatMap(([other, one]) => (other !== dir && one.key === own.key && one.value !== null && one.lead !== undefined && now.getTime() - Date.parse(one.at) <= OTHER_STALE_MS && isLeadSeen(other, one.lead) ? [one.value] : [])))
  const teams = teamsByLabel(snapshot)
  const unled = new Map<string, number>()
  const kept = findings.filter((finding) => {
    const team = teams.get(finding.subject)
    if (team === undefined) return true
    if (led.has(team)) return false
    unled.set(team, (unled.get(team) ?? 0) + 1)
    return true
  })
  return unled.size === 0 ? kept : [...kept, unledFinding(unled)]
}

function unledFinding(unled: ReadonlyMap<string, number>): Finding {
  const teams = [...unled].toSorted(([a], [b]) => a.localeCompare(b))
  const words = teams.map(([team, count]) => `"${team}" (${count} ${count === 1 ? 'finding' : 'findings'})`).join(', ')
  return makeFinding({
    rule: FINDING_ADDRESSEE_RULE,
    subject: 'team-values',
    keySuffix: teams.map(([team]) => team).join('|'),
    severity: 'medium',
    message: `Findings about items of ${words} come to this team: no team of this machine whose lead is running has that team value as its scope, so none of their leads is told, and this team reads the whole board`,
    fix: `Give the value to a team (its team.value) and run that team's lead, or move the items to a team that has one; ${SCRUM_CLI} lint lists the findings`,
  })
}
