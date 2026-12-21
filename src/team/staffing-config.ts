/** The `staffing` section: how long ready work waits unassigned before the lead is told to add members (`waitHours`, see `team/staffing.ts`). */
export type StaffingConfig = { readonly waitHours?: number }

/** The section as the configuration holds it, or undefined for a shape it does not have (not an object, or a `waitHours` that is not a number of hours). Other keys are left out. */
export function parseStaffing(raw: unknown): StaffingConfig | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const { waitHours } = raw as Record<string, unknown>
  if (waitHours === undefined) return {}
  return typeof waitHours === 'number' && Number.isFinite(waitHours) && waitHours >= 0 ? { waitHours } : undefined
}
