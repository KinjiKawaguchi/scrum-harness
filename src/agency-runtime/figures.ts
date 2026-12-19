import { logError, readJson, writeJson, type Paths } from '../store.ts'
import { VALUE } from '../talk/definition-aims.ts'
import type { FiguresTrust } from './node-proof.ts'

/**
 * The latest figure of each KPI that a team's plan aims at, as the node hands it on a `view` call (`figures`, beside `asOf`, the time of the node's view). An entry
 * is `{ kpi, value, at, source }` (the figure, the time it is of, and where it comes from), `{ kpi, withheld: true }` (the org's definition does not mark the KPI as
 * one to show this team), or `{ kpi }` (shown to the team, and nothing is measured). An entry of any other shape is left out.
 */
export type FigureEntry =
  | { readonly kpi: string; readonly kind: 'value'; readonly value: string; readonly at: string; readonly source: string }
  | { readonly kpi: string; readonly kind: 'withheld' }
  | { readonly kpi: string; readonly kind: 'none' }

/** What the harness kept of the last `view` call that carried figures: the node's time, the harness's time, the entries, and whether the node's proof stood for the call (it cannot when `runtime.nodeProof` is off). */
export type KeptFigures = { readonly asOf: string; readonly receivedAt: string; readonly entries: readonly FigureEntry[]; readonly isAuthenticated: boolean }

export const MAX_FIGURE_ENTRIES = 200
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/
const SOURCE = /^[A-Za-z0-9][A-Za-z0-9 _.:/-]{0,63}$/
const KPI = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A time written as `YYYY-MM-DDTHH:MM:SSZ` that is a real one (not month 13, not February 30). */
export function isFigureTime(value: unknown): value is string {
  if (typeof value !== 'string' || !TIME.test(value)) return false
  const time = new Date(value)
  return !Number.isNaN(time.getTime()) && `${time.toISOString().slice(0, 19)}Z` === value
}

function entryOf(raw: unknown): FigureEntry | null {
  if (!isRecord(raw) || typeof raw.kpi !== 'string' || !KPI.test(raw.kpi)) return null
  const keys = Object.keys(raw).filter((key) => key !== 'kpi')
  if (keys.length === 0) return { kpi: raw.kpi, kind: 'none' }
  if (keys.length === 1 && raw.withheld === true) return { kpi: raw.kpi, kind: 'withheld' }
  const { value, at, source } = raw
  const isValue = keys.length === 3 && typeof value === 'string' && VALUE.test(value) && isFigureTime(at) && typeof source === 'string' && SOURCE.test(source)
  return isValue ? { kpi: raw.kpi, kind: 'value', value, at, source } : null
}

/** The entries of a `figures` list: the first entry of a KPI stands, and an entry that is not of a shape above is left out. Null when `figures` is not a list. */
export function entriesOf(raw: unknown): readonly FigureEntry[] | null {
  if (!Array.isArray(raw)) return null
  const entries = raw.slice(0, MAX_FIGURE_ENTRIES).flatMap((one) => entryOf(one) ?? [])
  return entries.filter((entry, index) => entries.findIndex((other) => other.kpi === entry.kpi) === index)
}

/** Keeps what a `view` call carried: its figures replace what was kept (a list with none says that nothing is shown now). A call with no list leaves what was kept. */
export function keepFigures(p: Paths, call: { readonly figures?: unknown; readonly asOf?: unknown }, now: Date, isAuthenticated = true): void {
  const entries = entriesOf(call.figures)
  if (entries === null) return
  const asOf = isFigureTime(call.asOf) ? call.asOf : `${now.toISOString().slice(0, 19)}Z`
  writeJson(p.kpiFigures, { asOf, receivedAt: now.toISOString(), entries: entries.map(wireOf), ...(isAuthenticated ? {} : { unauthenticated: true }) })
}

/** After a `view` call: keeps its figures unless the node's proof was asked for and did not stand for the call. It never fails the call it rides on. */
export function noteFigures(call: object, deps: { readonly p: Paths; readonly now: Date }, trust: FiguresTrust): void {
  if (trust === 'refused') return
  try {
    keepFigures(deps.p, call as { readonly figures?: unknown; readonly asOf?: unknown }, deps.now, trust === 'proven')
  } catch (error) {
    logError(deps.p, 'kpi figures', error)
  }
}

/** What was kept, or null when no call carried figures or the file is not of the shape. */
export function readFigures(p: Paths): KeptFigures | null {
  const raw = readJson<unknown>(p.kpiFigures, null)
  if (!isRecord(raw) || !isFigureTime(raw.asOf) || typeof raw.receivedAt !== 'string') return null
  const entries = entriesOf(raw.entries)
  return entries === null ? null : { asOf: raw.asOf, receivedAt: raw.receivedAt, entries, isAuthenticated: raw.unauthenticated !== true }
}

/** An entry in the form of the wire, so that the file is read by the same rules as a call. */
function wireOf(entry: FigureEntry): Record<string, unknown> {
  if (entry.kind === 'withheld') return { kpi: entry.kpi, withheld: true }
  if (entry.kind === 'value') return { kpi: entry.kpi, value: entry.value, at: entry.at, source: entry.source }
  return { kpi: entry.kpi }
}
