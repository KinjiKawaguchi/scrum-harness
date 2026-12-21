import { minutesSince, ownerNotice, spanText } from '../alerts/text.ts'
import type { AlertEvaluation } from '../alerts/types.ts'
import type { Config } from '../config.ts'
import { makeFinding } from '../findings/types.ts'
import { readJson, writeJson } from '../store.ts'

/**
 * What the last refresh of a machine that dispatches tickets found: how many tickets could be started, how many sessions work against how many may, and since
 * when no session has started although one could. The refresh of the machine writes it; the alert step reads it.
 */
export type Capacity = {
  readonly at: string
  readonly machine: string
  /** When the machine began to have ready tickets and room for sessions with no session starting; null while it does not (or while sessions start) */
  readonly since: string | null
  readonly startable: number
  readonly working: number
  readonly capacity: number
  /** What held a start back at the last look: a limit of the machine, or the refusals of the tickets tried; null when nothing was tried and nothing held it back */
  readonly why: string | null
}

export const readCapacity = (path: string): Capacity | null => {
  const one = readJson<Partial<Capacity> | null>(path, null)
  const isOk = one !== null && typeof one === 'object' && typeof one.at === 'string' && typeof one.machine === 'string' && (one.since === null || typeof one.since === 'string') &&
    typeof one.startable === 'number' && typeof one.working === 'number' && typeof one.capacity === 'number' && (one.why === null || typeof one.why === 'string')
  return isOk ? (one as Capacity) : null
}

export type Observation = {
  readonly machine: string
  readonly startable: number
  readonly working: number
  readonly capacity: number
  readonly why: string | null
  readonly hasStarted: boolean
  /** A rule of the team held the starts back (its In Progress limit): the work waits by the team's own choice, which is not a stall */
  readonly isHeld?: boolean
}

/** The record after a look: stalled while a ticket could start, there is room, and no rule of the team holds it back; since the later of the first such look and the last start. */
export function nextCapacity(previous: Capacity | null, seen: Observation, now: Date): Capacity {
  const isStalled = seen.startable > 0 && seen.working < seen.capacity && seen.isHeld !== true
  const since = !isStalled ? null : seen.hasStarted ? now.toISOString() : (previous?.since ?? now.toISOString())
  return { at: now.toISOString(), machine: seen.machine, since, startable: seen.startable, working: seen.working, capacity: seen.capacity, why: seen.why }
}

export const saveCapacity = (path: string, record: Capacity): void => writeJson(path, record)

/** A record older than this is not taken as what the machine does now: the refresh that wrote it may have stopped (the stale board copy is raised by its own rule). */
const FRESH_MINUTES = 20
const NOTHING: AlertEvaluation = { findings: [], owner: [] }

/**
 * M-TICKET-STALLED: tickets are ready and the machine has room for more sessions, and no session has started for `stallLeadMinutes` (30). High: ready work waits
 * while capacity stands unused. After `stallOwnerMinutes` (60) the owner is told too, once a day for the machine. Both end when a session starts or nothing is ready.
 */
export function evaluateCapacity(record: Capacity | null, config: Config, now: Date): AlertEvaluation {
  const dispatch = config.launch?.ticket?.dispatch
  if (record === null || dispatch === undefined || record.since === null || minutesSince(record.at, now) > FRESH_MINUTES) return NOTHING
  const minutes = minutesSince(record.since, now)
  if (minutes < dispatch.stallLeadMinutes) return NOTHING
  const facts = `${record.startable} ticket${record.startable === 1 ? '' : 's'} ready and ${record.working} of ${record.capacity} sessions working on ${record.machine}, with no session started for ${spanText(minutes)}`
  const why = record.why === null ? 'nothing held a start back at the last look, so the dispatch may not be running' : record.why
  return {
    findings: [
      makeFinding({
        rule: 'M-TICKET-STALLED',
        subject: record.machine,
        keySuffix: record.since,
        severity: 'high',
        minutes,
        message: `${facts}: ${why}`,
        fix: `Read the reason above. A limit of the machine (memory, disk, load): free it or change launch.ticket.dispatch. Refused tickets: see the lines of the refresh. Nothing held back: check that the refresh timer of the team runs on ${record.machine}`,
      }),
    ],
    owner:
      minutes < dispatch.stallOwnerMinutes
        ? []
        : [
            ownerNotice({
              key: `M-TICKET-STALLED:${record.machine}:${record.since}`,
              head: `M-TICKET-STALLED ${record.machine}`,
              push: `Ready work waits on ${record.machine}: ${facts}. ${why}.`,
              waitingLabels: [],
              line: `${record.startable} ready ticket${record.startable === 1 ? '' : 's'} wait on ${record.machine} for ${spanText(minutes)} (${why})`,
              throttle: { key: `ticket-stalled:${record.machine}`, minutes: 24 * 60 },
              config,
            }),
          ],
  }
}
