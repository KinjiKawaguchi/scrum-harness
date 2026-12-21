import { minutesSince, spanText } from '../alerts/text.ts'
import { SCRUM_CLI } from '../cli-path.ts'
import { makeFinding, type Finding } from '../findings/types.ts'
import { readQueuedMessages } from './store.ts'

/** A message of the owner for a member that is still waiting to be handed to a session. */
export type WaitingMessage = { readonly id: string; readonly participant: string; readonly at: string }

/** Minutes a message may wait before it is a finding: a session that is at its prompt takes it within seconds, one that works takes it when its turn ends. */
export const UNCLAIMED_MINUTES = 10

/** The messages that wait in the inboxes of the team's members. */
export const readWaitingMessages = (talkDir: string): readonly WaitingMessage[] => readQueuedMessages(talkDir).map(({ id, participant, at }) => ({ id, participant, at }))

/**
 * M-TALK-UNCLAIMED: the owner's message for a member has waited `UNCLAIMED_MINUTES` and no session took it. A session is handed its messages by its hooks, which
 * know it by the name it was started under (`SCRUM_NAME`), so a session of the member that was started by hand, or resumed without the name, takes none, and
 * so does a member that is not running. A message waits an hour and then expires, unseen. One finding for each member, for its oldest message.
 */
export function lintTalkUnclaimed(waiting: readonly WaitingMessage[], now: Date): readonly Finding[] {
  const oldest = new Map<string, WaitingMessage>()
  for (const message of waiting.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at))) if (!oldest.has(message.participant)) oldest.set(message.participant, message)
  return [...oldest.values()]
    .filter((message) => minutesSince(message.at, now) >= UNCLAIMED_MINUTES)
    .map((message) =>
      makeFinding({
        rule: 'M-TALK-UNCLAIMED',
        subject: message.participant,
        keySuffix: message.id,
        severity: 'medium',
        message: `A message of the owner for ${message.participant} has waited ${spanText(minutesSince(message.at, now))} and no session took it: its hooks hand a message only to a session that runs under the name ${message.participant}, and none does`,
        fix: `If ${message.participant} runs in a window that was started by hand or resumed without its name, stop it when it is idle (${SCRUM_CLI} member stop ${message.participant}) and start it by name (${SCRUM_CLI} member start ${message.participant} --resume continues its conversation); if it does not run, start it the same way. A message expires after an hour, so the owner may have to send it again`,
      }),
    )
}
