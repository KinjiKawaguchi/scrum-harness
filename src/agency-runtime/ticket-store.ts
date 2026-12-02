import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMessageId } from '../talk/store.ts'

/**
 * What the runtime made for each envelope `id` (agency#1525): `<state>/tickets-made/<id>.json` holds the ticket's reference. It is a shortcut for a retry that comes
 * soon, never the record: the board is (the issue carries the id in its body, and the runtime looks for it before it makes one), so a runtime that lost these files
 * makes no second ticket. It is kept for 8 days, which is longer than the protocol asks (7 days and 5 minutes after the envelope's `at`: the record is made after `at`).
 * Its directory is the harness's alone (0700, files 0600), and a record holds no title.
 */
export const KEEP_MADE_MS = 8 * 24 * 3_600_000

export type MadeTicket = { readonly id: string; readonly ref: string; readonly madeAt: string }

export const madeDirOf = (stateDir: string): string => join(stateDir, 'tickets-made')
export const madeLockOf = (stateDir: string, id: string): string => join(madeDirOf(stateDir), `${id}.lock`)

export function readMade(stateDir: string, id: string): MadeTicket | null {
  if (!isMessageId(id)) return null
  try {
    const value = JSON.parse(readFileSync(join(madeDirOf(stateDir), `${id}.json`), 'utf8')) as Partial<MadeTicket>
    return value.id === id && typeof value.ref === 'string' && typeof value.madeAt === 'string' ? (value as MadeTicket) : null
  } catch {
    return null
  }
}

export function writeMade(stateDir: string, made: MadeTicket): void {
  const dir = madeDirOf(stateDir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, `${made.id}.json`)
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(made)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
}

/** Drops what is older than it is kept, with the locks and half-written files beside it. Never fails the call. */
export function pruneMade(stateDir: string, now: Date): void {
  try {
    const dir = madeDirOf(stateDir)
    for (const name of readdirSync(dir)) {
      if (statSync(join(dir, name)).mtimeMs < now.getTime() - KEEP_MADE_MS) rmSync(join(dir, name), { force: true })
    }
  } catch {
    // The next call tries again.
  }
}
