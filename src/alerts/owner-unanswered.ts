import type { Config } from '../config.ts'
import { makeFinding } from '../findings/types.ts'
import { ownerWaitOf } from './config.ts'
import { minutesSince, ownerNotice, spanText } from './text.ts'
import type { AlertEvaluation } from './types.ts'

export const OWNER_UNANSWERED_RULE = 'M-OWNER-UNANSWERED'
const NAMED = 5

/** How long a message with no answer stays in view: older than a day it is no longer news. */
export const UNANSWERED_KEEP_MINUTES = 24 * 60

/** A message the owner wrote that no agent has answered yet: its id, whom it is for, and when it was written. */
export type UnansweredMessage = { readonly id: string; readonly participant: string; readonly at: string }

/**
 * M-OWNER-UNANSWERED (high): the owner's messages that have waited `alerts.ownerWaitMinutes` (30) minutes with no answer. The lead is told which and for how long (the finding wakes it as any
 * new high finding does), and the owner is told once, at most once per `alerts.leadPushMinutes`, in one notice that names them. The notice carries the finding's key, so it goes when the finding does.
 */
export function evaluateOwnerUnanswered(messages: readonly UnansweredMessage[], config: Config, now: Date): AlertEvaluation {
  const limit = ownerWaitOf(config)
  const waiting = messages
    .map((message) => ({ ...message, minutes: minutesSince(message.at, now) }))
    .filter((message) => !Number.isNaN(message.minutes) && message.minutes >= limit.minutes)
    .toSorted((a, b) => b.minutes - a.minutes || a.id.localeCompare(b.id))
  const oldest = waiting[0]
  if (oldest === undefined) return { findings: [], owner: [] }
  const shown = waiting.slice(0, NAMED).map((message) => `for ${message.participant} (${spanText(message.minutes)})`)
  const more = waiting.length > NAMED ? `, and ${waiting.length - NAMED} more` : ''
  const count = `${waiting.length} message${waiting.length === 1 ? '' : 's'}`
  const finding = makeFinding({
    rule: OWNER_UNANSWERED_RULE,
    subject: 'owner',
    keySuffix: oldest.id,
    severity: 'high',
    minutes: oldest.minutes,
    message: `${count} of the owner ${waiting.length === 1 ? 'has' : 'have'} waited ${limit.minutes} minutes or more with no answer: ${shown.join(', ')}${more}`,
    fix: 'Answer them: a message is answered by the agent it is for, with the reply tool, in the session that was handed it. If no session of that agent takes it, start the agent by name',
  })
  return {
    findings: [finding],
    owner: [
      ownerNotice({
        key: finding.key,
        head: 'Message unanswered',
        push: `${count} of yours ${waiting.length === 1 ? 'has' : 'have'} waited ${spanText(oldest.minutes)} with no answer: ${shown.join(', ')}${more}.`,
        waitingLabels: [],
        line: `${count} of the owner ${waiting.length === 1 ? 'has' : 'have'} waited ${spanText(oldest.minutes)} with no answer`,
        throttle: { key: 'owner-unanswered', minutes: ownerWaitOf(config).pushMinutes, renews: true },
        config,
      }),
    ],
  }
}
