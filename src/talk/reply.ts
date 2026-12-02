import { existsSync, readdirSync } from 'node:fs'
import type { Config } from '../config.ts'
import { recheckerFor } from './recheck.ts'
import { looksSecret } from './secrets.ts'
import { answerEntryId, appendFeedHeld, awaitingOf, isMessageId, markHeldAnswer, markReplied, readMessage, withStoreLock, type StoredMessage } from './store.ts'
import { isHiddenChar, MAX_TEXT_CHARACTERS } from './text-rule.ts'

/**
 * The agent's reply: its final message of the turn in which a message of the owner was delivered. The turn is marked by the delivery (an `awaiting` marker per
 * message), and the next `Stop` of that session takes the reply from the transcript, only from a turn a message started, so an agent cannot start a
 * conversation on its own. What is taken is the text of the agent's last response, made fit for the character rule, cut at 4,000 characters, and held back (with
 * no part of its text) when it looks as if it holds a secret. A reply is never a decision: it carries no choice, signs nothing and answers no request.
 */

/** At most this many messages are answered by one reply; the rest wait for the next. */
export const MAX_ANSWERED = 20

const CUT_NOTE = '\n[Cut: the reply was longer than 4,000 characters.]'

/** The reply as the character rule wants it: a character the rule refuses becomes `?` (the line feed and the tab stay), and it is cut with a note when too long. */
export function replyText(text: string): string {
  const fit = [...text.toWellFormed()].map((character) => {
    const codePoint = character.codePointAt(0) ?? 0
    return isHiddenChar(codePoint) && codePoint !== 0x0a && codePoint !== 0x09 ? '?' : character
  })
  const trimmed = fit.join('').trim()
  const characters = [...trimmed]
  return characters.length <= MAX_TEXT_CHARACTERS ? trimmed : `${characters.slice(0, MAX_TEXT_CHARACTERS - [...CUT_NOTE].length).join('').trimEnd()}${CUT_NOTE}`
}

export type Captured = 'recorded' | 'held' | 'none'

/**
 * Takes the reply to the messages this session was given in its turn. `getText` is called only when a message waits, so a `Stop` with nothing delivered costs
 * one directory read. The messages' turn is spent whatever the text is: an empty reply is not recorded, and is not asked for again at a later turn.
 */
export function captureReply(dir: string, config: Config, participant: string, sessionId: string, now: Date, getText: (since: Date) => string | null): Captured {
  const waiting = awaitingOf(dir, participant)
  if (!existsSync(waiting) || readdirSync(waiting).length === 0) return 'none'
  const waitingFor = (): readonly StoredMessage[] =>
    readdirSync(waiting)
      .filter(isMessageId)
      .flatMap((id) => readMessage(dir, id) ?? [])
      .filter((message) => message.state === 'delivered' && message.sessionId === sessionId && message.participant === participant && message.repliedAt === undefined)
      .toSorted((a, b) => (a.deliveredAt ?? '').localeCompare(b.deliveredAt ?? '') || a.id.localeCompare(b.id))
  const earliest = waitingFor()[0]?.deliveredAt
  if (earliest === undefined) return 'none'
  // Only what the agent said after the first of these messages was delivered is the reply: the last line of the transcript may not be written yet at Stop, and
  // the last response with text is then an earlier one.
  const text = getText(new Date(earliest))
  let result: Captured = 'none'
  withStoreLock(dir, () => {
    const mine = waitingFor()
    // A reply answers a message the owner really wrote: a `delivered` record and a marker are files an agent can write, so the signed message is verified again
    // (as of the time it was delivered, so a long turn does not make it too old), and a record that fails is not answered and no longer waits.
    const recheck = recheckerFor(config, dir, now)
    // The member who wrote it is the one the verified message names: the record's own `by` is a field an agent can write too.
    const verifiedWriter = (message: StoredMessage): string | null => {
      const verdict = recheck?.(message, participant, new Date(message.deliveredAt ?? now))
      return verdict?.ok === true ? verdict.message.by : null
    }
    mine.filter((message) => verifiedWriter(message) === null).forEach((message) => markReplied(dir, message, now))
    // A reply answers the most recent 20 of the messages the owner wrote (every one that passes the check above was signed by the owner's device, so they are all one
    // member's); the rest stay waiting for the next turn's reply.
    const answered = mine.flatMap((message) => {
      const by = verifiedWriter(message)
      return by === null ? [] : [{ message, by }]
    }).slice(-MAX_ANSWERED)
    const first = answered[0]
    if (first === undefined) return
    const body = text === null ? '' : replyText(text)
    if (body !== '') {
      const held = looksSecret(body)
      // A held reply is an entry of its own kind with no text at all, so the owner learns that it was held and nothing of what it said.
      appendFeedHeld(dir, { id: answerEntryId(first.message), at: now.toISOString(), kind: held ? 'held' : 'reply', member: first.by, participant, inReplyTo: answered.map(({ message }) => message.id), ...(held ? {} : { text: body }) })
      result = held ? 'held' : 'recorded'
    }
    answered.forEach(({ message }) => (result === 'held' ? markHeldAnswer(dir, message, now) : markReplied(dir, message, now)))
  })
  return result
}
