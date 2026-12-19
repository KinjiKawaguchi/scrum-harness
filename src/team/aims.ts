import { isEpic, label } from '../board/rules.ts'
import type { BoardItem } from '../board/types.ts'
import { readOrg } from '../members/org-check.ts'
import type { Config } from '../config.ts'
import { talkOf } from '../agency-runtime/config.ts'
import type { Definition, UnitEntry } from '../talk/definition.ts'
import type { AimEntry, KpiEntry, TargetEntry } from '../talk/definition-aims.ts'
import { readFigures, type FigureEntry, type KeptFigures } from '../agency-runtime/figures.ts'
import type { Paths } from '../store.ts'

/**
 * What a team's plan aims its epics at, and where the org says each KPI should be (agency's `plan.aims` and a unit's `targets`), for the lead's report. The harness
 * holds no measurement of any KPI: the owner's numbers stay on the owner's node, and no reading reaches the harness. So every aim says that it has no reading, and
 * a target is stated as where the KPI should be and never as where it is.
 */

export const NO_READING = 'none: no measurement of this KPI reaches the harness, so the target says where it should be and nothing of where it is'

/** A figure older than this, counted from the time of the node's view, is said to be stale. */
export const FIGURE_STALE_DAYS = 7
const DAY_MS = 86_400_000

/** Said at the end of a reading that comes from figures nothing vouched for, so that a line quoted on its own keeps it. */
export const UNAUTHENTICATED_MARK = ' (unauthenticated)'

/** What an aim says of the KPI's reading: the figure the node handed with its time and source, or why there is none (nothing measured, or not shown to this team). */
export function readingText(entry: FigureEntry | undefined, kpi: KpiEntry | undefined, asOf: string | null): string {
  if (entry === undefined || entry.kind === 'none' || asOf === null) return NO_READING
  if (entry.kind === 'withheld') return "not shared with this team: the org's definition does not mark this KPI to be shown to it"
  const days = Math.max(0, Math.floor((Date.parse(asOf) - Date.parse(entry.at)) / DAY_MS))
  const stale = days > FIGURE_STALE_DAYS ? `; stale: older than ${FIGURE_STALE_DAYS} days` : ''
  return `${kpi === undefined ? entry.value : figureOf(entry.value, kpi)} as of ${entry.at} (${days} ${days === 1 ? 'day' : 'days'} before the node's view of ${asOf}${stale}), from ${entry.source}`
}

/** A figure in its KPI's own unit, as a person says it. */
export function figureOf(value: string, kpi: KpiEntry): string {
  if (kpi.unit === 'money') return `${value} ${kpi.currency ?? ''}`.trim()
  if (kpi.unit === 'percent') return `${value} percent`
  if (kpi.unit === 'seconds') return `${value} seconds`
  if (kpi.unit === 'ratio') return `${value} times`
  return value
}

const describeKpi = (kpi: KpiEntry): string => `${kpi.label} (${kpi.kind}, ${kpi.unit === 'money' ? `money in ${kpi.currency ?? 'its currency'}` : kpi.unit}, ${kpi.goodWhen} is better)`

function targetLine(target: TargetEntry | undefined, kpi: KpiEntry | undefined, today: string): string {
  if (target === undefined) return 'none: the unit has no target for this KPI'
  const figure = kpi === undefined ? target.value : figureOf(target.value, kpi)
  return `${figure} by ${target.by}${target.by < today ? ' (the date has passed)' : ''}`
}

function aimLines(aim: AimEntry, title: string | undefined, unit: UnitEntry | undefined, kpis: readonly KpiEntry[], today: string, figures: KeptFigures | null): readonly string[] {
  const kpi = kpis.find((one) => one.id === aim.kpi)
  const target = unit?.targets.find((one) => one.kpi === aim.kpi)
  return [
    `${aim.epic}${title === undefined ? '' : ` ${title}`}`,
    `  aims at: ${kpi === undefined ? `${aim.kpi} (the definition does not list this KPI)` : describeKpi(kpi)}`,
    `  target: ${targetLine(target, kpi, today)}`,
    `  reading: ${readingText(figures?.entries.find((one) => one.kpi === aim.kpi), kpi, figures?.asOf ?? null)}${figures !== null && !figures.isAuthenticated ? UNAUTHENTICATED_MARK : ''}`,
  ]
}

/** The open epics of the board (an issue with sub-issues, or one that another item names as its parent), by reference, with their titles. */
export function epicsOf(items: readonly BoardItem[]): ReadonlyMap<string, string> {
  return new Map(items.filter((item) => item.kind === 'issue' && item.state === 'OPEN' && isEpic(item, items)).map((item) => [label(item), item.title]))
}

/** The aims a team has in a definition: the ones in its unit's plan when the definition is written in units, else those of the team of that name in `teams`. */
export function aimsOfTeam(definition: Definition, unit: UnitEntry | undefined, team: string): readonly AimEntry[] {
  return unit !== undefined && unit.aims.length > 0 ? unit.aims : (definition.teamAims[team] ?? [])
}

/** How many entries of the team's plan are not shaped as an aim, from the same place `aimsOfTeam` reads. */
export function skippedAimsOfTeam(definition: Definition, unit: UnitEntry | undefined, team: string): number {
  if (unit !== undefined && unit.aims.length > 0) return unit.skippedAims
  return (unit?.skippedAims ?? 0) + (definition.teamSkippedAims[team] ?? 0)
}

/** When the node last handed figures, and that the figures are stale when that was longer ago than the limit (counted to the day of the report). */
function figuresLine(figures: KeptFigures | null, today: string): readonly string[] {
  if (figures === null) return []
  const days = Math.max(0, Math.floor((Date.parse(today) - Date.parse(figures.asOf.slice(0, 10))) / DAY_MS))
  const handed = `The node last handed figures at ${figures.asOf} (${days} ${days === 1 ? 'day' : 'days'} before this report${days > FIGURE_STALE_DAYS ? `; stale: older than ${FIGURE_STALE_DAYS} days, so every figure below is old` : ''}).`
  return [figures.isAuthenticated ? handed : `${handed} Unauthenticated: runtime.nodeProof is off, so nothing shows that the node handed them.`]
}

/**
 * The report: each epic the team's plan aims at, with its KPI, the unit's target and deadline, and that no reading is there; then each open epic of the board that aims
 * at none, said so, so that the lead can add an aim or say why it has none. `epics` are the open epics of the board by reference and title.
 */
export function aimsReport(definition: Definition, unitId: string, team: string, epics: ReadonlyMap<string, string>, today: string, figures: KeptFigures | null = null): string {
  const unit = definition.units.find((one) => one.id === unitId)
  const aims = aimsOfTeam(definition, unit, team)
  const aimed = new Set(aims.map((aim) => aim.epic))
  const without = [...epics].filter(([ref]) => !aimed.has(ref))
  const head = `Aims of the team ${team} (unit ${unitId}, org definition version ${definition.version})`
  const none = aims.length === 0 ? ['The definition states no aim for this team.'] : []
  const skipped = skippedAimsOfTeam(definition, unit, team)
  const malformed = skipped === 0 ? [] : [`${skipped} ${skipped === 1 ? 'entry' : 'entries'} of the team's plan ${skipped === 1 ? 'is' : 'are'} not shaped as an aim (an epic and a KPI are both needed), so ${skipped === 1 ? 'it is' : 'they are'} left out.`]
  return [
    head,
    ...figuresLine(figures, today),
    ...none,
    ...malformed,
    ...aims.flatMap((aim) => ['', ...aimLines(aim, epics.get(aim.epic), unit, definition.kpis, today, figures)]),
    ...without.flatMap(([ref, title]) => ['', `${ref} ${title}`, '  aims at no KPI: add an aim to the team\'s plan, or say why it has none']),
  ].join('\n')
}

/** `scrum aims` in the state of the harness: the figures the node last handed are read from its store. */
export function aimsOfState(p: Paths, config: Config, items: readonly BoardItem[], now: Date): string {
  return aimsCommand(p.talk, config, items, now, readFigures(p))
}

/** `scrum aims`: read from the org definition the harness kept, and the board it last read. */
export function aimsCommand(talkDir: string, config: Config, items: readonly BoardItem[], now: Date, figures: KeptFigures | null = null): string {
  const reading = readOrg(talkDir, config)
  if (reading.kind === 'unread') return `The aims cannot be read: ${reading.why}`
  const team = talkOf(config)?.team ?? reading.unit
  return aimsReport(reading.definition, reading.unit, team, epicsOf(items), now.toISOString().slice(0, 10), figures)
}
