import { aggregateMembers } from '../team/state.ts'
import type { SessionSignal } from '../team/types.ts'
import type { TicketSession } from '../tickets/sessions.ts'
import { OWNER_ID } from './people.ts'
import type { PersonStatus } from './types.ts'

/** The ticket as the board names it: the repository and the number, without the owner (`app#42`). */
const refOf = (session: TicketSession): string => `${session.ticket.repo}#${session.ticket.number}`

/**
 * The team's worker agent (`launch.ticket.agent`) as one person. Every ticket session runs as it, so it works when any of them works, and what it
 * holds is the tickets of the sessions that are live: several sessions are several items. Without a live session it is away.
 */
export function ticketWorkerOf(agent: string, sessions: readonly TicketSession[], signals: readonly SessionSignal[]): PersonStatus {
  const states = aggregateMembers(signals, sessions.map((one) => one.name))
  const live = sessions.flatMap((session) => {
    const state = states.find((one) => one.name === session.name)
    return state === undefined || state.state === 'unknown' ? [] : [{ session, state }]
  })
  const base = { id: agent, label: agent, kind: 'agent', role: 'member', holding: live.map(({ session }) => refOf(session)) } as const
  if (live.length === 0) return { ...base, state: 'away', status: 'No live session' }
  const since = live.flatMap(({ state }) => (state.since === null ? [] : [state.since])).sort()[0]
  const when = since === undefined ? {} : { since: new Date(since).toISOString() }
  if (live.some(({ state }) => state.state === 'waiting')) {
    return { ...base, ...when, state: 'working', waitingOn: { kind: 'person', person: OWNER_ID }, status: 'Permission prompt: waiting for approval' }
  }
  const tickets = base.holding.join(', ')
  if (live.some(({ state }) => state.state === 'busy')) return { ...base, ...when, state: 'working', status: `Working on ${tickets}` }
  return { ...base, ...when, state: 'idle', status: `Idle; ${tickets}` }
}
