import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MemberState } from '../team/types.ts'

/**
 * What a machine that runs a team's ticket sessions tells the machine of the team's node: for each session its name, its ticket and its state. Nothing of
 * what the session does or where it keeps its files, so a report that is read by someone else shows no more than the org chart draws.
 */
export type RemoteSession = {
  /** `app-42`, as the session's window is named on its own machine */
  readonly name: string
  /** The ticket as the board names it: the repository and the number (`app#42`) */
  readonly ticket: string
  readonly state: MemberState['state']
  /** When it entered that state (ISO 8601), or null when its activity record names none */
  readonly since: string | null
}

export type RemoteReport = {
  /** The machine that sent it: the name the team's `machines` list gives it */
  readonly machine: string
  /** When it was sent (ISO 8601), by the sender's clock */
  readonly sentAt: string
  readonly sessions: readonly RemoteSession[]
}

const MACHINE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/
const TICKET = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}#[1-9][0-9]{0,8}$/
const STATES: readonly string[] = ['busy', 'idle', 'waiting', 'unknown']
/** More than the team's most sessions at once (`launch.ticket.maxSessions` is at most 50) */
export const MOST_SESSIONS = 50
const MOST_BYTES = 64 * 1024

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isTime = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value))

function parseSession(raw: unknown): RemoteSession | null {
  if (!isObject(raw) || Object.keys(raw).sort().join() !== 'name,since,state,ticket') return null
  const { name, ticket, state, since } = raw
  const isSound = typeof name === 'string' && NAME.test(name) && typeof ticket === 'string' && TICKET.test(ticket) && typeof state === 'string' && STATES.includes(state)
  if (!isSound || !(since === null || isTime(since))) return null
  return { name, ticket, state: state as RemoteSession['state'], since }
}

/** The report in `text`, or null when it is not JSON, has a key it does not know, or holds a value of the wrong shape. */
export function parseRemoteReport(text: string): RemoteReport | null {
  if (text.length > MOST_BYTES) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObject(raw) || Object.keys(raw).sort().join() !== 'machine,sentAt,sessions') return null
  const { machine, sentAt, sessions } = raw
  if (typeof machine !== 'string' || !MACHINE.test(machine) || !isTime(sentAt) || !Array.isArray(sessions) || sessions.length > MOST_SESSIONS) return null
  const parsed = sessions.map(parseSession)
  return parsed.some((one) => one === null) ? null : { machine, sentAt, sessions: parsed as readonly RemoteSession[] }
}

/** Keeps the report of its machine (one file for each), replacing the last one whole, so that a reader never sees half of it. */
export function saveRemoteReport(dir: string, report: RemoteReport): void {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${report.machine}.json`)
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(report)}\n`)
  renameSync(temporary, path)
}

/** The reports kept in `dir`; a file that is not a report is passed over. */
export function readRemoteReports(dir: string): readonly RemoteReport[] {
  let names: readonly string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names
    .filter((name) => name.endsWith('.json'))
    .flatMap((name) => {
      try {
        const report = parseRemoteReport(readFileSync(join(dir, name), 'utf8'))
        return report === null || `${report.machine}.json` !== name ? [] : [report]
      } catch {
        return []
      }
    })
}

/** What `scrum ticket report` does with the text it was given: keeps the report it holds, or says why not. */
export function receiveRemoteReport(dir: string, text: string): { readonly isOk: boolean; readonly text: string } {
  const report = parseRemoteReport(text)
  if (report === null) return { isOk: false, text: 'the report is not one: it takes {"machine","sentAt","sessions":[{"name","ticket","state","since"}]} as JSON on standard input' }
  saveRemoteReport(dir, report)
  return { isOk: true, text: `kept the report of ${report.machine} (${report.sessions.length} sessions)` }
}
