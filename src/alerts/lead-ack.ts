import { OWNER_UNANSWERED_RULE } from './owner-unanswered.ts'
import { LEAD_SILENT_RULE } from './silent.ts'

/** The longest an acknowledgement of the rules that tell the owner what the lead leaves unanswered lasts (minutes): they are there for a lead that does not act, so a long one would keep the owner from hearing. */
export const LEAD_ACK_MAX_MINUTES = 60

/** Why an acknowledgement of M-LEAD-SILENT or M-OWNER-UNANSWERED is not taken, or null: it lasts at most `LEAD_ACK_MAX_MINUTES`. */
export const leadAckRefusal = (rule: string, durationMs: number): string | null =>
  (rule === LEAD_SILENT_RULE || rule === OWNER_UNANSWERED_RULE) && durationMs > LEAD_ACK_MAX_MINUTES * 60_000
    ? `A ${rule} acknowledgement lasts at most ${LEAD_ACK_MAX_MINUTES / 60} hour (up to --for ${LEAD_ACK_MAX_MINUTES / 60}h)`
    : null
