import { label } from '../board/rules.ts'
import type { BoardItem } from '../board/types.ts'
import { shortRepo } from '../config.ts'
import type { StateMark } from '../team/state-log.ts'
import { stateSecondsByMember, type SessionLife } from '../team/state-time.ts'
import type { SessionSignal } from '../team/types.ts'
import { sessionNameOf } from '../tickets/ref.ts'

/** How far back the busy time of a ticket's session is counted: more than the state log keeps (`STATE_LOG_DAYS`). */
const DAYS = 120

/** The name the session made for an item's ticket has, by the item's label; none for an item that is not an issue. */
function sessionNamesOf(items: readonly BoardItem[]): ReadonlyMap<string, string> {
  return new Map(items.flatMap((item): readonly (readonly [string, string])[] => (item.kind === 'issue' && item.number !== null ? [[label(item), sessionNameOf({ repo: shortRepo(item.repo), number: item.number })]] : [])))
}

const lifeOf = (signal: SessionSignal): SessionLife => ({ isAlive: signal.isAlive, updatedAt: signal.updatedAt, name: signal.name, state: signal.state === 'ended' ? undefined : signal.state, since: signal.since })

/**
 * The minutes each item's ticket session was busy, by the item's label: what the hooks' state marks say of the session that carries the ticket's name (`app-42`), summed
 * over its life, with a stretch that is still going counted up to now. Only an item that has such a session in the marks is in the answer. Work that a resident member
 * does on several items at once is not told apart by item, so it is not here.
 */
export function busyMinutesByLabel(marks: readonly StateMark[], signals: readonly SessionSignal[], items: readonly BoardItem[], now: Date): ReadonlyMap<string, number> {
  const names = sessionNamesOf(items)
  const wanted = new Set(names.values())
  const own = marks.filter((mark) => wanted.has(mark.name))
  if (own.length === 0) return new Map()
  const lives = new Map(signals.filter((signal) => wanted.has(signal.name)).map((signal) => [signal.sessionId, lifeOf(signal)] as const))
  const seconds = new Map(stateSecondsByMember({ marks: own, sessions: lives, days: DAYS, now, offsetMinutes: 0 }).map((member) => [member.name, member.byDay.reduce((sum, day) => sum + day.busySeconds, 0)] as const))
  return new Map([...names].flatMap(([itemLabel, name]): readonly (readonly [string, number])[] => (seconds.has(name) ? [[itemLabel, Math.round((seconds.get(name) ?? 0) / 60)]] : [])))
}

/** `45 min`, or `3 h 30 min`: the minutes a person reads. */
export function minutesText(minutes: number): string {
  if (minutes < 60) return `${minutes} min`
  const rest = minutes % 60
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`
}
