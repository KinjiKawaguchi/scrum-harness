import { usageOffsetMinutes } from '../agency-runtime/config.ts'
import type { Config } from '../config.ts'
import type { TranscriptSource } from '../ports/index.ts'
import type { Paths } from '../store.ts'
import { DEFAULT_REMOTE_REPORT_MINUTES } from '../tickets/config.ts'
import { isHere, placementOf } from '../tickets/machines.ts'
import type { RemoteReport } from '../tickets/remote-report.ts'
import { REMOTE_USAGE_DAYS, type RemoteUsage, type RemoteUsageDay } from '../tickets/remote-usage.ts'
import { membersBySession, sessionNames } from './attribution.ts'
import { dailyUsage } from './daily.ts'
import { readIndex } from './index-store.ts'
import { isIndexStale } from './run.ts'
import type { UsageSummary } from './summary.ts'
import { ticketNamesOf, ticketsPerson } from './team-sessions.ts'
import { roundToCents } from './pricing.ts'

/**
 * What the ticket sessions of this machine spent over the last `REMOTE_USAGE_DAYS` days, by day, for the report to the node's machine. The transcripts are read
 * again in the background when the index is stale, as for every other read of the usage; none when they have never been read, so that the node never takes a
 * machine whose transcripts were not read for one that spent nothing.
 */
export function ticketUsageOfThisMachine(p: Paths, config: Config, transcripts: TranscriptSource, now: Date, spawnUsageIndex: () => void): RemoteUsage | undefined {
  const index = readIndex(p.usageIndex)
  if (index === null || isIndexStale(p, now)) spawnUsageIndex()
  if (index === null) return undefined
  const offsetMinutes = usageOffsetMinutes(config)
  const memberOf = new Map([...membersBySession(index, sessionNames(p, transcripts), ticketNamesOf(config))].map(([sessionId]) => [sessionId, 'tickets'] as const))
  const days = dailyUsage({ index, memberOf, days: REMOTE_USAGE_DAYS, now, offsetMinutes }).get('tickets') ?? []
  return { offsetMinutes, days }
}

/** What the ticket sessions of each other machine spent, by the person they are counted under. */
export type RemoteTicketUsage = readonly { readonly person: string; readonly days: readonly RemoteUsageDay[] }[]

/**
 * The usage of the ticket sessions of every machine of the team's `machines` that is not this one (`local`) and has reported, from its last report; or why the
 * team's usage cannot be told whole: a report too old to count (`remoteReportMinutes`), one with no usage, or one whose days are cut in another time zone. A
 * machine that has never reported runs no ticket session of the team; one that is no longer listed is not counted.
 */
export function remoteTicketUsage(config: Config, reports: readonly RemoteReport[], now: Date, local: string): RemoteTicketUsage | { readonly problem: string } {
  const ticket = config.launch?.ticket
  const machines = ticket?.machines ?? {}
  const staleMs = (ticket?.remoteReportMinutes ?? DEFAULT_REMOTE_REPORT_MINUTES) * 60_000
  const counted = reports.filter((report) => Object.hasOwn(machines, report.machine) && !isHere(placementOf(report.machine, machines), local))
  const problems = counted.flatMap((report) => {
    if (now.getTime() - Date.parse(report.sentAt) > staleMs) return [`${report.machine} has not reported its ticket sessions since ${report.sentAt}`]
    if (report.usage === undefined) return [`${report.machine} did not report what its ticket sessions spent`]
    return report.usage.offsetMinutes === usageOffsetMinutes(config) ? [] : [`${report.machine} cuts the days of its usage in another time zone`]
  })
  if (problems.length > 0) return { problem: `the usage of the ticket sessions of another machine is not known: ${problems.join('; ')}` }
  return counted.map((report) => ({ person: ticketsPerson(report.machine), days: report.usage?.days ?? [] }))
}

type Person = UsageSummary['byPerson'][number]

const tokensOf = (days: readonly RemoteUsageDay[]): Person['tokens'] =>
  days.reduce((sum, day) => ({ input: sum.input + day.tokens.input, output: sum.output + day.tokens.output, cacheRead: sum.cacheRead + day.tokens.cacheRead, cacheWrite: sum.cacheWrite + day.tokens.cacheWrite }), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })

/** The summary with the other machines' ticket sessions added on the days it has, each under its own person, most expensive first as `summarize` orders them. */
export function withRemoteUsage(summary: UsageSummary, remote: RemoteTicketUsage): UsageSummary {
  const dates = new Set(summary.byDay.map((day) => day.date))
  const shown = remote.map((one) => ({ person: one.person, days: one.days.filter((day) => dates.has(day.date)) })).filter((one) => one.days.length > 0)
  const byDay = summary.byDay.map((day) => {
    const added = shown.flatMap((one) => one.days.filter((own) => own.date === day.date).map((own) => [one.person, own.costUsd] as const))
    return added.length === 0 ? day : { date: day.date, costUsd: { ...day.costUsd, ...Object.fromEntries(added) } }
  })
  const persons = shown.map((one): Person => ({ person: one.person, costUsd: roundToCents(one.days.reduce((sum, day) => sum + day.costUsd, 0)), tokens: tokensOf(one.days) }))
  const byPerson = [...summary.byPerson, ...persons].toSorted((a, b) => b.costUsd - a.costUsd || a.person.localeCompare(b.person))
  return { byDay, byPerson }
}
