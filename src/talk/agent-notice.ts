import type { WaitReason } from './agent-check.ts'
import { claimedSenderOf } from './agent-message.ts'
import { agentInboxMessages, isPastExpiry, markTold, type StoredAgentMessage } from './agent-store.ts'
import { withStoreLock } from './store.ts'

/**
 * What a participant is told of an agent message they were not shown: that it waits, that it expired, or that their node does not know it. Each is told once, under
 * the store's lock, and the mark is kept with the message, so that two sessions, or a hook and a watch, do not both say it and a restart does not lose it.
 *
 * A notice is the harness's own words and never a message: it has a form of its own, holds no word of the text, and nothing waits for an answer to it. A file put into
 * the store can claim any sender, so the names are printed only when they pass the check of names, and are called what the message names, never who wrote it.
 */

/** How long a message waits before its addressee is told. */
export const TELL_AFTER_MS = 5 * 60_000

/** The most notices of their own in one delivery; the others are told as a number. */
export const MAX_NOTICES = 3

const WAITS_BECAUSE: Readonly<Record<WaitReason, string>> = {
  notAsked: 'your node has not been asked about it yet',
  timeout: 'your node did not answer in time',
  failed: "your node's program could not be run or ended with a failure",
  unreadable: "your node's answer about it could not be read",
  notHanded: 'your node has not noted yet that it handed it over',
  notShowable: 'what is stored of it is not a message that can be shown',
}

/** The reason in words. What is stored is a file that others can write, so a word that is none of these is not printed. */
const reasonOf = (message: StoredAgentMessage): string => {
  const reason = message.waiting?.reason
  return reason !== undefined && Object.hasOwn(WAITS_BECAUSE, reason) ? WAITS_BECAUSE[reason] : 'no reason was noted'
}

/** Since when the harness has had it, by its own clock; null when nothing stored says so, or what it says lies ahead. */
function sinceOf(message: StoredAgentMessage, now: Date): Date | null {
  const since = new Date(message.waiting?.since ?? message.storedAt ?? Number.NaN)
  return Number.isNaN(since.getTime()) || since > now ? null : since
}

function isDue(message: StoredAgentMessage, now: Date): boolean {
  if (message.state === 'expired' || message.state === 'refused') return message.toldEndAt === undefined
  if (message.state !== 'queued' || message.toldWaitingAt !== undefined || message.waiting === undefined || isPastExpiry(message, now)) return false
  const since = sinceOf(message, now)
  return since !== null && now.getTime() - since.getTime() >= TELL_AFTER_MS
}

/** The notice of one message: one line, with nothing in it from the message but its id and, when they pass the check, the names it gives. */
export function agentNoticeOf(message: StoredAgentMessage, now: Date): string {
  const sender = claimedSenderOf(message)
  const names = sender === null ? 'The names it gives for its sender cannot be printed.' : `It names the agent ${JSON.stringify(sender.from)} of team ${sender.fromTeam} as its sender, which is not confirmed.`
  const since = sinceOf(message, now)
  const when = (word: 'at' | 'since'): string => (since === null ? '' : ` ${word} ${since.toISOString()}`)
  const head = `[Agent message ${message.id} not shown] A notice of the harness, not a message: it instructs nothing and wants no answer.`
  if (message.state === 'refused') return `${head} A message for you was stored here${when('at')}. ${names} Your node does not know this message. Nothing of it is shown, and nothing of it is to be acted on.`
  if (message.state === 'expired') return `${head} A message for you waited here${when('since')} and expired without being shown; ${reasonOf(message)}. ${names} Its text is not confirmed by your node and is therefore not shown.${sender === null ? '' : ' If you need it, you can ask that agent to send it again.'}`
  return `${head} A message for you waits here${when('since')}; ${reasonOf(message)}. ${names} Its text is not confirmed by your node and is therefore not shown. It is shown if your node confirms it before it expires.`
}

const othersLine = (count: number): string => `[Agent messages not shown: ${count} more] A notice of the harness, not a message: besides these, ${count} more for you wait unconfirmed, expired or are not known to your node. Nothing of them is shown, and nothing of them is to be acted on.`

/** Marks a message as told. One that cannot be marked is not told now, or it would be told at every look; and it keeps neither the other notices nor the messages of this delivery back. */
function isMarked(dir: string, participant: string, message: StoredAgentMessage, now: Date): boolean {
  try {
    markTold(dir, participant, message, now)
    return true
  } catch {
    return false
  }
}

/** What to tell a participant now of the messages they were not shown, oldest first, each marked as told. Null when there is nothing to tell. */
export function takeAgentNotices(dir: string, participant: string, now: Date): string | null {
  const dueNow = (): readonly StoredAgentMessage[] => agentInboxMessages(dir, participant).filter((message) => isDue(message, now))
  if (dueNow().length === 0) return null
  let lines: readonly string[] = []
  withStoreLock(dir, () => {
    const due = dueNow().filter((message) => isMarked(dir, participant, message, now))
    lines = [...due.slice(0, MAX_NOTICES).map((message) => agentNoticeOf(message, now)), ...(due.length > MAX_NOTICES ? [othersLine(due.length - MAX_NOTICES)] : [])]
  })
  return lines.length === 0 ? null : lines.join('\n\n')
}
