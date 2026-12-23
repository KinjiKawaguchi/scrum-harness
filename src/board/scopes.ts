import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Config } from '../config.ts'
import type { BoardSource } from '../ports/index.ts'
import { logError, onceUnderLock, type Paths } from '../store.ts'
import { orgUnitOf } from '../members/org-check.ts'
import { readWholeCopy, sharedDir } from './shared.ts'

/**
 * What each team of the machine says of its scope on the board it reads, kept in the directory the teams share so that the teams can tell whether their scopes fit together: which
 * items a team lists, and whether an item is left to nobody or to two teams (M-SCOPE-DOUBLE, M-SCOPE-ORPHAN). Each team writes only its own record, at its refresh.
 */
export type ScopeRecord = {
  /** The board the team reads (the key of its shared copy), or null when the board is not shared: nothing is compared then */
  readonly key: string | null
  /** The name of the team's state directory, to name the team in a finding */
  readonly name: string
  /** When the team's refresh wrote it (ISO 8601) */
  readonly at: string
  /** The team's `team` section: its field and value, or null for a team that has none */
  readonly field: string | null
  readonly value: string | null
  readonly adoptsUnassigned: boolean
  /** The name the team's lead runs under, so that another team can tell whether that lead is running; absent from a record that was written before it was kept */
  readonly lead?: string
  /** The unit of the org definition the team is (what agent messages to its lead are addressed to); absent from a record written before it was kept */
  readonly unit?: string
  /** The values the board copy this team last saw has in its team field, with how many items carry each (an item with no value is not counted) */
  readonly teams: Readonly<Record<string, number>>
}

type ScopesFile = { readonly version: 1; readonly records: Readonly<Record<string, ScopeRecord>> }

/** What reading the file found: the records by the team's state directory, or why there are none. */
export type ScopesRead =
  | { readonly status: 'ok'; readonly records: ReadonlyMap<string, ScopeRecord> }
  | { readonly status: 'missing' }
  | { readonly status: 'unreadable' }

/** A record that no refresh has renewed for this long is dropped from the file by the next writer: the team is gone. */
const KEPT_MS = 7 * 24 * 3_600_000

export const scopesPath = (directory: string): string => join(directory, 'scopes.json')

const isCounts = (value: unknown): value is Record<string, number> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((count) => Number.isSafeInteger(count) && (count as number) > 0)

const isRecord = (value: unknown): value is ScopeRecord => {
  const one = value as Partial<Record<keyof ScopeRecord, unknown>> | null
  return (
    typeof one === 'object' && one !== null &&
    (one.key === null || typeof one.key === 'string') && typeof one.name === 'string' &&
    typeof one.at === 'string' && !Number.isNaN(Date.parse(one.at)) &&
    (one.field === null || typeof one.field === 'string') && (one.value === null || typeof one.value === 'string') &&
    typeof one.adoptsUnassigned === 'boolean' && (one.lead === undefined || typeof one.lead === 'string') && (one.unit === undefined || typeof one.unit === 'string') && isCounts(one.teams)
  )
}

/** What the file holds, or why it holds nothing. A record that is not of the shape is a file that cannot be read: nothing is guessed from it. */
export function readScopes(directory: string): ScopesRead {
  let value: unknown
  try {
    value = JSON.parse(readFileSync(scopesPath(directory), 'utf8'))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { status: 'missing' } : { status: 'unreadable' }
  }
  const file = value as Partial<ScopesFile> | null
  if (typeof file !== 'object' || file === null || file.version !== 1 || typeof file.records !== 'object' || file.records === null) return { status: 'unreadable' }
  const entries = Object.entries(file.records)
  return entries.every(([, record]) => isRecord(record)) ? { status: 'ok', records: new Map(entries) } : { status: 'unreadable' }
}

/** How many items carry each value of the team field. */
export function teamValuesOf(items: readonly { readonly team?: string | null }[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const item of items) if (item.team !== undefined && item.team !== null && item.team !== '') counts[item.team] = (counts[item.team] ?? 0) + 1
  return counts
}

/**
 * Writes the team's record at its refresh: its scope, and the team values of the board copy it reads. This is the one writer. Nothing is written when sharing is off. A file that
 * cannot be read is left as it is, not written over, so that M-SCOPE-UNREAD keeps saying so. Never throws: the record is a help, not a part of the refresh.
 */
export function noteScope(p: Paths, config: Config, source: BoardSource, now: Date, directory: string | null = sharedDir()): void {
  if (directory === null) return
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const copy = readWholeCopy(source, directory)
    const record: ScopeRecord = {
      key: source.shared?.key ?? null,
      name: basename(p.dir),
      at: now.toISOString(),
      field: config.team?.field ?? null,
      value: config.team?.value ?? null,
      adoptsUnassigned: config.team?.adoptsUnassigned === true,
      lead: config.techlead,
      ...(orgUnitOf(config) === null ? {} : { unit: orgUnitOf(config) as string }),
      teams: copy === null ? {} : teamValuesOf(copy.board.items),
    }
    onceUnderLock(scopesPath(directory), () => {
      const before = readScopes(directory)
      if (before.status === 'unreadable') return
      const kept = before.status === 'ok' ? [...before.records].filter(([, one]) => now.getTime() - Date.parse(one.at) <= KEPT_MS) : []
      const tmp = `${scopesPath(directory)}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify({ version: 1, records: Object.fromEntries([...kept, [p.dir, record]]) }), { mode: 0o600 })
      renameSync(tmp, scopesPath(directory))
    })
  } catch (error) {
    logError(p, 'scopes', error)
  }
}
