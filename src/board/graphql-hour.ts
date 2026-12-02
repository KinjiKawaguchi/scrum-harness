import type { GraphqlAllowance } from '../ports/index.ts'
import { summarizeUse, type UseEntry, type UseSummary } from './graphql-use.ts'

const HOUR_MS = 60 * 60_000

/**
 * One hour of GraphQL points: what GitHub says everyone on the login used, and what the harness of this machine counted of it. GitHub does not say who
 * spent the rest, so it is the difference: other machines, members' own `gh` calls, and scripts.
 */
export type HourReport = {
  /** The hour GitHub counts: it ends at the reset. Without an allowance it is the last hour. */
  readonly from: Date
  readonly until: Date
  /** What the account used and has left in that hour; null when `rate_limit` could not be read */
  readonly account: { readonly used: number; readonly remaining: number; readonly limit: number } | null
  readonly counted: UseSummary
  /** What the harness did not count; null when the account's use is not known */
  readonly elsewhere: number | null
}

export function hourOf(entries: readonly UseEntry[], allowance: GraphqlAllowance | null, now: Date): HourReport {
  const reset = allowance === null ? null : Date.parse(allowance.resetAt)
  // An hour that has already ended says nothing about the one that is going now.
  const isCurrent = allowance !== null && reset !== null && reset > now.getTime()
  const from = isCurrent ? new Date(reset - HOUR_MS) : new Date(now.getTime() - HOUR_MS)
  const counted = summarizeUse(entries, now, from)
  const account = isCurrent ? { used: allowance.limit - allowance.remaining, remaining: allowance.remaining, limit: allowance.limit } : null
  return { from, until: isCurrent ? new Date(reset) : now, account, counted, elsewhere: account === null ? null : Math.max(0, account.used - counted.points) }
}

/** A point count for people: a tenth where it is small, whole points otherwise. */
export const pointsText = (points: number): string => String(points >= 10 ? Math.round(points) : Math.round(points * 10) / 10)

const clock = (date: Date): string => date.toISOString().slice(11, 16)

const share = (part: number, whole: number): string => (whole <= 0 ? '' : ` (${Math.round((part / whole) * 100)}%)`)

const NO_TEAM = '(no team set)'

const callsText = (calls: number): string => `${calls} ${calls === 1 ? 'call' : 'calls'}`

/** The words of `scrum graphql`: the account's hour, the harness's share of it, and what the harness's points went on, by team and by kind of call. */
export function formatHour(report: HourReport, now: Date, isCounting: boolean): string {
  const { account, counted } = report
  const head = account === null
    ? `GraphQL points, the last hour (GitHub's own count could not be read, so what others used is not known)`
    : `GraphQL points, the hour ${clock(report.from)}-${clock(report.until)} UTC (it resets in ${Math.max(0, Math.round((report.until.getTime() - now.getTime()) / 60_000))} minutes)`
  const lines = [head]
  if (account !== null) lines.push(`  used by everyone on this login: ${pointsText(account.used)} of ${account.limit} (${account.remaining} left)`)
  if (!isCounting) {
    lines.push('  the harness does not count its own calls (sharing is off: SCRUM_SHARED_DIR=off), so it cannot say how much of this it spent')
    return lines.join('\n')
  }
  lines.push(`  counted by the harness on this machine: ${pointsText(counted.points)} in ${callsText(counted.calls)}${account === null ? '' : share(counted.points, account.used)}`)
  if (report.elsewhere !== null) lines.push(`  not counted here: about ${pointsText(report.elsewhere)}${share(report.elsewhere, account?.used ?? 0)}, spent by other machines, members' own gh calls, and scripts`)
  if (counted.calls === 0) return lines.join('\n')
  const rows = (title: string, list: readonly { readonly name: string; readonly points: number; readonly calls: number }[]): readonly string[] => [
    '',
    title,
    ...list.map((one) => `  ${pointsText(one.points).padStart(6)}  ${callsText(one.calls).padEnd(10)}  ${one.name}`),
  ]
  return [
    ...lines,
    ...rows('By team (the harness on this machine)', counted.byTeam.map((one) => ({ name: one.team === '' ? NO_TEAM : one.team, points: one.points, calls: one.calls }))),
    ...rows('By kind of call', counted.byWhat.map((one) => ({ name: one.what, points: one.points, calls: one.calls }))),
  ].join('\n')
}
