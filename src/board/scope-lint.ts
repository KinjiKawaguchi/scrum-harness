import { SCRUM_CLI } from '../cli-path.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import type { ScopeRecord, ScopesRead } from './scopes.ts'

export const SCOPE_UNREAD_RULE = 'M-SCOPE-UNREAD'
export const SCOPE_DOUBLE_RULE = 'M-SCOPE-DOUBLE'
export const SCOPE_ORPHAN_RULE = 'M-SCOPE-ORPHAN'

/** A team's own record older than this means its refresh has not written it for a long time. */
const OWN_STALE_MS = 6 * 3_600_000
/** Another team's record older than this is left out of the checks: that team's refresh has stopped. */
const OTHER_STALE_MS = 24 * 3_600_000

const hoursSince = (at: string, now: Date): number => Math.floor((now.getTime() - Date.parse(at)) / 3_600_000)
const names = (records: readonly ScopeRecord[]): string => records.map((one) => one.name).toSorted().join(', ')

const unread = (why: string): Finding =>
  makeFinding({
    rule: SCOPE_UNREAD_RULE,
    subject: 'scopes',
    severity: 'low',
    message: `${why}, so whether the scopes of the teams that share the board leave an item to nobody or to two teams (${SCOPE_DOUBLE_RULE}, ${SCOPE_ORPHAN_RULE}) is not known`,
    fix: `Run ${SCRUM_CLI} refresh: it writes the team's record. If the file of the teams' scopes in the shared folder cannot be read, it is left as it is and has to be removed by hand`,
  })

/**
 * M-SCOPE-UNREAD (low): the record of the teams' scopes cannot be read, this team's own record is missing or old, or another team's has stopped being renewed, so the two checks that
 * follow rest on less than all the teams. A team on a board that is not shared, or with sharing off, is not compared with anyone and gets none of these three.
 */
function lintUnread(read: ScopesRead, own: ScopeRecord | undefined, others: readonly ScopeRecord[], now: Date): readonly Finding[] {
  if (read.status === 'unreadable') return [unread('The file of the teams\' scopes cannot be read')]
  if (own === undefined) return [unread('This team\'s scope has not been recorded yet')]
  if (now.getTime() - Date.parse(own.at) > OWN_STALE_MS) return [unread(`This team's scope was recorded ${hoursSince(own.at, now)} hours ago`)]
  const stopped = others.filter((one) => now.getTime() - Date.parse(one.at) > OTHER_STALE_MS)
  return stopped.length === 0 ? [] : [unread(`The scope of ${names(stopped)} was last recorded more than a day ago and is left out`)]
}

/**
 * M-SCOPE-DOUBLE (medium): the board copy has team values, and among the teams that read it there are both a team with no `team` section and a team with `adoptsUnassigned`. Each lists the
 * items that have no value, so those items are listed twice. Raised by the teams involved.
 */
function lintDouble(own: ScopeRecord, fresh: readonly ScopeRecord[]): readonly Finding[] {
  if (Object.keys(own.teams).length === 0) return []
  const unscoped = fresh.filter((one) => one.field === null)
  const adopting = fresh.filter((one) => one.adoptsUnassigned)
  if (unscoped.length === 0 || adopting.length === 0 || !(unscoped.includes(own) || adopting.includes(own))) return []
  return [
    makeFinding({
      rule: SCOPE_DOUBLE_RULE,
      subject: 'no-team-items',
      severity: 'medium',
      message: `The items with no Team are listed twice: by ${names(adopting)} (adoptsUnassigned) and by ${names(unscoped)} (no team section), since the board copy has team values`,
      fix: 'Give the team with no team section a team section, or set adoptsUnassigned on none of the teams of this board, so that one team answers for the items with no Team',
    }),
  ]
}

/** M-SCOPE-ORPHAN (low): the board copy has a team value that no team of this machine has as its scope, so none of them lists the items that carry it. */
function lintOrphan(own: ScopeRecord, fresh: readonly ScopeRecord[]): readonly Finding[] {
  const scopes = new Set(fresh.flatMap((one) => (one.value === null ? [] : [one.value])))
  const orphans = Object.entries(own.teams).filter(([value]) => !scopes.has(value)).toSorted(([a], [b]) => a.localeCompare(b))
  if (orphans.length === 0) return []
  const words = orphans.map(([value, count]) => `"${value}" (${count} ${count === 1 ? 'item' : 'items'})`).join(', ')
  return [
    makeFinding({
      rule: SCOPE_ORPHAN_RULE,
      subject: 'team-values',
      keySuffix: orphans.map(([value]) => value).join('|'),
      severity: 'low',
      message: `The board has team values that no team of this machine has as its scope: ${words}. No team of this machine lists those items; a team of another machine may`,
      fix: 'Give the value to a team (its team.value), or move the items to a team that has one',
    }),
  ]
}

/** The findings of how the scopes of the teams that read one board fit together. `read` is null when sharing is off; `dir` is this team's state directory. */
export function lintScopes(read: ScopesRead | null, dir: string, now: Date): readonly Finding[] {
  if (read === null) return []
  const records = read.status === 'ok' ? read.records : new Map<string, ScopeRecord>()
  const own = records.get(dir)
  if (own?.key === null) return []
  const others = [...records].filter(([other, one]) => other !== dir && one.key === own?.key && own !== undefined).map(([, one]) => one)
  const problems = lintUnread(read, own, others, now)
  if (own === undefined) return problems
  const fresh = [own, ...others.filter((one) => now.getTime() - Date.parse(one.at) <= OTHER_STALE_MS)]
  return [...problems, ...lintDouble(own, fresh), ...lintOrphan(own, fresh)]
}
