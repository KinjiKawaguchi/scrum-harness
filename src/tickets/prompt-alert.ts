import { minutesSince, ownerNotice, spanText } from '../alerts/text.ts'
import type { AlertEvaluation } from '../alerts/types.ts'
import type { Config } from '../config.ts'
import { livenessOf } from './liveness-config.ts'
import { labelOf } from './ref.ts'
import type { TicketSession } from './sessions.ts'

const NOTHING: AlertEvaluation = { findings: [], owner: [] }
const REPEAT_MINUTES = 60

/**
 * The owner's notice of a ticket session that waits at a question nothing answers. The finding M-TICKET-PROMPT (the lead's) stands from `promptMinutes` on; this tells the
 * owner, and the liaison with it, once the question has stood for `ownerMinutes` (60: the lead has had the finding since `promptMinutes`, 10), at most once an hour for a session. The notice carries the finding's key, so it goes
 * when the finding does (the window shows something else), and the next question of the session is told again.
 */
export function evaluateTicketPrompts(sessions: readonly TicketSession[], config: Config, now: Date): AlertEvaluation {
  const ticket = config.launch?.ticket
  if (ticket === undefined) return NOTHING
  const { ownerMinutes } = livenessOf(ticket.liveness)
  const owner = sessions.flatMap((session) => {
    const waiting = session.waiting
    if (waiting?.isReported !== true) return []
    const minutes = minutesSince(waiting.since, now)
    if (minutes < ownerMinutes) return []
    const task = labelOf(session.ticket)
    return [
      ownerNotice({
        key: `M-TICKET-PROMPT:${session.name}`,
        head: `M-TICKET-PROMPT ${session.name}`,
        push: `The session for ${task} has shown a question for ${spanText(minutes)} and waits for an answer in its window (tmux window ${session.name}).`,
        waitingLabels: [],
        line: `${session.name} (${task}) waits at a question for ${spanText(minutes)}`,
        throttle: { key: `ticket-prompt:${session.name}`, minutes: REPEAT_MINUTES },
        config,
      }),
    ]
  })
  return { findings: [], owner }
}
