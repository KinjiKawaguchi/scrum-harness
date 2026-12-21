import { parseMachine, type Machine } from '../tickets/machines.ts'

/** Where a machine sends the findings of its teams: the `ssh` (a host of the ssh configuration, or `user@host`) and the `command` that comes before `other-teams report` there, as a machine of `launch.ticket.machines` has them. */
export type ReportTo = { readonly ssh: string; readonly command?: readonly string[] }

/**
 * Teams that read, and teams that send, the findings of the other teams.
 * - `enabled`: the team's lead reads the findings of the other teams on this machine (the folders next to the team's state directory) and of the machines listed in `machines`, which report them to it.
 * - `machines`: the names of the machines that are to report to this team; one that has not, or not lately, is reported as not read.
 * - `reportTo`: this machine's teams send their findings there at each refresh, to the lead's team on the machine of the lead (the `command` names that team's state directory).
 */
export type OtherTeamsConfig = { readonly enabled: boolean; readonly machines?: readonly string[]; readonly reportTo?: ReportTo }

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/

function parseReportTo(raw: unknown): ReportTo | null {
  const machine: Machine | null = typeof raw === 'object' && raw !== null && Object.keys(raw).every((key) => key === 'ssh' || key === 'command') ? parseMachine(raw) : null
  return machine === null || machine.ssh === undefined ? null : { ssh: machine.ssh, ...(machine.command === undefined ? {} : { command: machine.command }) }
}

/** The section as a value of its own type, or undefined (the feature is off) when its shape is not the one it takes. */
export function parseOtherTeams(raw: unknown): OtherTeamsConfig | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const { enabled, machines, reportTo } = raw as Record<string, unknown>
  if (typeof enabled !== 'boolean' || Object.keys(raw).some((key) => !['enabled', 'machines', 'reportTo'].includes(key))) return undefined
  if (machines !== undefined && !(Array.isArray(machines) && machines.every((name) => typeof name === 'string' && NAME.test(name)))) return undefined
  const sendTo = reportTo === undefined ? undefined : parseReportTo(reportTo)
  if (sendTo === null) return undefined
  return { enabled, ...(machines === undefined ? {} : { machines: machines as readonly string[] }), ...(sendTo === undefined ? {} : { reportTo: sendTo }) }
}
