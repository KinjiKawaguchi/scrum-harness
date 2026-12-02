import { makeFinding, type Finding } from '../findings/types.ts'
import type { GraphqlAllowance, GraphqlCost } from '../ports/index.ts'
import type { CostRecord } from './shared.ts'
import type { UseSummary } from './graphql-use.ts'

/**
 * GitHub serves GraphQL from more than one counter, each with its own count and reset time, and `rate_limit` (REST) shows only one of them (seen on one login in
 * one hour: 4973 against 4707, the answers of the same query alternating). So what is left is read from every place that says: `rate_limit`, and the `remaining`
 * the harness's last board read was answered with. The smallest of those that are still of the hour that is going is taken, since the lower counter is the one
 * that refuses first.
 */
export function lowestAllowance(readings: readonly (GraphqlAllowance | null | undefined)[], now: Date): GraphqlAllowance | null {
  return readings
    .flatMap((reading) => (reading === null || reading === undefined || reading.limit <= 0 || now.getTime() >= Date.parse(reading.resetAt) ? [] : [reading]))
    .reduce<GraphqlAllowance | null>((lowest, reading) => (lowest === null || reading.remaining / reading.limit < lowest.remaining / lowest.limit ? reading : lowest), null)
}

/** What a board read's answer says is left, as an allowance (none when the answer did not say). */
export const answerAsAllowance = (cost: GraphqlCost | undefined | null): GraphqlAllowance | null =>
  cost === undefined || cost === null ? null : { remaining: cost.remaining, limit: cost.limit, resetAt: cost.resetAt }

/** The lead is warned when what is left of the hour's GraphQL points is below this fraction of the limit. */
export const LOW_FRACTION = 0.2

/** A reading older than this says nothing about the hour that is going now. */
const STALE_MS = 60 * 60_000

const clock = (iso: string): string => iso.slice(11, 16)

/**
 * B-GRAPHQL-LOW: the board read says that less than a fifth of the hour's GraphQL points is left. Every harness, member, daemon, and tool that uses the owner's
 * login spends from the same allowance, and past it GitHub refuses reads and, before that, the creation of comments, issues, and pull requests. Medium, so
 * the lead hears of it once for the hour (the key has the time the allowance resets). It is not shown once that time has passed. What is left is the lower of
 * what the board read's answer said, the lowest answer the team has had this hour (`low`: a copy another team read replaces `cost`, and with it a low answer
 * of the team's own), and what `rate_limit` said at the refresh (`rest`), since they can be two counters (see `lowestAllowance`). `counted` says what the
 * harness of this machine counted of its own in the hour that ends at a given reset (the hour GitHub counts, the same as `scrum graphql` shows, and not the last
 * sixty minutes): the message says how little of the used points that is, when it is little, for the rest is not the harness's to cut.
 */
export function lintGraphqlAllowance(record: CostRecord | null, now: Date, counted?: (resetAt: string) => number): readonly Finding[] {
  if (record === null || now.getTime() - Date.parse(record.boardAt) > STALE_MS) return []
  const answered = answerAsAllowance(record.cost)
  const left = lowestAllowance([answered, record.low, record.rest], now)
  if (left === null || left.remaining >= left.limit * LOW_FRACTION) return []
  const cost = left
  return [
    makeFinding({
      rule: 'B-GRAPHQL-LOW',
      subject: 'github',
      severity: 'medium',
      message: `Only ${cost.remaining} of ${cost.limit} GraphQL points are left this hour (they reset at ${clock(cost.resetAt)} UTC, ${left === record.rest ? `from rate_limit, as of the refresh at ${clock(record.at)} UTC` : left === answered ? `as of the board read at ${clock(record.boardAt)} UTC` : 'the lowest answer of a board read this hour'}). Every harness, member, and daemon that uses this login spends from them${countedWords(counted?.(cost.resetAt), cost.limit - cost.remaining)}`,
      fix: 'Hold back what reads GitHub in bulk (board refreshes, scans, full test runs that call it) until the reset; teams on one machine share one board read (SCRUM_SHARED_DIR), so check that sharing is on',
      keySuffix: cost.resetAt,
    }),
  ]
}

/** The part of the used points that the harness on this machine counted, and who spent the rest. Empty when it is not known. */
function countedWords(counted: number | undefined, used: number): string {
  if (counted === undefined || used <= 0) return ''
  const own = Math.min(Math.round(counted), used)
  return `. The harness on this machine counted about ${own} of the ${used} used (${Math.round((own / used) * 100)}%); the rest was spent by other machines, members' own gh calls, and scripts (\`scrum graphql\` shows the split)`
}

/** The words `scrum refresh` adds about how it got the board and what that cost. Empty when there is nothing to say. */
export function describeCost(record: CostRecord | null, now: Date): string {
  if (record === null) return ''
  const left = record.cost === undefined ? '' : `${record.cost.remaining} of ${record.cost.limit} GraphQL points left, they reset at ${clock(record.cost.resetAt)} UTC`
  if (record.via === 'held') {
    const age = Math.max(0, Math.round((now.getTime() - Date.parse(record.boardAt)) / 1000))
    return `board read held back to leave the GraphQL points to others (${left}); using the copy read ${age} seconds ago`
  }
  if (record.via === 'fetched') return `board read: ${record.cost === undefined ? 'the cost is not known' : `${record.cost.cost} GraphQL points (${left})`}`
  if (record.via === 'shared') {
    const age = Math.max(0, Math.round((now.getTime() - Date.parse(record.boardAt)) / 1000))
    return `board copy shared with the other teams (read ${age} seconds ago${record.cost === undefined ? '' : `, ${record.cost.cost} points then, ${left}`})`
  }
  return record.cost === undefined ? '' : `board read: ${record.cost.cost} GraphQL points (${left})`
}

/** Below this fraction of the hour's points left, the board is read less often; below the next, not at all until the points reset. */
export const SLOW_FRACTION = 0.2
export const STOP_FRACTION = 0.05

/** How much longer than `refreshSeconds` the board waits between reads while the points are running low, and the shortest wait then. */
const SLOW_FACTOR = 4
const SLOW_LEAST_SECONDS = 10 * 60

/**
 * Whether a read of the board that would be made is held back, so that people and agents keep a part of the hour's points: with a fifth left the board is
 * read at a quarter of the usual pace (and not more often than every ten minutes), with a twentieth left not until the points reset. `copyAt` is when
 * the board copy there is was read (null when there is none, which a stretched wait cannot be measured against, so it is read).
 */
export function isReadHeld(allowance: GraphqlAllowance | null, copyAt: string | null, refreshSeconds: number, now: Date): boolean {
  if (allowance === null || allowance.limit <= 0 || now.getTime() >= Date.parse(allowance.resetAt)) return false
  const share = allowance.remaining / allowance.limit
  if (share < STOP_FRACTION) return true
  if (share >= SLOW_FRACTION || copyAt === null) return false
  return now.getTime() - Date.parse(copyAt) < Math.max(refreshSeconds * SLOW_FACTOR, SLOW_LEAST_SECONDS) * 1000
}

/** The harness's own use of the hour's points is at least this fraction of the limit: medium; at the second, high. */
export const USE_NOTICE_FRACTION = 0.25
export const USE_HIGH_FRACTION = 0.5

const TOP_KINDS = 3

/**
 * B-GRAPHQL-USE: what the harness itself spent of the hour's GraphQL points, counted from its own calls (a call that does not say its cost is counted as a
 * quarter of a point, see SMALL_QUERY_POINTS, so the sum is an estimate), once it is a quarter of the limit; half of it is high. The wait for the limit to lift is the other half of the answer, so the
 * finding says which calls cost the most.
 */
export function lintGraphqlUse(summary: UseSummary, limit: number | null): readonly Finding[] {
  if (limit === null || limit <= 0 || Math.round(summary.points) < limit * USE_NOTICE_FRACTION) return []
  const top = summary.byWhat.slice(0, TOP_KINDS).map((one) => `${one.what} ${Math.round(one.points)} (${one.calls} calls)`).join(', ')
  return [
    makeFinding({
      rule: 'B-GRAPHQL-USE',
      subject: 'github',
      severity: summary.points >= limit * USE_HIGH_FRACTION ? 'high' : 'medium',
      message: `The harness spent about ${Math.round(summary.points)} of ${limit} GraphQL points in the last hour (${summary.calls} calls; most on ${top})`,
      fix: 'Teams on one machine share one board read (SCRUM_SHARED_DIR); raise refreshSeconds, or find what calls so often',
      keySuffix: summary.points >= limit * USE_HIGH_FRACTION ? 'high' : 'medium',
    }),
  ]
}

/** The words `scrum refresh` adds about the harness's own use in the last hour. Empty when it used none. */
export function describeUse(summary: UseSummary): string {
  return summary.calls === 0 ? '' : `the harness used about ${Math.round(summary.points)} GraphQL points in the last hour (${summary.calls} calls)`
}
