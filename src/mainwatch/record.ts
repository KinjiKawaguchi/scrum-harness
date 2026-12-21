import type { MainCheck } from '../ports/index.ts'
import { readJson } from '../store.ts'

/** A failing check of a main branch: enough to name the job and where it failed. */
export type Failing = Pick<MainCheck, 'name' | 'failedStep' | 'url' | 'runId'>

/** What the last refresh found of one repository's main branch. */
export type MainState = {
  readonly sha: string
  /** When a required check of main began to fail and has not been green since: the check's own finish time, or the refresh that first saw it. Null while main is green. */
  readonly redSince: string | null
  readonly failing: readonly Failing[]
  /** The workflow runs the harness has run again (their failed jobs), so that none is run again twice. Absent in a record of an earlier read. */
  readonly rerun?: readonly number[]
}

/** What the last refresh found of the watched repositories, and when. */
export type MainRecord = { readonly at: string; readonly repos: Readonly<Record<string, MainState>> }

const isFailing = (value: unknown): value is Failing => {
  const one = value as Record<string, unknown>
  return typeof one === 'object' && one !== null && typeof one.name === 'string' && (one.failedStep === null || typeof one.failedStep === 'string') && (one.url === null || typeof one.url === 'string') && (one.runId === null || typeof one.runId === 'number')
}

const isState = (value: unknown): value is MainState => {
  const one = value as Record<string, unknown>
  return typeof one === 'object' && one !== null && typeof one.sha === 'string' && (one.redSince === null || typeof one.redSince === 'string') && Array.isArray(one.failing) && one.failing.every(isFailing) && (one.rerun === undefined || (Array.isArray(one.rerun) && one.rerun.every((run) => typeof run === 'number')))
}

export function readMainRecord(path: string): MainRecord | null {
  const stored = readJson<unknown>(path, null) as { at?: unknown; repos?: unknown } | null
  if (stored === null || typeof stored.at !== 'string' || typeof stored.repos !== 'object' || stored.repos === null) return null
  const entries = Object.entries(stored.repos as Record<string, unknown>)
  return entries.every(([, state]) => isState(state)) ? { at: stored.at, repos: Object.fromEntries(entries) as Record<string, MainState> } : null
}
