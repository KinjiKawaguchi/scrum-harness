import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppliedSettings } from './check.ts'

/** What the harness has applied: the version of the definition and the settings the definition gave. Only the node's user reads the folder. */
export type AppliedRecord = { readonly version: number; readonly settings: AppliedSettings }

const fileOf = (dir: string): string => join(dir, 'applied-settings.json')

/** What the folder holds of the applied settings: none yet, a file that cannot be read (it is there, but is not a record, or cannot be opened), or the record. */
export type AppliedState = { readonly kind: 'absent' } | { readonly kind: 'unreadable' } | { readonly kind: 'read'; readonly record: AppliedRecord }

/** The state of the applied settings; a missing file is `absent`, and any other trouble with it is `unreadable`. */
export function readAppliedState(dir: string): AppliedState {
  let text: string
  try {
    text = readFileSync(fileOf(dir), 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'absent' } : { kind: 'unreadable' }
  }
  try {
    const record: unknown = JSON.parse(text)
    const isRecord = typeof record === 'object' && record !== null && Number.isSafeInteger((record as { version?: unknown }).version) && typeof (record as { settings?: unknown }).settings === 'object' && (record as { settings?: unknown }).settings !== null
    return isRecord ? { kind: 'read', record: record as AppliedRecord } : { kind: 'unreadable' }
  } catch {
    return { kind: 'unreadable' }
  }
}

/** The settings the harness applied last, or null before it applied any. A file that is not a record counts as none, so the next call writes it again. */
export function readApplied(dir: string): AppliedRecord | null {
  const state = readAppliedState(dir)
  return state.kind === 'read' ? state.record : null
}

/** Keeps `record`; the caller holds the store's lock (`withStoreLock`) and has seen that no newer version is kept. */
export function writeAppliedLocked(dir: string, record: AppliedRecord): void {
  writeFileSync(`${fileOf(dir)}.tmp`, `${JSON.stringify(record)}\n`, { mode: 0o600 })
  renameSync(`${fileOf(dir)}.tmp`, fileOf(dir))
}
