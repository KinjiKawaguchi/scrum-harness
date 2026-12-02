import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RuntimeError } from './types.ts'

/**
 * The store of writes (agency#1502): `<state>/writes/<writeId>.json` holds what the runtime answered a write an agent made through the node (`ask`, `reply`,
 * `close`, `talkReply`), so that the same write sent again is answered the same and written once. It is its own directory, apart from `talk/` and the requests'
 * own files, mode 0700 with files 0600. A record never holds the text of what the agent wrote: only a digest of the call, the time, and the answer.
 *
 * `started` is a record made before the write ran and `done` the same record finished with its answer. Each is a new file renamed over the old (or linked into
 * place when it is the first), so a reader never sees half a record.
 */

export type WriteAnswer = { readonly result: unknown } | { readonly error: RuntimeError }

export type WriteRecord = {
  readonly writeId: string
  /** Of the call's fields, so another write under the same `writeId` is told from the same one */
  readonly digest: string
  readonly at: string
  readonly state: 'started' | 'done'
  /** An `ask`: the id the request is filed under, chosen before the write so that a write whose run is gone can be settled by looking for it */
  readonly plan?: { readonly id: string }
  readonly answer?: WriteAnswer
}

/** A record is kept this long and then dropped: well over the hour the protocol asks for, and under its seven days. */
export const KEEP_MS = 24 * 3_600_000

const recordPath = (dir: string, writeId: string): string => join(dir, `${writeId}.json`)
export const lockPathOf = (dir: string, writeId: string): string => join(dir, `${writeId}.lock`)

/** The directory, made with its mode when it is not there. */
export function ensureWrites(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
}

/** Sorted keys all the way down, so the same fields always make the same text. */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, stable(v)]))
}

/** The digest of a call: every field of the request, the `writeId` among them (a salt: it is random, so the same text does not make the same digest twice). */
export const digestOf = (request: object): string => createHash('sha256').update(JSON.stringify(stable(request))).digest('hex')

export function readRecord(dir: string, writeId: string): WriteRecord | null | 'unreadable' {
  let raw: string
  try {
    raw = readFileSync(recordPath(dir, writeId), 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable'
  }
  try {
    const value = JSON.parse(raw) as Partial<WriteRecord>
    const isShape = value.writeId === writeId && typeof value.digest === 'string' && typeof value.at === 'string' && (value.state === 'started' || value.state === 'done')
    return isShape ? (value as WriteRecord) : 'unreadable'
  } catch {
    return 'unreadable'
  }
}

/** Writes a record as a new file renamed over the old one. */
export function putRecord(dir: string, record: WriteRecord): void {
  const path = recordPath(dir, record.writeId)
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmp, `${JSON.stringify(record)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
}

/** Takes a record away, as when the write was not done (a 503 is not an answer). */
export function dropRecord(dir: string, writeId: string): void {
  rmSync(recordPath(dir, writeId), { force: true })
}

/** Drops records older than what is kept, with the locks and the half-written files left beside them. Never fails the write. */
export function pruneWrites(dir: string, now: Date): void {
  try {
    const cut = now.getTime() - KEEP_MS
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      const at = name.endsWith('.json') ? (readRecord(dir, name.slice(0, -'.json'.length)) as WriteRecord | null | 'unreadable') : null
      const time = at !== null && at !== 'unreadable' ? Date.parse(at.at) : statSync(path).mtimeMs
      if (time < cut) rmSync(path, { force: true })
    }
  } catch {
    // The next write tries again.
  }
}

