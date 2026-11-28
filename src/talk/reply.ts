import { existsSync, readdirSync } from 'node:fs'
import { looksSecret } from './secrets.ts'
import { appendFeedHeld, awaitingOf, isMessageId, markReplied, readMessage, withStoreLock } from './store.ts'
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
export const HELD_NOTICE = 'Held: the reply looked as if it held a secret, so it was not sent. The agent can answer again without it.'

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
export function captureReply(dir: string, participant: string, sessionId: string, now: Date, getText: () => string | null): Captured {
  const waiting = awaitingOf(dir, participant)
  if (!existsSync(waiting) || readdirSync(waiting).length === 0) return 'none'
  const text = getText()
  let result: Captured = 'none'
  withStoreLock(dir, () => {
    const mine = readdirSync(waiting)
      .filter(isMessageId)
      .flatMap((id) => readMessage(dir, id) ?? [])
      .filter((message) => message.state === 'delivered' && message.sessionId === sessionId && message.participant === participant && message.repliedAt === undefined)
      .toSorted((a, b) => (a.deliveredAt ?? '').localeCompare(b.deliveredAt ?? '') || a.id.localeCompare(b.id))
    const first = mine.at(-MAX_ANSWERED)
    if (first === undefined) return
    // A reply answers one member's messages (the owner's), the most recent 20 of them; the rest stay waiting for the next turn's reply.
    const answered = mine.slice(-MAX_ANSWERED).filter((message) => message.by === first.by)
    const body = text === null ? '' : replyText(text)
    if (body !== '') {
      const held = looksSecret(body)
      appendFeedHeld(dir, { id: `r-${answered[0]?.id ?? first.id}`, at: now.toISOString(), kind: 'reply', member: first.by, participant, inReplyTo: answered.map((message) => message.id), text: held ? HELD_NOTICE : body })
      result = held ? 'held' : 'recorded'
    }
    answered.forEach((message) => markReplied(dir, message, now))
  })
  return result
}
