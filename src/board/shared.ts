import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Config } from '../config.ts'
import type { BoardSource, GraphqlAllowance, GraphqlCost, WholeBoard } from '../ports/index.ts'
import { answerAsAllowance, isReadHeld, lowestAllowance } from './allowance.ts'
import { readJson, releaseLock, tryLock, type Paths, writeJson } from '../store.ts'
import type { Snapshot } from './types.ts'

/**
 * Where the board copies that teams share are kept: one directory for the machine's user, as the teams' state directories are the user's. `SCRUM_SHARED_DIR`
 * sets it, and `off` turns sharing off (each team reads the board on its own). Under node's test runner, which sets NODE_TEST_CONTEXT, sharing is off unless
 * a directory is set, so that a test never writes to the user's real directory.
 */
export function sharedDir(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const set = env.SCRUM_SHARED_DIR
  if (set === 'off' || ((set === undefined || set === '') && env.NODE_TEST_CONTEXT !== undefined)) return null
  return set === undefined || set === '' ? join(homedir(), '.claude', 'scrum-shared') : set
}

/** A board read that is kept for the teams of one machine that read the same board. */
type Entry = { readonly version: 1; readonly key: string; readonly fetchedAt: string; readonly board: WholeBoard }

const isEntry = (value: unknown, key: string): value is Entry => {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Partial<Entry>
  return entry.version === 1 && entry.key === key && typeof entry.fetchedAt === 'string' && !Number.isNaN(Date.parse(entry.fetchedAt)) && Array.isArray(entry.board?.items) && Array.isArray(entry.board?.openIssues)
}

/** How the board copy of a refresh was obtained. `private` is a read the team made on its own (no sharing); `held` is a copy kept because a read would have used the points others need. */
export type Via = 'fetched' | 'shared' | 'private' | 'held'

/** What the last refresh did and what it cost, kept for `scrum refresh`'s words and the finding that warns of a low allowance. */
export type CostRecord = {
  readonly at: string
  readonly via: Via
  /** When the board was read (for a shared copy, by whichever team read it) */
  readonly boardAt: string
  readonly cost?: GraphqlCost
  /** What `rate_limit` said at the refresh, when it was asked: GitHub may count GraphQL in two places, and it shows one (see `lowestAllowance`) */
  readonly rest?: GraphqlAllowance
  /**
   * The lowest of the board reads' answers this team has had in the hour that is going. `cost` is the answer of the copy this refresh used, which may be another
   * team's, and replaces the one before it; a low answer of the team's own, from the other counter, would be lost with it.
   */
  readonly low?: GraphqlAllowance
}

export const readCostRecord = (path: string): CostRecord | null => {
  const value = readJson<Partial<CostRecord> | null>(path, null)
  return value !== null && typeof value.at === 'string' && typeof value.boardAt === 'string' && (value.via === 'fetched' || value.via === 'shared' || value.via === 'private' || value.via === 'held') ? (value as CostRecord) : null
}

/** Thrown when a read of the board is held back and there is no copy to use in its place. The refresh keeps the board copy it has. */
export class BoardReadHeld extends Error {
  constructor() {
    super('the board read is held back while the hour\'s GraphQL points are nearly used up')
    this.name = 'BoardReadHeld'
  }
}

export type Obtained = { readonly snapshot: Snapshot; readonly via: Via; readonly boardAt: string; readonly cost?: GraphqlCost; readonly rest?: GraphqlAllowance }

function writeEntry(path: string, entry: Entry): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 })
  renameSync(tmp, path)
}

/** A shared copy that nobody has written for this long belongs to a read that no team makes any more (the board's query or the repositories changed, so its key did). */
const STALE_COPY_MS = 24 * 60 * 60_000

/** A file of the shared directory that a write left half-done (a process that was killed between writing and renaming it) is not waited for after this long: a write takes moments. */
const STALE_TEMPORARY_MS = 60 * 60_000

/** The copy a write is made into before it is renamed into place: `<file>.<pid>.tmp`, for any file the teams of a machine share. */
const TEMPORARY = /^(?:board-[0-9a-z-]+\.json|told-[0-9a-z-]+\.json|graphql-use\.jsonl|github-backoff\.json)\.\d+\.tmp$/

const isStale = (directory: string, name: string, now: Date): boolean => {
  const isCopy = /^(?:board|told)-[0-9a-z-]+\.json$/.test(name)
  if (!isCopy && !TEMPORARY.test(name)) return false
  return now.getTime() - statSync(join(directory, name)).mtimeMs > (isCopy ? STALE_COPY_MS : STALE_TEMPORARY_MS)
}

/** Removes the shared copies that no team has written to for a day, and the half-done writes of any shared file that are an hour old. Never throws: a file that stays is only a file. */
export function pruneSharedCopies(directory: string, now: Date): void {
  try {
    readdirSync(directory)
      .filter((name) => isStale(directory, name, now))
      .forEach((name) => rmSync(join(directory, name), { force: true }))
  } catch {
    // The directory may be gone or busy; the next read tries again.
  }
}

/**
 * The board for a refresh. Teams that read the same board (the source's `shared.key`) share one read: the first refresh that finds the shared copy older
 * than the team's `refreshSeconds` reads the board, under a lock, and writes it for the others, who narrow it to their own team. A refresh that finds
 * another reading takes the copy there is, however old, rather than read a second time; with none, it reads on its own. A source that cannot be
 * shared, or sharing turned off, reads as it always did.
 */
export function obtainBoard(p: Paths, config: Config, now: Date, source: BoardSource, directory: string | null = sharedDir()): Obtained {
  const shared = source.shared
  // What is left of the hour's points is the lowest of what `rate_limit` says (asked once, and kept for the record) and what the last board reads were answered with
  // (the team's own, and the shared copy's): GitHub may count GraphQL in two places and `rate_limit` shows one (see `lowestAllowance`).
  let rest: GraphqlAllowance | null | undefined
  const restReading = (): GraphqlAllowance | null => (rest === undefined ? (rest = shared?.allowance?.() ?? null) : rest)
  const left = (copy: Entry | null): GraphqlAllowance | null => {
    const own = readCostRecord(p.graphqlCost)
    return lowestAllowance([restReading(), answerAsAllowance(copy?.board.cost), answerAsAllowance(own?.cost), own?.low], now)
  }
  const withRest = (obtained: Obtained): Obtained => (rest === undefined || rest === null ? obtained : { ...obtained, rest })
  // A read that would be made waits while the hour's points are low; the copy there is, however old, is used instead, and with none the refresh does nothing.
  const holdsRead = (copy: Entry | null): boolean => isReadHeld(left(copy), copy?.fetchedAt ?? null, config.refreshSeconds, now)
  if (shared === undefined || directory === null) {
    if (holdsRead(null)) throw new BoardReadHeld()
    return withRest({ snapshot: source.fetchSnapshot(now), via: 'private', boardAt: now.toISOString() })
  }
  const path = join(directory, `board-${shared.key}.json`)
  const read = (): Entry | null => {
    const value = readJson<unknown>(path, null)
    return isEntry(value, shared.key) ? value : null
  }
  const isFresh = (entry: Entry | null): entry is Entry => entry !== null && now.getTime() - Date.parse(entry.fetchedAt) < config.refreshSeconds * 1000
  const from = (entry: Entry, via: Via): Obtained => ({ snapshot: { ...shared.scope(entry.board, now), fetchedAt: entry.fetchedAt }, via, boardAt: entry.fetchedAt, ...(entry.board.cost === undefined ? {} : { cost: entry.board.cost }) })
  const found = read()
  if (isFresh(found)) return withRest(from(found, 'shared'))
  const lock = `${path}.lock`
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (!tryLock(lock)) {
    // Someone is reading it now: the copy there is, however old, is better than a second read.
    return withRest(found !== null ? from(found, 'shared') : { snapshot: source.fetchSnapshot(now), via: 'private', boardAt: now.toISOString() })
  }
  try {
    const again = read()
    const earlier = again === null ? undefined : { board: again.board, fetchedAt: again.fetchedAt }
    if (isFresh(again)) return withRest(from(again, 'shared'))
    if (holdsRead(again)) {
      if (again === null) throw new BoardReadHeld()
      return withRest(from(again, 'held'))
    }
    const board = shared.readWhole(now, earlier)
    const entry: Entry = { version: 1, key: shared.key, fetchedAt: now.toISOString(), board }
    writeEntry(path, entry)
    pruneSharedCopies(directory, now)
    return withRest(from(entry, 'fetched'))
  } finally {
    releaseLock(lock)
  }
}

/** The whole board as the teams of the machine last read it, and when; null when there is none, sharing is off, or the source is not shared. It reads nothing from the tracker. */
export function readWholeCopy(source: BoardSource, directory: string | null = sharedDir()): { readonly board: WholeBoard; readonly fetchedAt: string } | null {
  return source.shared === undefined || directory === null ? null : readWholeCopyOf(source.shared.key, directory)
}

/** The same by the key of the board (the one a team's scope record names), for a reader that has no board source. */
export function readWholeCopyOf(key: string, directory: string): { readonly board: WholeBoard; readonly fetchedAt: string } | null {
  const value = readJson<unknown>(join(directory, `board-${key}.json`), null)
  return isEntry(value, key) ? { board: value.board, fetchedAt: value.fetchedAt } : null
}

/** Changes what the shared copy of the whole board says of one item, so that a write the harness just made is seen before the next read of the board. Does nothing when there is no copy. */
export function patchWholeCopy(source: BoardSource, change: (item: WholeBoard['items'][number]) => WholeBoard['items'][number], directory: string | null = sharedDir()): void {
  const shared = source.shared
  if (shared === undefined || directory === null) return
  const path = join(directory, `board-${shared.key}.json`)
  const value = readJson<unknown>(path, null)
  if (!isEntry(value, shared.key)) return
  writeEntry(path, { ...value, board: { ...value.board, items: value.board.items.map(change) } })
}

/** Keeps what the refresh did and what it cost. */
export function recordCost(path: string, obtained: Obtained, now: Date): void {
  const before = readCostRecord(path)
  const low = lowestAllowance([answerAsAllowance(obtained.cost), before?.low, answerAsAllowance(before?.cost)], now)
  writeJson(path, { at: now.toISOString(), via: obtained.via, boardAt: obtained.boardAt, ...(obtained.cost === undefined ? {} : { cost: obtained.cost }), ...(obtained.rest === undefined ? {} : { rest: obtained.rest }), ...(low === null ? {} : { low }) } satisfies CostRecord)
}
