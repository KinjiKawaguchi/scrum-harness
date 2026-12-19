import { isEpic, label } from '../board/rules.ts'
import type { BoardItem } from '../board/types.ts'
import { readOrg } from '../members/org-check.ts'
import type { Config } from '../config.ts'
import { talkOf } from '../agency-runtime/config.ts'
import type { Definition, UnitEntry } from '../talk/definition.ts'
import type { AimEntry, KpiEntry, TargetEntry } from '../talk/definition-aims.ts'

/**
 * What a team's plan aims its epics at, and where the org says each KPI should be (agency's `plan.aims` and a unit's `targets`), for the lead's report. The harness
 * holds no measurement of any KPI: the owner's numbers stay on the owner's node, and no reading reaches the harness. So every aim says that it has no reading, and
 * a target is stated as where the KPI should be and never as where it is.
 */

export const NO_READING = 'none: no measurement of this KPI reaches the harness, so the target says where it should be and nothing of where it is'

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

function aimLines(aim: AimEntry, title: string | undefined, unit: UnitEntry | undefined, kpis: readonly KpiEntry[], today: string): readonly string[] {
  const kpi = kpis.find((one) => one.id === aim.kpi)
  const target = unit?.targets.find((one) => one.kpi === aim.kpi)
  return [
    `${aim.epic}${title === undefined ? '' : ` ${title}`}`,
    `  aims at: ${kpi === undefined ? `${aim.kpi} (the definition does not list this KPI)` : describeKpi(kpi)}`,
    `  target: ${targetLine(target, kpi, today)}`,
    `  reading: ${NO_READING}`,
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

/**
 * The report: each epic the team's plan aims at, with its KPI, the unit's target and deadline, and that no reading is there; then each open epic of the board that aims
 * at none, said so, so that the lead can add an aim or say why it has none. `epics` are the open epics of the board by reference and title.
 */
export function aimsReport(definition: Definition, unitId: string, team: string, epics: ReadonlyMap<string, string>, today: string): string {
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
    ...none,
    ...malformed,
    ...aims.flatMap((aim) => ['', ...aimLines(aim, epics.get(aim.epic), unit, definition.kpis, today)]),
    ...without.flatMap(([ref, title]) => ['', `${ref} ${title}`, '  aims at no KPI: add an aim to the team\'s plan, or say why it has none']),
  ].join('\n')
}

/** `scrum aims`: read from the org definition the harness kept, and the board it last read. */
export function aimsCommand(talkDir: string, config: Config, items: readonly BoardItem[], now: Date): string {
  const reading = readOrg(talkDir, config)
  if (reading.kind === 'unread') return `The aims cannot be read: ${reading.why}`
  const team = talkOf(config)?.team ?? reading.unit
  return aimsReport(reading.definition, reading.unit, team, epicsOf(items), now.toISOString().slice(0, 10))
}
