import { parseMachines, type Machines } from '../tickets/machines.ts'

/**
 * The team's lead reads the findings of the other teams on this machine (the folders next to the team's state directory), and of the teams on the other machines named in
 * `machines` (asked over ssh: `ssh` and `command` of each, as `launch.ticket.machines` has them). Off unless `enabled` is true: a team that leads no other team has nothing to read there.
 */
export type OtherTeamsConfig = { readonly enabled: boolean; readonly machines?: Machines }

/** The section as a value of its own type, or undefined (the feature is off) when its shape is not the one it takes. */
export function parseOtherTeams(raw: unknown): OtherTeamsConfig | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const { enabled, machines } = raw as Record<string, unknown>
  if (typeof enabled !== 'boolean' || Object.keys(raw).some((key) => key !== 'enabled' && key !== 'machines')) return undefined
  if (machines === undefined) return { enabled }
  const parsed = parseMachines(machines)
  return parsed === null ? undefined : { enabled, machines: parsed }
}
