import { logError, readJson, writeJson, type Paths } from '../store.ts'
import { isFigureTime } from './figures.ts'
import type { FiguresTrust } from './node-proof.ts'

/**
 * The tickets that live agents of the org's other teams hold, as the node's `view` call hands them (`ticketsElsewhere`, when `describe` lists it): for each, the team whose
 * agent holds it, the item as `<repo>#<n>` (the repository by its short name, as the board's items are told), and when the node had the view the entry is read from. It is a
 * claim of that team's runtime, which is trusted for its own reports only: it never clears a finding by itself (see `board/held-elsewhere.ts`).
 */
export type TicketElsewhere = { readonly team: string; readonly ticket: string; readonly asOf: string }

/** The most entries the node hands. A list of this length may have been cut, so it is taken as a part of what is held. */
export const MAX_ELSEWHERE = 500

/** How long a call of the node counts after it came, and how long an entry counts after the time the node says it read the view of the team. */
export const ELSEWHERE_FRESH_MINUTES = 120
export const ELSEWHERE_ENTRY_MINUTES = 60

const TEAM = /^[a-z0-9][a-z0-9-]{0,39}$/
const TICKET = /^[A-Za-z0-9._-]{1,100}#[1-9][0-9]{0,9}$/

/** What was kept of the last `view` call: the harness's time, the entries (none when the call carried none), whether the list may be a part, and whether the node's proof stood for the call. */
export type KeptElsewhere = { readonly receivedAt: string; readonly entries: readonly TicketElsewhere[]; readonly isPartial: boolean; readonly isAuthenticated: boolean }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function entryOf(raw: unknown): TicketElsewhere | null {
  if (!isRecord(raw) || Object.keys(raw).length !== 3) return null
  const { team, ticket, asOf } = raw
  const isShaped = typeof team === 'string' && TEAM.test(team) && typeof ticket === 'string' && TICKET.test(ticket)
  return isShaped && isFigureTime(asOf) ? { team, ticket, asOf } : null
}

/** The entries of a `ticketsElsewhere` list, each team's ticket once; an entry that is not of the shape is left out. Null when it is not a list. */
export function elsewhereOf(raw: unknown): { readonly entries: readonly TicketElsewhere[]; readonly isPartial: boolean } | null {
  if (!Array.isArray(raw)) return null
  const entries = raw.slice(0, MAX_ELSEWHERE).flatMap((one) => entryOf(one) ?? [])
  const unique = entries.filter((entry, index) => entries.findIndex((other) => other.team === entry.team && other.ticket === entry.ticket) === index)
  return { entries: unique, isPartial: raw.length >= MAX_ELSEWHERE }
}

/**
 * After a `view` call: keeps the list it handed, and drops what was kept when it handed none (the node leaves the member out when no live agent of another team holds a
 * ticket, and a session that ended is no longer listed). A call whose proof was asked for and did not stand changes nothing: it is no word of the node's. It never fails
 * the call it rides on.
 */
export function noteTicketsElsewhere(call: object, deps: { readonly p: Paths; readonly now: Date }, trust: FiguresTrust): void {
  if (trust === 'refused') return
  try {
    const handed = (call as { readonly ticketsElsewhere?: unknown }).ticketsElsewhere
    const read = handed === undefined ? { entries: [], isPartial: false } : elsewhereOf(handed)
    if (read === null) return
    writeJson(deps.p.ticketsElsewhere, { receivedAt: deps.now.toISOString(), entries: read.entries, ...(read.isPartial ? { isPartial: true } : {}), ...(trust === 'proven' ? {} : { unauthenticated: true }) })
  } catch (error) {
    logError(deps.p, 'tickets elsewhere', error)
  }
}

/** What was kept, or null when nothing was, the file is not of the shape, or the node handed it longer ago than `ELSEWHERE_FRESH_MINUTES`. */
export function readTicketsElsewhere(p: Paths, now: Date): KeptElsewhere | null {
  const raw = readJson<unknown>(p.ticketsElsewhere, null)
  if (!isRecord(raw) || typeof raw.receivedAt !== 'string') return null
  const read = elsewhereOf(raw.entries)
  const age = now.getTime() - Date.parse(raw.receivedAt)
  if (read === null || !(age <= ELSEWHERE_FRESH_MINUTES * 60_000)) return null
  return { receivedAt: raw.receivedAt, entries: read.entries, isPartial: raw.isPartial === true || read.isPartial, isAuthenticated: raw.unauthenticated !== true }
}
