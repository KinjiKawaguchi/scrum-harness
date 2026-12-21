import { label } from '../board/rules.ts'
import type { BoardItem } from '../board/types.ts'
import { shortRepo, type Config } from '../config.ts'
import type { Paths } from '../store.ts'
import { readHeartbeats } from '../team/heartbeat.ts'
import { readStateMarks, type StateMark } from '../team/state-log.ts'
import { stateSecondsByMember, type SessionLife } from '../team/state-time.ts'
import type { SessionSignal } from '../team/types.ts'
import { sessionNameFor } from '../tickets/resolve.ts'
import { readTicketSessions, type TicketSession } from '../tickets/sessions.ts'

/** How far back the busy time of a ticket's session is counted: more than the state log keeps (`STATE_LOG_DAYS`). */
const DAYS = 120

/**
 * The name of the session made for an item's ticket, the way the launcher names it: the name of the session record that is of the item's repository when there is
 * one, else `sessionNameFor` (so two repositories of the team with the same name, of two owners, are two sessions). Null for an item that is not an issue, or whose
 * session name cannot be told.
 */
function sessionNameOfItem(item: BoardItem, repos: readonly string[], sessions: readonly TicketSession[]): string | null {
  if (item.kind !== 'issue' || item.number === null) return null
  const ref = { repo: shortRepo(item.repo), number: item.number }
  const record = sessions.find((one) => one.ticket.number === item.number && (one.repo === undefined ? one.ticket.repo === ref.repo : one.repo === item.repo))
  if (record !== undefined) return record.name
  const name = sessionNameFor(repos, item.repo, ref, sessions)
  return typeof name === 'string' ? name : null
}

/** Session name by item label, for the items that have a name; a label that two items share (two owners' `app#42`) is in no answer, since it cannot say which. */
function sessionNamesOf(items: readonly BoardItem[], repos: readonly string[], sessions: readonly TicketSession[]): ReadonlyMap<string, string> {
  const named = items.flatMap((item): readonly (readonly [string, string])[] => {
    const name = sessionNameOfItem(item, repos, sessions)
    return name === null ? [] : [[label(item), name]]
  })
  const shared = new Set(named.map(([itemLabel]) => itemLabel).filter((itemLabel, index, all) => all.indexOf(itemLabel) !== index))
  return new Map(named.filter(([itemLabel]) => !shared.has(itemLabel)))
}

const lifeOf = (signal: SessionSignal): SessionLife => ({ isAlive: signal.isAlive, updatedAt: signal.updatedAt, name: signal.name, state: signal.state === 'ended' ? undefined : signal.state, since: signal.since })

/** What the busy time of ticket sessions is counted from. */
export type BusyInput = {
  readonly marks: readonly StateMark[]
  readonly signals: readonly SessionSignal[]
  readonly items: readonly BoardItem[]
  /** The team's repositories (`config.repos`) and the session records, which say how a ticket's session is named */
  readonly repos: readonly string[]
  readonly sessions: readonly TicketSession[]
  readonly now: Date
}

/**
 * The minutes each item's ticket session was busy, by the item's label: what the hooks' state marks say of the session that carries the ticket's name (`app-42`), summed
 * over its life, with a stretch that is still going counted up to now. Only an item that has such a session in the marks is in the answer. Work that a resident member
 * does on several items at once is not told apart by item, so it is not here.
 */
export function busyMinutesByLabel({ marks, signals, items, repos, sessions, now }: BusyInput): ReadonlyMap<string, number> {
  const names = sessionNamesOf(items, repos, sessions)
  const wanted = new Set(names.values())
  const own = marks.filter((mark) => wanted.has(mark.name))
  if (own.length === 0) return new Map()
  const lives = new Map(signals.filter((signal) => wanted.has(signal.name)).map((signal) => [signal.sessionId, lifeOf(signal)] as const))
  const seconds = new Map(stateSecondsByMember({ marks: own, sessions: lives, days: DAYS, now, offsetMinutes: 0 }).map((member) => [member.name, member.byDay.reduce((sum, day) => sum + day.busySeconds, 0)] as const))
  return new Map([...names].flatMap(([itemLabel, name]): readonly (readonly [string, number])[] => (seconds.has(name) ? [[itemLabel, Math.round((seconds.get(name) ?? 0) / 60)]] : [])))
}

/** The busy minutes of the items' ticket sessions, from what the state directory holds. */
export const busyMinutesOf = (p: Paths, config: Config, items: readonly BoardItem[], now: Date): ReadonlyMap<string, number> =>
  busyMinutesByLabel({ marks: readStateMarks(p.memberStates), signals: readHeartbeats(p, now), items, repos: config.repos, sessions: readTicketSessions(p.ticketSessions), now })

/** `45 min`, or `3 h 30 min`: the minutes a person reads. */
export function minutesText(minutes: number): string {
  if (minutes < 60) return `${minutes} min`
  const rest = minutes % 60
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`
}
