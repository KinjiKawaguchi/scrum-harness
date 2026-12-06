import { existsSync, readdirSync } from 'node:fs'
import type { Config } from '../config.ts'
import { frameOf } from './frame.ts'
import { recheckerFor, type Recheck } from './recheck.ts'
import type { VerifiedMessage } from './verify.ts'
import { appendFeedHeld, expireHeld, queuedMarker, readFeed, inboxOf, isMessageId, readMessage, settle, syncQueuedMarker, withStoreLock, type FeedEntry, type StoredMessage } from './store.ts'

/**
 * Takes a participant's queued messages into a session: the frames to print, oldest first. A message moves from `queued` to `delivered` under the store's
 * lock at the moment it is taken, so a hook and a watch that run together cannot both print it; one past its `expiresAt` is settled as expired instead and is
 * never printed, whatever the clock said when it was stored. If the lock cannot be had, nothing is delivered and the next hook tries again. `delivered` means
 * handed to the session's hook or rewake, never read: a process that dies between the lock and the print loses the message, which is the safer of the two
 * failures for an instruction.
 */

/** About how much one delivery prints; the rest waits for the next hook. A hook's context has a limit, and one message may be 4,000 characters. */
export const MAX_DELIVERY_CHARACTERS = 8000

/** The messages of the participant that are queued, oldest first (by the time written, then by id). */
function queuedOf(dir: string, participant: string): readonly StoredMessage[] {
  const inbox = inboxOf(dir, participant)
  if (!existsSync(inbox)) return []
  return readdirSync(inbox)
    .filter(isMessageId)
    .flatMap((id) => readMessage(dir, id) ?? [])
    .filter((message) => message.state === 'queued')
    .toSorted((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
}

/** The frame, or null for a message that cannot be framed (it stays queued, and expires): one bad record never keeps the messages after it from arriving. */
function framed(message: VerifiedMessage): string | null {
  try {
    return frameOf(message)
  } catch {
    return null
  }
}

/**
 * What delivery does with one queued record: the frame and the sender of a message that verifies again, or the way it is settled when it does not. A message
 * whose time has run out is expired; anything else that fails (no valid signature, a device removed since, another participant's) is refused, with a `refused`
 * entry in the feed that carries the one reason word (the same word the record keeps) and never a word of the message's text.
 */
function settleOrFrame(dir: string, record: StoredMessage, participant: string, recheck: Recheck, now: Date): { readonly frame: string; readonly message: VerifiedMessage } | null {
  const verdict = recheck(record, participant)
  if (verdict.ok) {
    const frame = framed(verdict.message)
    return frame === null ? null : { frame, message: verdict.message }
  }
  if (verdict.reason === 'expired') {
    settle(dir, record, { state: 'expired' })
    appendFeedHeld(dir, { id: `x-${record.id}`, at: now.toISOString(), kind: 'expired', member: record.by, participant: record.participant, message: record.id })
  } else {
    settle(dir, record, { state: 'refused', refusedBecause: verdict.reason })
    const entry = refusedEntry(record, verdict.reason, now)
    if (entry !== null) appendFeedHeld(dir, entry)
  }
  return null
}

/** A reason as a feed says it: 1 to 32 letters `a-z`, a word and never a sentence. A reason that is not one is left out of the entry. */
/** An id of an account, as the node checks it: `[a-z0-9][a-z0-9-]{0,39}`. */
const isMemberId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(value)

const isReasonWord = (reason: string): boolean => /^[a-z]{1,32}$/.test(reason)

/**
 * The feed entry for a message that was refused at delivery, or null when none is to be written. A record is a file any process of the account can write, and an entry whose
 * member is not an id would make the node drop the whole feed, so a record whose member is not an id gets none. The reason is kept only when it is a word.
 */
export function refusedEntry(record: StoredMessage, reason: string, now: Date): Omit<FeedEntry, 'seq'> | null {
  if (!isMemberId(record.by)) return null
  return { id: `f-${record.id}`, at: now.toISOString(), kind: 'refused', member: record.by, participant: record.participant, message: record.id, ...(isReasonWord(reason) ? { refusedBecause: reason } : {}) }
}

/** The frames of what to print now, and the messages they carry. Null when there is nothing to print. */
export function deliverQueued(dir: string, config: Config, participant: string, now: Date, sessionId: string): string | null {
  const inbox = inboxOf(dir, participant)
  if (!existsSync(inbox) || readdirSync(inbox).length === 0) {
    // A marker that says a message waits when none does (left behind, or written by hand) is put right here, so it ends the foreground runs at the next hook.
    if (existsSync(queuedMarker(dir))) syncQueuedMarker(dir)
    return null
  }
  const recheck = recheckerFor(config, dir, now)
  if (recheck === null) return null
  const frames: string[] = []
  const done = withStoreLock(dir, () => {
    expireHeld(dir, now)
    // A record put back to queued by hand would show the same message again within its hour: the feed remembers what was delivered, so it is not shown twice.
    // The feed is a file the agents' user can write too, so this is a deterrent.
    const delivered = new Set(readFeed(dir).filter((entry) => entry.kind === 'delivered').map((entry) => entry.message))
    let used = 0
    for (const message of queuedOf(dir, participant)) {
      if (delivered.has(message.id)) {
        settle(dir, message, { state: 'delivered' })
        continue
      }
      const shown = settleOrFrame(dir, message, participant, recheck, now)
      if (shown === null) continue
      if (frames.length > 0 && used + shown.frame.length > MAX_DELIVERY_CHARACTERS) break
      settle(dir, message, { state: 'delivered', deliveredAt: now.toISOString(), sessionId })
      appendFeedHeld(dir, { id: `d-${message.id}`, at: now.toISOString(), kind: 'delivered', member: shown.message.by, participant: message.participant, message: message.id })
      frames.push(shown.frame)
      used += shown.frame.length
    }
    syncQueuedMarker(dir)
  })
  return done && frames.length > 0 ? frames.join('\n\n') : null
}
