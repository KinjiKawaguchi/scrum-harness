/** The sessions that may freeze this team in addition to its own lead: the org's leads, who run several teams of the machine (`freeze.leads` in the configuration). */
export type FreezeConfig = { readonly leads: readonly string[] }

/**
 * The `freeze` section of the configuration, or undefined when it is absent or is not a list of names. A section that cannot be read widens nothing: the team's own
 * lead alone freezes it, as before. A name is kept as it is written, trimmed, and a blank one is left out, so that an empty entry never admits a session with no name.
 */
export function parseFreeze(raw: unknown): FreezeConfig | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const { leads } = raw as { readonly leads?: unknown }
  if (!Array.isArray(leads)) return undefined
  const names = leads.flatMap((one): string[] => (typeof one === 'string' && one.trim() !== '' ? [one.trim()] : []))
  return { leads: [...new Set(names)] }
}
