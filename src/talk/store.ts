import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { withLock } from '../store.ts'
import { isDelegatedVersion } from './delegated.ts'
import { talkWithOf } from './target.ts'

/**
 * What the harness keeps of the messages the owner writes to its agents, under `<state dir>/talk/` (a directory only the node's user reads, files 0600):
 * `messages/<id>.json` is a message as the harness verified it and what became of it, `inbox/<participant>/<id>` is an empty marker while the message is
 * queued (so a hook looks at one directory, empty in the usual case), and `feed.jsonl` is what `conversation` reports. No text of a message or a reply is
 * written to a log; the only place it is kept is this directory, for 30 days and at most 1,000 entries.
 */

export type MessageState = 'queued' | 'delivered' | 'expired' | 'refused'

/**
 * A message as the harness keeps it. What a session is shown is never read from the plain fields: they only say where it is kept (`participant`), when it
 * ends (`expiresAt`) and who wrote it for the feed. The words and the sender come from `signed`, the document the owner's device signed, which delivery
 * verifies again against the org definition kept in `definitions/` and the pinned root key, so a record written by hand shows nothing.
 */
export type StoredMessage = {
  readonly id: string
  /** The target the node named (`talkWith`), and the participant it resolved to. */
  readonly to: string
  readonly participant: string
  readonly at: string
  readonly expiresAt: string
  /** The member who wrote it, as the verified definition names them. */
  readonly by: string
  /** The signed document: `{ body, signer, signature }`. */
  readonly signed: Record<string, unknown>
  readonly definitionVersion: number
  readonly state: MessageState
  readonly deliveredAt?: string
  readonly sessionId?: string
  /** When the agent's reply to it was taken, or its turn passed without one. */
  readonly repliedAt?: string
  /** How many of the answers to it were held (a text that looked like a secret); the next entry's id is made from it, so no two entries of a message share an id */
  readonly heldCount?: number
  /** True while the latest answer was held: the message counts as not answered, so the agent may write it again */
  readonly lastHeld?: true
  /** Why a message was refused at delivery: one reason word, never the text. */
  readonly refusedBecause?: string
}

export type FeedEntry = {
  readonly seq: number
  readonly id: string
  readonly at: string
  readonly kind: 'delivered' | 'expired' | 'refused' | 'reply' | 'held'
  readonly member: string
  /** The agent's `talkWith`: the name the harness keeps is turned into it when an entry is written. */
  readonly participant: string
  readonly message?: string
  readonly inReplyTo?: readonly string[]
  readonly text?: string
  /** Why a `refused` entry's message was refused, and only a refused one's: one word of 1 to 32 letters `a-z`, never text. */
  readonly refusedBecause?: string
}

const DAY_MS = 24 * 60 * 60_000
export const KEEP_MS = 30 * DAY_MS
export const KEEP_ENTRIES = 1000
const MESSAGE_ID = /^[0-9a-f]{32}$/
const LOCK_WAIT_MS = 1000

/** The id of a message is checked before it is joined into a path. */
export const isMessageId = (value: unknown): value is string => typeof value === 'string' && MESSAGE_ID.test(value)

const messagePath = (dir: string, id: string): string => join(dir, 'messages', `${id}.json`)
const feedPath = (dir: string): string => join(dir, 'feed.jsonl')
/** The directory of a participant's queued messages: named by a hash, because a participant's name may hold any character. */
export const hashOf = (participant: string): string => createHash('sha256').update(participant).digest('hex').slice(0, 12)
export const inboxOf = (dir: string, participant: string): string => join(dir, 'inbox', hashOf(participant))
/** The markers of the messages delivered to a participant whose turn has not ended yet: the next `Stop` of that session takes the reply to them. */
export const awaitingOf = (dir: string, participant: string): string => join(dir, 'awaiting', hashOf(participant))

const ensure = (path: string): void => void mkdirSync(path, { recursive: true, mode: 0o700 })

/** A file that exists while any message is queued, so that `bin/scrum` can tell with one test that a hook has something to deliver before it starts node. */
export const queuedMarker = (dir: string): string => join(dir, 'queued')

const queuedIdsIn = (dir: string, folder: string): readonly string[] => {
  const inbox = join(dir, folder)
  return existsSync(inbox) ? readdirSync(inbox).flatMap((participant) => readdirSync(join(inbox, participant)).filter(isMessageId)) : []
}

/** The ids waiting in an inbox: the owner's messages, and the messages of agents of other teams (agent-store.ts), which share the marker. */
const queuedIds = (dir: string): readonly string[] => [...queuedIdsIn(dir, 'inbox'), ...queuedIdsIn(dir, 'agent-inbox')]

/** The owner's messages that wait in the members' inboxes. */
export const readQueuedMessages = (dir: string): readonly StoredMessage[] => queuedIdsIn(dir, 'inbox').flatMap((id) => {
  const message = readMessage(dir, id)
  return message?.state === 'queued' ? [message] : []
})

/**
 * The owner's messages that no agent has answered: queued ones, and delivered ones whose answer was not taken (a turn that passes without one counts as answered). Those older
 * than `keepMinutes` are left out: a message that old is no longer news, and a session that died with one would hold it for 30 days.
 */
export function readUnansweredMessages(dir: string, now: Date, keepMinutes: number): readonly { readonly id: string; readonly participant: string; readonly at: string }[] {
  const folder = join(dir, 'messages')
  if (!existsSync(folder)) return []
  const oldest = now.getTime() - keepMinutes * 60_000
  return readdirSync(folder)
    .filter((name) => name.endsWith('.json'))
    .flatMap((name) => readMessage(dir, name.slice(0, -'.json'.length)) ?? [])
    .filter((message) => (message.state === 'queued' || message.state === 'delivered') && !isAnswered(message) && Date.parse(message.at) >= oldest)
    .map(({ id, participant, at }) => ({ id, participant, at }))
}

/** Makes the marker say whether anything is queued. A marker left behind by a crash costs one extra start of node and is put right by the next pass. */
export function syncQueuedMarker(dir: string): void {
  if (queuedIds(dir).length === 0) rmSync(queuedMarker(dir), { force: true })
  else if (!existsSync(queuedMarker(dir))) writeFileSync(queuedMarker(dir), '', { mode: 0o600 })
}

/** Runs `work` while holding the store's lock, waiting up to a second for it. False when it could not be had, and `work` did not run. */
export function withStoreLock(dir: string, work: () => void): boolean {
  ensure(dir)
  return withLock(join(dir, 'store.lock'), LOCK_WAIT_MS, work) !== null
}

export function readMessage(dir: string, id: string): StoredMessage | null {
  if (!isMessageId(id)) return null
  try {
    const value = JSON.parse(readFileSync(messagePath(dir, id), 'utf8')) as StoredMessage
    return value.id === id ? value : null
  } catch {
    return null
  }
}

function writeMessage(dir: string, message: StoredMessage): void {
  const path = messagePath(dir, message.id)
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(message)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
}

/** Stores a queued message once. The same id again changes nothing, whatever its state: the file is made with an exclusive flag, so two processes cannot both write it. */
export function createMessage(dir: string, message: StoredMessage): 'created' | 'exists' {
  if (!isMessageId(message.id)) throw new Error('a message id is 32 hex characters')
  ensure(join(dir, 'messages'))
  let descriptor: number
  try {
    descriptor = openSync(messagePath(dir, message.id), 'wx', 0o600)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'exists'
    throw error
  }
  try {
    writeSync(descriptor, `${JSON.stringify(message)}\n`)
  } finally {
    closeSync(descriptor)
  }
  ensure(inboxOf(dir, message.participant))
  writeFileSync(join(inboxOf(dir, message.participant), message.id), '', { mode: 0o600 })
  writeFileSync(queuedMarker(dir), '', { mode: 0o600 })
  return 'created'
}

/** Takes a message out of its participant's inbox and sets its new state. */
export function settle(dir: string, message: StoredMessage, change: Partial<StoredMessage> & { readonly state: 'delivered' | 'expired' | 'refused' }): StoredMessage {
  const next = { ...message, ...change }
  writeMessage(dir, next)
  rmSync(join(inboxOf(dir, message.participant), message.id), { force: true })
  if (change.state === 'delivered' && message.repliedAt === undefined) {
    ensure(awaitingOf(dir, message.participant))
    writeFileSync(join(awaitingOf(dir, message.participant), message.id), '', { mode: 0o600 })
  }
  syncQueuedMarker(dir)
  return next
}

/** The reply to a delivered message was taken (or its turn passed without one): it no longer waits for a `Stop`. The caller holds the lock. */
export function markReplied(dir: string, message: StoredMessage, at: Date): void {
  const { lastHeld: _held, ...rest } = message
  writeMessage(dir, { ...rest, repliedAt: at.toISOString() })
  rmSync(join(awaitingOf(dir, message.participant), message.id), { force: true })
}

/** The latest answer to a delivered message was held. Its turn is spent as with any answer, but it is not answered: the agent may write it again. The caller holds the lock. */
export function markHeldAnswer(dir: string, message: StoredMessage, at: Date): void {
  writeMessage(dir, { ...message, repliedAt: at.toISOString(), heldCount: (message.heldCount ?? 0) + 1, lastHeld: true })
  rmSync(join(awaitingOf(dir, message.participant), message.id), { force: true })
}

/** Whether a message has an answer that stands: one that was taken and was not held, or a turn that passed without one. A held answer does not count. */
export const isAnswered = (message: Pick<StoredMessage, 'repliedAt' | 'lastHeld'>): boolean => message.repliedAt !== undefined && message.lastHeld !== true

/** The id of the feed entry for the next answer to a message: `r-<id>`, and `r-<id>-<n>` once earlier answers were held, so that no two entries of a message share an id. */
export const answerEntryId = (message: Pick<StoredMessage, 'id' | 'heldCount'>): string => ((message.heldCount ?? 0) === 0 ? `r-${message.id}` : `r-${message.id}-${(message.heldCount ?? 0) + 1}`)

/** The highest version of the org definition the harness has verified; a lower one is never accepted again. */
export const readHighestVersion = (dir: string): number => {
  try {
    const value = Number(readFileSync(join(dir, 'definition-version'), 'utf8').trim())
    return Number.isSafeInteger(value) && value >= 0 ? value : 0
  } catch {
    return 0
  }
}

/** Raises the highest version; the caller holds the store's lock (`withStoreLock`). */
export function raiseHighestVersionLocked(dir: string, version: number): void {
  if (version <= readHighestVersion(dir)) return
  const path = join(dir, 'definition-version')
  writeFileSync(`${path}.tmp`, `${version}\n`, { mode: 0o600 })
  renameSync(`${path}.tmp`, path)
}

export function raiseHighestVersion(dir: string, version: number): void {
  withStoreLock(dir, () => raiseHighestVersionLocked(dir, version))
}

/** The most versions kept from the newest one the root key signed. */
export const MAX_KEPT_VERSIONS = 100

const definitionsDir = (dir: string): string => join(dir, 'definitions')

/** Keeps a version; the caller holds the store's lock (`withStoreLock`). */
export function writeDefinitionLocked(dir: string, version: number, signed: unknown, now: Date = new Date()): void {
  const folder = definitionsDir(dir)
  ensure(folder)
  const path = join(folder, `${version}.json`)
  const text = `${JSON.stringify(signed)}\n`
  // The node hands the definition with every view, so the same version comes again and again: a file that holds it already is left as it is (one that holds anything else is written).
  if (!existsSync(path) || readFileSync(path, 'utf8') !== text) {
    writeFileSync(`${path}.tmp`, text, { mode: 0o600 })
    renameSync(`${path}.tmp`, path)
  }
  writeConfirmedAt(folder, now)
  // Versions that a delegated key signed are checked against the ones before them, back to the newest one the root key signed: that one and everything after it stays.
  const kept = definitionFiles(folder)
  const anchor = kept.findLast((file) => file.version <= version && !isDelegatedVersion(file.signed))?.version ?? version
  kept.filter((file) => file.version < anchor).forEach((file) => rmSync(file.path, { force: true }))
  // The org's own signatures make each version after the anchor, so the chain grows only as fast as the org writes; the anchor is never counted against the bound, so
  // a chain of the bound's length still reaches the root. Past it the oldest go, the chain no longer reaches the root, and the harness stays on the version it has until
  // the root key signs one.
  kept.filter((file) => file.version > anchor).slice(0, -MAX_KEPT_VERSIONS).forEach((file) => rmSync(file.path, { force: true }))
}

/** What the kept definitions are, without reading them: the name, size and time of change of each file. It changes when a version is added, removed or rewritten. */
export function definitionsStamp(dir: string): string | null {
  try {
    const folder = definitionsDir(dir)
    return readdirSync(folder)
      .filter((name) => /^\d+\.json$/.test(name))
      .toSorted()
      .map((name) => {
        const info = statSync(join(folder, name))
        return `${name}:${info.size}:${info.mtimeMs}`
      })
      .join(',')
  } catch {
    return null
  }
}

/** The org definition versions the harness has verified, as the node passed them, kept so that delivery can check a message again. The newest is kept, and with it the versions it is checked from (see `writeDefinition`). */
export function writeDefinition(dir: string, version: number, signed: unknown, now: Date = new Date()): void {
  withStoreLock(dir, () => writeDefinitionLocked(dir, version, signed, now))
}

const CONFIRMED_FILE = 'confirmed-at'

/** Notes when the node last handed the harness the newest definition, whether or not it had changed: a definition speaks only for what happened before that time. */
function writeConfirmedAt(folder: string, now: Date): void {
  const path = join(folder, CONFIRMED_FILE)
  writeFileSync(`${path}.tmp`, `${now.toISOString()}\n`, { mode: 0o600 })
  renameSync(`${path}.tmp`, path)
}

/** When the node last handed the harness the newest definition kept; null when none is noted (nothing was kept, or it was kept before the time was noted). */
export function readDefinitionConfirmedAt(dir: string): Date | null {
  try {
    const at = new Date(readFileSync(join(definitionsDir(dir), CONFIRMED_FILE), 'utf8').trim())
    return Number.isNaN(at.getTime()) ? null : at
  } catch {
    return null
  }
}

type DefinitionFile = { readonly version: number; readonly path: string; readonly signed: unknown }

/** The kept definition files, oldest first. A file that cannot be read is left out. */
function definitionFiles(folder: string): readonly DefinitionFile[] {
  try {
    return readdirSync(folder)
      .filter((name) => /^\d+\.json$/.test(name))
      .flatMap((name): DefinitionFile[] => {
        try {
          return [{ version: Number.parseInt(name, 10), path: join(folder, name), signed: JSON.parse(readFileSync(join(folder, name), 'utf8')) as unknown }]
        } catch {
          return []
        }
      })
      .toSorted((a, b) => a.version - b.version)
  } catch {
    return []
  }
}

/** Every definition kept, oldest first: the one the root key signed that the newest are checked from, and each version after it. They are only text until they are verified against the pinned key. */
export const readDefinitions = (dir: string): readonly unknown[] => definitionFiles(definitionsDir(dir)).map((file) => file.signed)

/** The newest definition kept, as it was written. It is only text until it is verified against the pinned key. */
export function readLatestDefinition(dir: string): unknown {
  try {
    return definitionFiles(definitionsDir(dir)).at(-1)?.signed ?? null
  } catch {
    return null
  }
}

/**
 * The entries with each `at` no earlier than the one before it. A node refuses a whole conversation whose entries are not oldest first, and a reply can be
 * stamped before a message that a hook delivered meanwhile and written after it, so a feed that holds such a pair is answered in order without being rewritten.
 */
export function inTimeOrder(entries: readonly FeedEntry[]): readonly FeedEntry[] {
  let latest = ''
  return entries.map((entry) => {
    const isEarlier = latest !== '' && Date.parse(entry.at) < Date.parse(latest)
    latest = isEarlier ? latest : entry.at
    return isEarlier ? { ...entry, at: latest } : entry
  })
}

export function readFeed(dir: string): readonly FeedEntry[] {
  try {
    const entries = readFileSync(feedPath(dir), 'utf8').split('\n').flatMap((line): FeedEntry[] => {
      try {
        const entry = JSON.parse(line) as FeedEntry
        return Number.isSafeInteger(entry.seq) && typeof entry.id === 'string' ? [entry] : []
      } catch {
        return []
      }
    })
    return inTimeOrder(entries)
  } catch {
    return []
  }
}

/** Adds an entry to the feed with the next sequence number. The caller holds the store's lock. */
export function appendFeedHeld(dir: string, entry: Omit<FeedEntry, 'seq'>): FeedEntry {
  const seqPath = join(dir, 'feed-seq')
  const last = Number(existsSync(seqPath) ? readFileSync(seqPath, 'utf8').trim() : '0')
  // The feed names the agent by its `talkWith`, which is its name when the name fits the rule and `m-` and a hash otherwise.
  const newest = readFeed(dir).at(-1)?.at
  const at = newest !== undefined && Date.parse(entry.at) < Date.parse(newest) ? newest : entry.at
  const written: FeedEntry = { seq: (Number.isSafeInteger(last) ? last : 0) + 1, ...entry, at, participant: talkWithOf(entry.participant) }
  appendFileSync(feedPath(dir), `${JSON.stringify(written)}\n`, { mode: 0o600 })
  writeFileSync(seqPath, `${written.seq}\n`, { mode: 0o600 })
  return written
}

/** The sequence number only grows, so a cursor stays good when old entries are dropped. */
export function appendFeed(dir: string, entry: Omit<FeedEntry, 'seq'>): FeedEntry | null {
  let written: FeedEntry | null = null
  withStoreLock(dir, () => {
    written = appendFeedHeld(dir, entry)
  })
  return written
}

/** The queued messages that are past their `expiresAt` are settled as expired, and each leaves an `expired` entry. The caller holds the lock. Returns how many. */
export function expireHeld(dir: string, now: Date): number {
  const due = queuedIds(dir).flatMap((id) => readMessage(dir, id) ?? [])
  const expired = due.filter((message) => message.state === 'queued' && Date.parse(message.expiresAt) <= now.getTime())
  expired.forEach((message) => {
    settle(dir, message, { state: 'expired' })
    appendFeedHeld(dir, { id: `x-${message.id}`, at: now.toISOString(), kind: 'expired', member: message.by, participant: message.participant, message: message.id })
  })
  return expired.length
}

export function expireDue(dir: string, now: Date): number {
  if (queuedIds(dir).length === 0) return 0
  let count = 0
  withStoreLock(dir, () => {
    count = expireHeld(dir, now)
  })
  return count
}

/** Drops what is older than 30 days, and the oldest beyond 1,000 messages and 1,000 entries. Called when the harness writes. */
export function prune(dir: string, now: Date): void {
  const cut = now.getTime() - KEEP_MS
  const folder = join(dir, 'messages')
  if (existsSync(folder)) {
    const kept = readdirSync(folder).filter((name) => name.endsWith('.json')).flatMap((name) => readMessage(dir, name.slice(0, -'.json'.length)) ?? [])
    const surplus = kept.toSorted((a, b) => b.at.localeCompare(a.at)).slice(KEEP_ENTRIES)
    kept.filter((message) => Date.parse(message.at) < cut || surplus.includes(message)).forEach((message) => {
      rmSync(messagePath(dir, message.id), { force: true })
      rmSync(join(inboxOf(dir, message.participant), message.id), { force: true })
      rmSync(join(awaitingOf(dir, message.participant), message.id), { force: true })
    })
  }
  withStoreLock(dir, () => {
    const entries = readFeed(dir)
    const keep = entries.filter((entry) => Date.parse(entry.at) >= cut).slice(-KEEP_ENTRIES)
    if (keep.length === entries.length) return
    const tmp = `${feedPath(dir)}.${process.pid}.tmp`
    writeFileSync(tmp, keep.map((entry) => `${JSON.stringify(entry)}\n`).join(''), { mode: 0o600 })
    renameSync(tmp, feedPath(dir))
  })
  syncQueuedMarker(dir)
}
