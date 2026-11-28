import { existsSync, readdirSync } from 'node:fs'
import { frameOf } from './frame.ts'
import { appendFeedHeld, expireHeld, inboxOf, isMessageId, readMessage, settle, syncQueuedMarker, withStoreLock, type StoredMessage } from './store.ts'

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

/** The frame, or null for a record that cannot be framed (it stays queued, and expires): one bad record never keeps the messages after it from arriving. */
function framed(message: StoredMessage): string | null {
  try {
    return frameOf(message)
  } catch {
    return null
  }
}

/** The frames of what to print now, and the messages they carry. Null when there is nothing to print. */
export function deliverQueued(dir: string, participant: string, now: Date, sessionId: string): string | null {
  const inbox = inboxOf(dir, participant)
  if (!existsSync(inbox) || readdirSync(inbox).length === 0) return null
  const frames: string[] = []
  const done = withStoreLock(dir, () => {
    expireHeld(dir, now)
    let used = 0
    for (const message of queuedOf(dir, participant)) {
      const frame = framed(message)
      if (frame === null) continue
      if (frames.length > 0 && used + frame.length > MAX_DELIVERY_CHARACTERS) break
      settle(dir, message, { state: 'delivered', deliveredAt: now.toISOString(), sessionId })
      appendFeedHeld(dir, { id: `d-${message.id}`, at: now.toISOString(), kind: 'delivered', member: message.by, participant: message.participant, message: message.id })
      frames.push(frame)
      used += frame.length
    }
    syncQueuedMarker(dir)
  })
  return done && frames.length > 0 ? frames.join('\n\n') : null
}
