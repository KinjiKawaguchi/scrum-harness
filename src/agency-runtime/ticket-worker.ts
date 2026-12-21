import { aggregateMembers } from '../team/state.ts'
import type { MemberState, SessionSignal } from '../team/types.ts'
import type { RemoteReport } from '../tickets/remote-report.ts'
import type { TicketSession } from '../tickets/sessions.ts'
import { OWNER_ID } from './people.ts'
import type { PersonStatus } from './types.ts'

/** The ticket as the board names it: the repository and the number, without the owner (`app#42`). */
const refOf = (session: TicketSession): string => `${session.ticket.repo}#${session.ticket.number}`

/** A live session of the team, wherever it runs: the ticket it works on and its state. */
type Live = { readonly ticket: string; readonly state: MemberState }

/** What other machines said of their sessions, and how old a report may be before it stops counting. */
export type RemoteSessions = { readonly reports: readonly RemoteReport[]; readonly now: Date; readonly staleMs: number }

const isFresh = (report: RemoteReport, remote: RemoteSessions): boolean => remote.now.getTime() - Date.parse(report.sentAt) <= remote.staleMs

function liveOf(sessions: readonly TicketSession[], signals: readonly SessionSignal[], remote: RemoteSessions | undefined): { live: readonly Live[]; silent: readonly string[] } {
  const states = aggregateMembers(signals, sessions.map((one) => one.name))
  const here = sessions.flatMap((session) => {
    const state = states.find((one) => one.name === session.name)
    return state === undefined || state.state === 'unknown' ? [] : [{ ticket: refOf(session), state }]
  })
  const reports = remote?.reports ?? []
  const there = reports.filter((report) => remote !== undefined && isFresh(report, remote)).flatMap((report) => report.sessions.filter((one) => one.state !== 'unknown').map((one) => ({ ticket: one.ticket, state: { name: one.name, state: one.state, since: one.since } })))
  const silent = reports.filter((report) => report.sessions.length > 0 && remote !== undefined && !isFresh(report, remote)).map((report) => report.machine)
  return { live: [...here, ...there], silent }
}

/**
 * The team's worker agent (`launch.ticket.agent`) as one person. Every ticket session runs as it, so it works when any of them works, and what it
 * holds is the tickets of the sessions that are live: several sessions are several items. Sessions on other machines count by what those machines last
 * reported; a machine that has not reported in time is not taken as stopped, and a worker with nothing live but such a machine is unknown. Without a live session it is away ("No ticket session running").
 */
export function ticketWorkerOf(agent: string, sessions: readonly TicketSession[], signals: readonly SessionSignal[], remote?: RemoteSessions): PersonStatus {
  const { live, silent } = liveOf(sessions, signals, remote)
  const base = { id: agent, label: agent, kind: 'agent', role: 'member', holding: live.map(({ ticket }) => ticket) } as const
  if (live.length === 0) return silent.length === 0 ? { ...base, state: 'away', status: 'No ticket session running' } : { ...base, state: 'unknown', status: `No recent report from ${silent.join(', ')}` }
  const since = live.flatMap(({ state }) => (state.since === null ? [] : [state.since])).sort()[0]
  const when = since === undefined ? {} : { since: new Date(since).toISOString() }
  if (live.some(({ state }) => state.state === 'waiting')) {
    return { ...base, ...when, state: 'working', waitingOn: { kind: 'person', person: OWNER_ID }, status: 'Permission prompt: waiting for approval' }
  }
  const tickets = base.holding.join(', ')
  if (live.some(({ state }) => state.state === 'busy')) return { ...base, ...when, state: 'working', status: `Working on ${tickets}` }
  return { ...base, ...when, state: 'idle', status: `Idle; ${tickets}` }
}

/**
 * A member that is a ticket Worker (`dispatch.as`, the member of an area) as one person: the sessions started for it (`member` of the record) are what it holds and does.
 * What other machines report does not say whose a session is, so it is not counted for one Worker; when the Worker has no live session here and another machine reports
 * live sessions, it shows that they run, without saying which of them are its own.
 */
export function memberWorkerOf(name: string, sessions: readonly TicketSession[], signals: readonly SessionSignal[], remote?: RemoteSessions): PersonStatus {
  const own = ticketWorkerOf(name, sessions.filter((session) => session.member === name), signals)
  if (own.state !== 'away' || remote === undefined) return own
  const machines = remote.reports.filter((report) => isFresh(report, remote) && report.sessions.some((one) => one.state !== 'unknown')).map((report) => report.machine)
  return machines.length === 0 ? own : { ...own, status: `Ticket sessions run on ${machines.join(', ')}` }
}
