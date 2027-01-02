import { alertsOf } from '../alerts/config.ts'
import type { Config } from '../config.ts'
import type { SessionDirectory } from '../ports/index.ts'
import type { SessionSignal } from '../team/types.ts'
import { baseName } from '../usage/attribution.ts'
import { aggregateMembers } from '../team/state.ts'
import type { MemberSource } from './funding.ts'
import type { LaunchProblem } from './config.ts'
import { problemLines } from './launch-check.ts'
import { homeNote } from './other-teams.ts'
import { standbyNote, type Standby } from './standby.ts'
import { questionOf } from './trust.ts'

export type MemberRow = {
  readonly name: string
  readonly role: 'lead' | 'member' | 'liaison'
  /** Whether the host has a window of that name */
  readonly hasWindow: boolean
  /** Whether the host has a window of that name that holds no session the harness started for the member (all that is left in it is a sidebar or a shell) */
  readonly isWindowEmpty: boolean
  /** The activity of the live session of that name; `unknown` when there is none */
  readonly state: 'busy' | 'idle' | 'waiting' | 'unknown'
  readonly isRunning: boolean
}

export type MemberReport = {
  readonly rows: readonly MemberRow[]
  /** Windows of the session that are not in the configuration (and not on the ignore list) */
  readonly unlisted: readonly string[]
  /** Whether the host's windows could be read; false when there is no launch section, or the session or the host is missing */
  readonly isHostKnown: boolean
}

/** The lead, the members, and the liaison that the configuration names, each once. */
export function namedMembers(config: Config): readonly { readonly name: string; readonly role: MemberRow['role'] }[] {
  const liaison = alertsOf(config).liaison
  const named = [{ name: config.techlead, role: 'lead' as const }, ...config.members.map((name) => ({ name, role: 'member' as const })), ...(liaison === undefined ? [] : [{ name: liaison, role: 'liaison' as const }])]
  return named.filter((one, index) => named.findIndex((other) => other.name === one.name) === index)
}

/** What is configured against what runs: the host's windows and the live sessions. Pure. */
export function memberReport(config: Config, windows: readonly string[] | null, signals: readonly SessionSignal[], holdsMember: (name: string) => boolean | null = () => true, ticketWindows: readonly string[] = []): MemberReport {
  const named = namedMembers(config)
  const states = new Map(aggregateMembers(signals, named.map((one) => one.name)).map((one) => [one.name, one.state]))
  const rows = named.map(({ name, role }): MemberRow => {
    const hasWindow = windows?.includes(name) ?? false
    const isWindowEmpty = hasWindow && holdsMember(name) === false
    const state = states.get(name) ?? 'unknown'
    return { name, role, hasWindow, isWindowEmpty, state, isRunning: (hasWindow && !isWindowEmpty) || state !== 'unknown' }
  })
  // A window of a session made for a ticket is not a member's, and not unexpected either.
  const ignored = new Set([...(config.launch?.ignoreWindows ?? []), ...ticketWindows])
  const unlisted = (windows ?? []).filter((window) => !named.some((one) => one.name === window) && !ignored.has(window))
  return { rows, unlisted, isHostKnown: windows !== null }
}

/** The account a member started on, or why it was refused: only for a member that runs, or whose last start was refused. */
function sourceNote(row: MemberRow, sources: readonly MemberSource[]): string {
  const source = sources.find((one) => one.name === row.name)
  if (source === undefined) return ''
  if (source.state === 'refused') return row.isRunning ? '' : ` [start refused: ${source.reason ?? 'no reason given'}]`
  return row.isRunning && source.source !== '' ? ` [source ${source.source}]` : ''
}

/** The Claude Code version each running member's session runs (`name` to version), where the session's record says. */
export function runningVersions(report: MemberReport, signals: readonly SessionSignal[], sessions: SessionDirectory): ReadonlyMap<string, string> {
  const read = sessions.version
  if (read === undefined) return new Map()
  const versions = report.rows.flatMap((row): readonly (readonly [string, string])[] => {
    const live = signals.filter((signal) => signal.isAlive && signal.state !== 'ended' && baseName(signal.name) === row.name).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
    const version = row.isRunning && live !== undefined ? read(live.sessionId) : null
    return version === null ? [] : [[row.name, version]]
  })
  return new Map(versions)
}

/**
 * Whether each running member's session was started with the node's MCP entry (`name` to true or false), where its command line can be read. Only a team that
 * has `launch.mcp` is asked: for the others the entry is not expected. The lead, which a person may have started by hand, is the one it is for.
 */
export function runningMcp(report: MemberReport, signals: readonly SessionSignal[], sessions: SessionDirectory, isExpected: boolean): ReadonlyMap<string, boolean> {
  const read = sessions.hasMcpEntry
  if (read === undefined || !isExpected) return new Map()
  const entries = report.rows.flatMap((row): readonly (readonly [string, boolean])[] => {
    const live = signals.filter((signal) => signal.isAlive && signal.state !== 'ended' && baseName(signal.name) === row.name).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
    const has = live === undefined ? null : read(live.sessionId)
    return has === null ? [] : [[row.name, has]]
  })
  return new Map(entries)
}

/**
 * What each running member whose state is unknown waits at, for the ones whose window shows a question the harness knows (`name` to the question). A member that
 * runs but has not been heard from shows as `running (unknown)`; this says that it is waiting for an answer, which is why. Reads only the windows of those members.
 */
export function waitingQuestions(report: MemberReport, screenOf: (name: string) => string | null): ReadonlyMap<string, string> {
  const asked = report.rows.flatMap((row): readonly (readonly [string, string])[] => {
    const question = row.isRunning && row.hasWindow && row.state === 'unknown' ? questionOf(screenOf(row.name)) : null
    return question === null ? [] : [[row.name, question.name]]
  })
  return new Map(asked)
}

/** What `scrum member list` says of the node's MCP entry: nothing when it cannot be told. */
const mcpNote = (has: boolean | undefined): string => (has === undefined ? '' : has ? ' [agency mcp]' : ' [no agency mcp]')

export function formatReport(report: MemberReport, sources: readonly MemberSource[] = [], versions: ReadonlyMap<string, string> = new Map(), waiting: ReadonlyMap<string, string> = new Map(), standby: readonly Standby[] = [], mcp: ReadonlyMap<string, boolean> = new Map(), problems: readonly LaunchProblem[] = [], hasLaunch = true, answered: ReadonlyMap<string, string> = new Map(), homes: ReadonlyMap<string, string> = new Map()): string {
  const lines = report.rows.map((row) => `${row.name.padEnd(20)} ${row.role.padEnd(8)} ${row.isRunning ? `running (${row.state}${waiting.has(row.name) ? `, waiting at ${waiting.get(row.name)}` : ''})` : 'not running'}${row.hasWindow ? '' : report.isHostKnown ? ' [no window]' : ''}${sourceNote(row, sources)}${versions.has(row.name) ? ` [claude ${versions.get(row.name)}]` : ''}${mcpNote(mcp.get(row.name))}${standbyNote(standby.find((one) => one.name === row.name))}${answered.get(row.name) ?? ''}`)
  const drift = [
    ...report.unlisted.map((window) => `running but not in the configuration: ${window}${homeNote(homes, window)}`),
    ...report.rows.filter((row) => row.isWindowEmpty).map((row) => `a window named ${row.name} holds no session the harness started for it (a sidebar or a shell is all that is left): \`scrum member stop ${row.name}\` closes it`),
    ...report.rows.filter((row) => !row.isRunning).map((row) => `listed but not running: ${row.name}`),
  ]
  const why = problems.length > 0 && !hasLaunch ? 'the launch section of the configuration is not valid and is ignored' : 'no launch section, no such session, or no tmux'
  const note = report.isHostKnown ? [] : [`The host's windows could not be read (${why}), so only the session records are used.`]
  const wrong = problems.length === 0 ? [] : [`The launch section of the configuration has ${problems.length === 1 ? 'a problem' : `${problems.length} problems`}${hasLaunch ? ' (a member whose entry is not valid is left out; the others are read as usual)' : ''}:`, ...problemLines(problems), '']
  return [...wrong, ...lines, ...(drift.length === 0 ? ['no drift'] : ['', ...drift]), ...note].join('\n')
}
