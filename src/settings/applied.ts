import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppliedSettings } from './check.ts'

/** What the harness has applied: the version of the definition and the settings the definition gave. Only the node's user reads the folder. */
export type AppliedRecord = { readonly version: number; readonly settings: AppliedSettings }

const fileOf = (dir: string): string => join(dir, 'applied-settings.json')

/** The settings the harness applied last, or null before it applied any. A file that is not a record counts as none, so the next call writes it again. */
export function readApplied(dir: string): AppliedRecord | null {
  try {
    const record: unknown = JSON.parse(readFileSync(fileOf(dir), 'utf8'))
    const isRecord = typeof record === 'object' && record !== null && Number.isSafeInteger((record as { version?: unknown }).version) && typeof (record as { settings?: unknown }).settings === 'object'
    return isRecord ? (record as AppliedRecord) : null
  } catch {
    return null
  }
}

/** Keeps `record`; the caller holds the store's lock (`withStoreLock`). False when the one kept is of a newer version: no version goes back. */
export function writeAppliedLocked(dir: string, record: AppliedRecord): boolean {
  if ((readApplied(dir)?.version ?? 0) > record.version) return false
  writeFileSync(`${fileOf(dir)}.tmp`, `${JSON.stringify(record)}\n`, { mode: 0o600 })
  renameSync(`${fileOf(dir)}.tmp`, fileOf(dir))
  return true
}
