import type { Config } from '../config.ts'
import type { LeadToldRecord } from './tell.ts'

/**
 * Whether what the team's lead leaves unanswered rises to the lead above before it reaches the owner: the team tells the lead above of its findings (`otherTeams.tell`, with
 * `upperLead` named), and its last try did not fail. The lead above reads the finding and, if it leaves it unanswered in turn, is the one the owner hears of. Where the team cannot tell
 * the lead above, nothing would carry it up, so the owner is told at once.
 */
export const isRisingToUpperLead = (config: Config, told: LeadToldRecord | null | undefined): boolean =>
  config.otherTeams?.tell === true && config.upperLead !== undefined && told?.problem === undefined
