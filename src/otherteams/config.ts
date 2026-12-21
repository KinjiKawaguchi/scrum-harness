import type { TeamContext } from '../config-operations.ts'
import { isPromptLead, type PromptLead } from '../tickets/liveness-config.ts'

/**
 * Teams that read, and teams that tell, the findings of the other teams.
 * - `enabled`: the team's lead reads the findings of the other teams on this machine (the folders next to the team's state directory) as its own.
 * - `tell`: at each refresh the team tells the lead above it (`upperLead`) of its own new high and medium findings, once for each, by agent message, and says so in its own lint when it cannot.
 */
export type OtherTeamsConfig = { readonly enabled: boolean; readonly tell: boolean }

/** The section as a value of its own type, or undefined (both are off) when its shape is not the one it takes. */
export function parseOtherTeams(raw: unknown): OtherTeamsConfig | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const { enabled, tell } = raw as Record<string, unknown>
  const isFlag = (value: unknown): boolean => value === undefined || typeof value === 'boolean'
  if (Object.keys(raw).some((key) => key !== 'enabled' && key !== 'tell') || !isFlag(enabled) || !isFlag(tell)) return undefined
  return { enabled: enabled === true, tell: tell === true }
}

/**
 * The section as the org's definition gives it, or undefined for a shape it does not have. `enabled` is a setting of the machine (which teams live on it: the folders next to
 * the team's state directory), so the definition does not give it: a section that holds it is refused, and the value in use is the configuration file's (`own`), or off.
 */
export function parseOtherTeamsFromDefinition(raw: unknown, own: unknown): OtherTeamsConfig | undefined {
  if (typeof raw !== 'object' || raw === null || 'enabled' in raw) return undefined
  const parsed = parseOtherTeams(raw)
  if (parsed === undefined) return undefined
  const ownEnabled = typeof own === 'object' && own !== null ? (own as Partial<OtherTeamsConfig>).enabled : undefined
  return { ...parsed, enabled: ownEnabled === true }
}

/**
 * `upperLead` as the org's definition gives it, or undefined (the file's stays) when it is not `{ team, name }` or does not name an agent of the unit above the team's: `team`
 * is that unit, and `name` an agent of it (by its label or its id in the org). A team whose unit is at the top has no unit above it, so the definition gives it none.
 */
export function parseUpperLeadFromDefinition(raw: unknown, _own: unknown, team: TeamContext): PromptLead | undefined {
  if (!isPromptLead(raw) || team.upper === null || raw.team !== team.upper.unit) return undefined
  return team.upper.agents.some((agent) => agent.id === raw.name || agent.label === raw.name) ? raw : undefined
}
