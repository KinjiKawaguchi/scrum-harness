import { existsSync, readdirSync } from 'node:fs'
import type { Config } from '../config.ts'
import type { AgentRecordReader } from '../ports/index.ts'
import { checkAgainstNode, contentKeyOf, UNMATCHED } from './agent-check.ts'
import { agentFrameOf } from './agent-message.ts'
import { agentInboxOf, isPastExpiry, queuedAgentMessages, settleAgentMessage } from './agent-store.ts'
import { deliverQueued, MAX_DELIVERY_CHARACTERS } from './deliver.ts'
import { syncQueuedMarker, withStoreLock } from './store.ts'

/**
 * Takes a participant's queued agent messages into a session: the frames to print, oldest first, under the store's lock, as the owner's messages are (see
 * deliver.ts). One past its time is settled as expired and never printed, whatever the clock said when it was stored; one that cannot be framed stays queued and
 * expires, so a bad record never keeps the ones after it from arriving. `delivered` means handed to the session's hook or rewake, never read.
 *
 * A message is printed only when the addressee's node vouches for it (talk/agent-check.ts): it is asked before the lock is taken, as a process can take seconds,
 * and what it said counts only for the message as it was then. The node saying there is no such message, or another one, settles it as `refused`; the node
 * not saying yet, or not being reachable, leaves it queued until it expires. Without a reader (no `agentMessageCheck`) nothing is printed.
 */
export function deliverAgentMessages(dir: string, participant: string, now: Date, sessionId: string, records: AgentRecordReader | null): string | null {
  const inbox = agentInboxOf(dir, participant)
  if (!existsSync(inbox) || readdirSync(inbox).length === 0) return null
  const asked = checkAgainstNode(queuedAgentMessages(dir, participant).filter((message) => !isPastExpiry(message, now)), records)
  const frames: string[] = []
  const done = withStoreLock(dir, () => {
    let used = 0
    for (const message of queuedAgentMessages(dir, participant)) {
      if (isPastExpiry(message, now)) {
        settleAgentMessage(dir, message, { state: 'expired' })
        continue
      }
      const answer = asked.get(message.id)
      if (answer === undefined || answer.key !== contentKeyOf(message)) continue
      if (answer.verdict === 'refuse') {
        settleAgentMessage(dir, message, { state: 'refused', reason: UNMATCHED })
        continue
      }
      if (answer.verdict !== 'deliver') continue
      const frame = (() => {
        try {
          return agentFrameOf(message)
        } catch {
          return null
        }
      })()
      if (frame === null) continue
      if (frames.length > 0 && used + frame.length > MAX_DELIVERY_CHARACTERS) break
      settleAgentMessage(dir, message, { state: 'delivered', deliveredAt: now.toISOString(), sessionId })
      frames.push(frame)
      used += frame.length
    }
    syncQueuedMarker(dir)
  })
  return done && frames.length > 0 ? frames.join('\n\n') : null
}

/** What a hook or a watch prints for a participant: the owner's messages first, then the agent messages of other teams. Null when there is nothing. */
export function deliverFor(dir: string, config: Config, participant: string, now: Date, sessionId: string, records: AgentRecordReader | null): string | null {
  const parts = [deliverQueued(dir, config, participant, now, sessionId), deliverAgentMessages(dir, participant, now, sessionId, records)].filter((part): part is string => part !== null)
  return parts.length === 0 ? null : parts.join('\n\n')
}
