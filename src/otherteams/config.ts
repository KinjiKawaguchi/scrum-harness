/**
 * The team's lead reads the findings of the other teams on this machine (the folders next to the team's state directory). Off unless `enabled` is true: a team that
 * leads no other team has nothing to read there.
 */
export type OtherTeamsConfig = { readonly enabled: boolean }

/** The section as a value of its own type, or undefined (the feature is off) when its shape is not the one it takes. */
export function parseOtherTeams(raw: unknown): OtherTeamsConfig | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const keys = Object.keys(raw)
  const { enabled } = raw as Record<string, unknown>
  return keys.length === 1 && typeof enabled === 'boolean' ? { enabled } : undefined
}
