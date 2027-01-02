import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import type { AuthRefusal } from '../team/auth-refusal.ts'
import { isSoundRefusalNote, isSoundShellNote, latestPerName, userSessionsOf } from '../team/drop-notes.ts'
import type { ShellRunFile } from '../team/shell-wait.ts'
import { aggregateMembers } from '../team/state.ts'
import type { SessionSignal } from '../team/types.ts'
import { isHere, placementOf } from './machines.ts'
import type { RemoteUsage } from './remote-usage.ts'
import { MOST_NOTES, MOST_SESSIONS, type RemoteReport, type RemoteSession } from './remote-report.ts'
import { logError, readTeamUid, type Paths } from '../store.ts'
import { readAuthRefusals } from '../team/auth-refusal.ts'
import { readShellRuns } from '../team/shell-wait.ts'
import { readTicketSessions, type TicketSession } from './sessions.ts'

/** What sending the report takes: this machine (the first label of its hostname), the clock, the sessions' activity, and the record of the sessions. */
export type ReportDeps = {
  readonly machine: string
  readonly now: () => Date
  readonly signals: () => readonly SessionSignal[]
  readonly ticketSessionsPath: string
  /** What the hooks of this machine's sessions noted and that are still there (the shell calls waited on, the refused logins); none when not given */
  readonly noted?: () => { readonly shellRuns: readonly ShellRunFile[]; readonly authRefusals: readonly AuthRefusal[] }
  /** What this machine's ticket sessions spent, as far as its transcripts were read; none when they have not been read yet (the node then counts the team's usage as not known whole) */
  readonly usage?: () => RemoteUsage | undefined
}

export type Noted = NonNullable<ReportDeps['noted']> extends () => infer T ? T : never

/** What the hooks of this machine's ticket sessions noted and that still stands: the harness's own notes, and the team's user's, which count for the ticket sessions only. */
export function noteOfThisMachine(p: Paths, now: Date = new Date(), ownUid: number | undefined = process.getuid?.()): Noted {
  const users = userSessionsOf(readTicketSessions(p.ticketSessions))
  const names = new Set(users.keys())
  const teamUid = readTeamUid(p.dropTeamUid)
  // The team's user reads these folders and clears nothing out of them.
  const report = p.isDropUser ? undefined : (text: string) => logError(p, 'drop', text)
  // The user's notes are of the sessions that run as it, and the harness's own of the others, so the one never stands in for the other.
  return {
    shellRuns: [...readShellRuns(p.shellRuns, now), ...readShellRuns(p.dropShellRuns, now, true, names, ownUid, teamUid, report)],
    authRefusals: [...readAuthRefusals(p.authRefusals, now), ...readAuthRefusals(p.dropAuthRefusals, now, true, names, undefined, ownUid, teamUid, report)],
  }
}

const message = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 200)

/**
 * What this machine says of its ticket sessions: for each live one its name, its ticket and its state, as the team view of this machine would count it. A session whose
 * state is unknown is left out, as the view leaves it out; the report is sent even with none, so that the node learns the sessions it was told of have ended.
 */
export function reportOf(machine: string, sessions: readonly TicketSession[], signals: readonly SessionSignal[], now: Date, noted?: Noted, usage?: RemoteUsage): RemoteReport {
  const states = aggregateMembers(signals, sessions.map((one) => one.name))
  const live = sessions.flatMap((session): readonly RemoteSession[] => {
    const state = states.find((one) => one.name === session.name)
    return state === undefined || state.state === 'unknown' ? [] : [{ name: session.name, ticket: `${session.ticket.repo}#${session.ticket.number}`, state: state.state, since: state.since }]
  })
  // The notes were written by a user that may write anything: only the sound ones of a session this report names stay, one for each session, before any limit cuts them.
  const names = new Set(live.map((one) => one.name))
  const shellWaits = latestPerName((noted?.shellRuns ?? []).filter((one) => isSoundShellNote(one, names)), (one) => one.run.since).slice(0, MOST_NOTES).map((one) => ({ name: one.name, since: one.run.since, command: one.run.command }))
  const authRefusals = latestPerName((noted?.authRefusals ?? []).filter((one) => isSoundRefusalNote(one, names)), (one) => one.at).slice(0, MOST_NOTES).map((one) => ({ name: one.name, at: one.at, login: one.login }))
  return { machine, sentAt: now.toISOString(), sessions: live.slice(0, MOST_SESSIONS), ...(shellWaits.length === 0 ? {} : { shellWaits }), ...(authRefusals.length === 0 ? {} : { authRefusals }), ...(usage === undefined ? {} : { usage }) }
}

/**
 * Tells the machine of the team's node (`launch.ticket.nodeMachine`) what this machine's ticket sessions do, by running `scrum ticket report` there over ssh, once at
 * each refresh. Nothing is sent when the team names no such machine or this is that machine (the node reads the sessions here itself). The line to tell when it could
 * not be sent, else null: the node shows the sessions as unknown once the last report is too old, never as stopped.
 */
export function sendRemoteReport(config: Config, ports: Ports, deps: ReportDeps): string | null {
  const ticket = config.launch?.ticket
  const nodeName = ticket?.nodeMachine
  if (ticket === undefined || nodeName === undefined) return null
  const machines = ticket.machines ?? {}
  const node = placementOf(nodeName, machines)
  const ssh = node.machine?.ssh
  if (isHere(node, deps.machine) || ssh === undefined) return null
  const name = placementOf(deps.machine, machines).name
  const report = reportOf(name, readTicketSessions(deps.ticketSessionsPath), deps.signals(), deps.now(), deps.noted?.(), deps.usage?.())
  const result = ports.remote.run(ssh, [...(node.machine?.command ?? ['scrum']), 'ticket', 'report'], JSON.stringify(report))
  return result.isOk ? null : `the ticket sessions of this machine could not be reported to ${node.name}, the machine of the team's node: ${message(result.output)}`
}
