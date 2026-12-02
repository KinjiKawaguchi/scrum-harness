import { createHash } from 'node:crypto'
import type { AgentRecordReader, RecordAnswer } from '../ports/index.ts'
import type { AgentMessageInput } from './agent-message.ts'

/**
 * What to do with an agent message after asking its addressee's node (agency#1478). The message carries no signature, so a file put into the store by a process of
 * the same account looks like a real one; the node's record is what such a file cannot copy without the node's own files. This narrows the path and is no boundary.
 *
 * - `deliver`: the record is the message's in all six fields, it is not refused, and the runtime's answer was written.
 * - `wait`: the record fits so far, but the node has not written `isHanded` yet (it does so right after the runtime's `{}`).
 * - `refuse`: no record, a record of other content, or one the node refused. Never asked again.
 * - `unreachable`: the node could not be asked; the message stays queued until it expires, and no more is asked of it in this round.
 */
export type Verdict = 'deliver' | 'wait' | 'refuse' | 'unreachable'

/** The reason word a refused message is kept with. It names no field and holds no text. */
export const UNMATCHED = 'unmatched'

/** The SHA-256 of the text's UTF-8 bytes as they are, in lowercase hex: what the node keeps of it. */
export const textSha256Of = (text: string): string => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')

export function verdictOf(message: AgentMessageInput, answer: RecordAnswer): Verdict {
  if (answer === 'failed') return 'unreachable'
  const { record } = answer
  if (record === null) return 'refuse'
  const matches = record.id === message.id && record.fromTeam === message.fromTeam && record.from === message.from && record.to === message.to && record.at === message.at && record.textSha256 === textSha256Of(message.text)
  if (!matches || record.isRefused) return 'refuse'
  return record.isHanded ? 'deliver' : 'wait'
}

/** What a message was when the node was asked about it: a message changed between the question and the delivery is asked about again. */
export const contentKeyOf = (message: AgentMessageInput): string => JSON.stringify([message.id, message.org, message.team, message.to, message.fromTeam, message.from, message.text, message.inReplyTo ?? null, message.at])

export type Checked = { readonly key: string; readonly verdict: Verdict }

/**
 * Asks the node about each of these messages, oldest first, and stops asking once it cannot be asked (the rest would only wait as long again): the result holds an
 * entry for each message it asked about. Without a reader nothing is asked, and nothing is delivered.
 */
export function checkAgainstNode(messages: readonly AgentMessageInput[], records: AgentRecordReader | null): ReadonlyMap<string, Checked> {
  const checked = new Map<string, Checked>()
  if (records === null) return checked
  for (const message of messages) {
    const verdict = verdictOf(message, records(message.id))
    checked.set(message.id, { key: contentKeyOf(message), verdict })
    if (verdict === 'unreachable') break
  }
  return checked
}
