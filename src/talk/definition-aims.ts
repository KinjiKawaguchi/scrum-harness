/**
 * What a definition says of the KPIs an org states, the targets of a unit and the aims of a team's plan (agency's "kpis", "A unit's targets" and `plan.aims`). They
 * hold labels, ids and the org's statement of where a KPI should be, never a measured number. Each is left out when the definition has none, and an entry that is
 * not shaped as one is left out here, so a malformed one never refuses a message.
 */

export type KpiEntry = {
  readonly id: string
  readonly label: string
  readonly kind: 'business' | 'product'
  /** The unit of its numbers: `money` (with `currency`), `percent`, `count`, `ratio` or `seconds` */
  readonly unit: string
  readonly currency: string | null
  readonly goodWhen: string
}
/** `value` is the decimal text the definition holds, in the KPI's own unit; `by` is a calendar date, the end of that day. */
export type TargetEntry = { readonly kpi: string; readonly value: string; readonly by: string }
export type AimEntry = { readonly epic: string; readonly kpi: string }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''
const DATE = /^\d{4}-\d{2}-\d{2}$/
export const VALUE = /^-?(0|[1-9]\d{0,14})(\.\d{0,5}[1-9])?$/

const listOf = <T>(value: unknown, read: (entry: Record<string, unknown>) => T | null): readonly T[] =>
  Array.isArray(value) ? value.flatMap((entry) => (isRecord(entry) ? (read(entry) ?? []) : [])) : []

export const kpisOf = (body: Record<string, unknown>): readonly KpiEntry[] =>
  listOf(body.kpis, (entry) => {
    if (!isText(entry.id) || !isText(entry.label) || !isText(entry.unit)) return null
    return {
      id: entry.id,
      label: entry.label,
      kind: entry.kind === 'business' ? 'business' : 'product',
      unit: entry.unit,
      currency: isText(entry.currency) ? entry.currency : null,
      goodWhen: isText(entry.goodWhen) ? entry.goodWhen : 'higher',
    }
  })

/** A unit's own `targets`. */
export const targetsOf = (unit: Record<string, unknown>): readonly TargetEntry[] =>
  listOf(unit.targets, (entry) => (isText(entry.kpi) && typeof entry.value === 'string' && VALUE.test(entry.value) && typeof entry.by === 'string' && DATE.test(entry.by) ? { kpi: entry.kpi, value: entry.value, by: entry.by } : null))

/** The `plan.aims` of a unit or a team. */
export const aimsOf = (holder: Record<string, unknown>): readonly AimEntry[] =>
  isRecord(holder.plan) ? listOf(holder.plan.aims, (entry) => (isText(entry.epic) && isText(entry.kpi) ? { epic: entry.epic, kpi: entry.kpi } : null)) : []

/** How many entries of the `plan.aims` of a unit or a team are not shaped as an aim (no epic or no KPI, or not an object): left out of `aimsOf`, and counted here so that the report can say so. */
export const skippedAimsOf = (holder: Record<string, unknown>): number =>
  isRecord(holder.plan) && Array.isArray(holder.plan.aims) ? holder.plan.aims.length - aimsOf(holder).length : 0

/** The number of skipped aims of each team of a definition written in departments and teams, by the team's id. */
export const teamSkippedAimsOf = (body: Record<string, unknown>): Readonly<Record<string, number>> =>
  Object.fromEntries(listOf(body.teams, (entry) => (isText(entry.id) ? { id: entry.id, skipped: skippedAimsOf(entry) } : null)).map((team) => [team.id, team.skipped]))

/** The aims of each team of a definition written in departments and teams (`teams[]`), by the team's id. */
export const teamAimsOf = (body: Record<string, unknown>): Readonly<Record<string, readonly AimEntry[]>> =>
  Object.fromEntries(listOf(body.teams, (entry) => (isText(entry.id) ? { id: entry.id, aims: aimsOf(entry) } : null)).map((team) => [team.id, team.aims]))
